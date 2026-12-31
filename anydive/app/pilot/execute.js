const { setTimeout: delay } = require("node:timers/promises");
const {
  actionGuard,
  watchClicks,
  settleWindowsMove,
  Reobserve,
  PointerAlignmentError,
} = require("../input-guard");
const marks = ["box", "label", "highlight", "arrow", "line", "circle", "clear"];
function sendsInput({ action }) {
  return (
    !marks.includes(action) &&
    !["observe", "display", "inspect", "wait", "sleep"].includes(action)
  );
}
function duration(distance, speed) {
  const time = { fast: 80, balanced: 160, deliberate: 300 }[speed] ?? 160;
  return Math.round(
    Math.min(
      450,
      (time * Math.log2(1 + distance / 32)) / Math.log2(1 + 600 / 32),
    ),
  );
}
const inside = (point, b) =>
  point.x >= b.x &&
  point.y >= b.y &&
  point.x < b.x + b.width &&
  point.y < b.y + b.height;
function normalizedLocation(point, bounds) {
  return {
    x: Math.round((1000 * (point.x - bounds.x)) / bounds.width),
    y: Math.round((1000 * (point.y - bounds.y)) / bounds.height),
  };
}
function location(s, p, b) {
  const axis = (key, size) =>
    s.relative
      ? p[key] + Math.round((s[key] * b[size]) / 1000)
      : b[key] + Math.min(b[size] - 1, Math.round((s[key] * b[size]) / 1000));
  const to = { x: axis("x", "width"), y: axis("y", "height") };
  if (!inside(to, b)) throw Error("Pointer outside selected display.");
  return to;
}
async function execute(steps, ctx, signal, receipt) {
  signal.throwIfAborted();
  ctx.checkWork?.();
  ctx.validate?.(steps);
  const lease = steps.some(sendsInput)
    ? await ctx.acquireInput?.(signal)
    : null;
  if (lease) signal = lease.signal;
  try {
    return await executeOwned(
      steps,
      {
        ...ctx,
        checkWork: () => {
          lease?.check();
          ctx.checkWork?.();
        },
      },
      signal,
      receipt,
    );
  } finally {
    try {
      lease?.release({ clean: receipt.releasePending !== true });
    } finally {
      // Presentation recovery must run on success, failure and cancellation,
      // but only AFTER keys/buttons and the input lease have been released.
      ctx.inputComplete?.(receipt);
    }
  }
}
async function executeOwned(steps, ctx, signal, receipt) {
  ctx.validate?.(steps);
  const { driver, bounds, point, mark, approve } = ctx;
  let postedFrom,
    last = ctx.motion?.origin ?? point(),
    down = false;
  const held = new Set();
  let effectId = null;
  let focusBinding = ctx.initialFocusBinding || null;
  let focusSubmitted = false;
  const effects = ctx.effects;
  const batchEffects = new Set();
  const browserNavigation =
    require("./action-semantics").browserNavigationInput(steps);
  let browserIdentity;
  let settlingEffect = null;
  // Record immediately before crossing the OS boundary. A thrown native
  // call may have posted input already; cancellation must retain that doubt.
  function dispatch(step) {
    ctx.checkWork?.();
    // Recheck at the actual OS boundary, including after async clipboard and
    // focus work. A frame-time browser label must not authorize typing into a
    // chat that became foreground before paste/Enter.
    if (browserNavigation) {
      const identity = ctx.foregroundIdentity?.();
      const violation =
        require("./action-semantics").browserNavigationPrecondition(steps, {
          app: identity?.name,
        });
      if (violation)
        throw new Reobserve(
          `${violation.reason} ${violation.hint}`,
          violation.code,
        );
      if (
        browserIdentity &&
        (browserIdentity.name !== identity.name ||
          (browserIdentity.pid != null && browserIdentity.pid !== identity.pid))
      )
        throw new Reobserve(
          "The browser foreground changed during URL navigation. No further input was sent; inspect the current browser before continuing.",
          "browser-target-unverified",
        );
      browserIdentity ??= { ...identity };
    }
    if (!effects) return;
    if (effectId == null) {
      effectId = effects.ledger.prepare(step, {
        ...effects.context,
        beforeForeground: ctx.foregroundIdentity?.(),
        frame: receipt.frame,
      });
      (receipt.effectIds ??= []).push(effectId);
      batchEffects.add(effectId);
    }
    effects.ledger.transition(effectId, "dispatched");
  }
  const clicks = ctx.clicks ?? watchClicks(driver);
  const inspect = actionGuard({
    clicks,
    mode: ctx.mode,
    motion: ctx.motion,
    point,
    signal,
    alignPhysical: driver.alignPhysical,
    checkContext: () => ctx.checkTarget?.(),
    taken: () => ctx.taken(),
    move: (p) => {
      ctx.checkWork?.();
      return driver.move(p, false);
    },
  });
  async function check(align = false) {
    do {
      const current = await inspect(last, {
        strict: down || held.size > 0,
        align,
        postedFrom,
      });
      postedFrom = undefined;
      signal.throwIfAborted();
      ctx.checkWork?.();
      if (!ctx.hesitating?.()) return current;
      await delay(8, null, { signal });
    } while (true);
  }
  async function checkBoundFocus(step) {
    if (!focusBinding) return;
    if (!require("./focus-navigation").continuation(step))
      throw new Reobserve(
        "This input needs a new decision after focus navigation; no dependent input was sent.",
        "focus-changed",
      );
    if (
      (["type", "paste"].includes(step.action) ||
        /^(?:meta|ctrl)\+a$/u.test(step.text || "")) &&
      focusBinding.control?.role !== "textfield"
    )
      throw new Reobserve(
        "Text input requires the bound editable control, not a focused button/link.",
        "focus-changed",
      );
    const matches = await ctx.verifyFocusBinding?.(focusBinding, {
      signal,
      check: () => {
        ctx.checkWork?.();
        ctx.checkTarget?.();
      },
    });
    await check();
    if (matches !== true)
      throw new Reobserve(
        "The bound control no longer has native focus. The dependent input was not sent; inspect locally or use another route.",
        "focus-changed",
      );
  }
  function release() {
    // Abort listeners must never throw: one failing release must not prevent
    // the other keys/buttons from being released or crash the process.
    const attempt = (fn) => {
      try {
        fn();
        return true;
      } catch {
        receipt.releaseErrors = (receipt.releaseErrors || 0) + 1;
        receipt.error ||=
          "Could not release an input. Check held keys/buttons before continuing.";
      }
    };
    if (down) {
      if (attempt(() => driver.mouseButton(point(), false))) down = false;
    }
    for (const k of held) {
      if (attempt(() => driver.modifier(k, false))) held.delete(k);
    }
    receipt.releasePending = down || held.size > 0;
  }
  async function wait(ms) {
    while (ms > 0) {
      const n = Math.min(ms, 40);
      await delay(n, null, { signal });
      await check();
      ms -= n;
    }
  }
  function dispatched(motion = false) {
    if (!ctx.visualTiming) return;
    const now = performance.now();
    ctx.visualTiming.firstInputAt ??= now;
    if (!motion) ctx.visualTiming.firstEffectAt ??= now;
  }
  function keySent() {
    if (ctx.visualTiming) ctx.visualTiming.lastAutoKey = performance.now();
    dispatched();
  }
  async function move(s, smooth) {
    const from = last,
      to = location(s, last, bounds);
    const ms = smooth
      ? duration(Math.hypot(to.x - from.x, to.y - from.y), s.speed || ctx.speed)
      : 0;
    const frames = Math.max(1, Math.ceil(ms / 10));
    for (let i = 1; i <= frames; i++) {
      const previous = await check();
      const u = i / frames,
        t = u * u * (3 - 2 * u);
      const next = {
        x: Math.round(from.x + (to.x - from.x) * t),
        y: Math.round(from.y + (to.y - from.y) * t),
      };
      try {
        driver.move(next, down);
      } catch (error) {
        if (down || held.size || s.deletion) throw error;
        await settleWindowsMove(error, driver, signal, check);
      }
      last = next;
      dispatched(true);
      if (ctx.postedMoves) postedFrom = previous;
      await delay(ms ? ms / frames : 8, null, { signal });
    }
    await check();
  }
  signal.addEventListener("abort", release, { once: true });
  try {
    for (const proposed of steps) {
      let s = proposed;
      let textEdit = false;
      await check();
      // Focus proof verifies navigation only, never a subsequent edit/submit.
      if (focusBinding && sendsInput(s)) {
        delete receipt.structuredEvidence;
        if (focusSubmitted)
          throw new Reobserve(
            "Focus workflow submitted/activated a control. Inspect the resulting view before further input; the completed prefix was retained.",
            "focus-changed",
          );
      }
      if (ctx.progress?.(s) === true) await wait(35);
      const started = performance.now();
      if (s.implicitDeletion && ctx.editableFocus) {
        // A bare Delete can edit a field or remove an object. The key name
        // and a model-written target cannot tell which. Use fresh native
        // focus, and never bypass an explicit deletion marker/modifier.
        const focused = await ctx.ensureFocus?.(signal);
        signal.throwIfAborted();
        ctx.checkWork?.();
        const editable = focused !== false && (await ctx.editableFocus(signal));
        signal.throwIfAborted();
        ctx.checkWork?.();
        if (editable === true) {
          s = { ...s };
          delete s.deletion;
          textEdit = true;
        }
      }
      if (s.deletion) {
        effects?.ledger.assertReplaySafe(s, effects.context);
        const prior = last;
        const approval = Object.freeze({
          signal,
          step: Object.freeze({ ...s }),
          token:
            effects?.context.token &&
            Object.freeze({ ...effects.context.token }),
          frame: receipt.frame,
          check: () => {
            ctx.checkWork?.();
            ctx.checkTarget?.();
          },
        });
        let approvedPoint;
        const acknowledge = () => {
          signal.throwIfAborted();
          approval.check();
          clicks?.acknowledge();
          ctx.acknowledgeReview?.();
          approvedPoint = point();
        };
        if (!(await approve(s.deletion, acknowledge, approval)))
          throw Error("Deletion cancelled");
        signal.throwIfAborted();
        ctx.checkWork?.();
        // Restore can await native focus. Do not acknowledge input AGAIN at
        // its end: a second click/key/movement there is a genuine takeover.
        last = approvedPoint ?? point();
        const previous = await check();
        if (
          (["click", "double", "right"].includes(s.action) &&
            s.x === undefined) ||
          s.action === "drag"
        ) {
          if (!inside(prior, bounds))
            throw Error("Move to the selected display first.");
          driver.move(prior, false);
          if (ctx.postedMoves) postedFrom = previous;
          last = prior;
          await delay(12, null, { signal });
          await check();
        }
      }

      if (marks.includes(s.action))
        mark({ ...s, endpoints: s.action === "line" });
      else {
        // Keyboard events go to the frontmost application. If AnyDive still
        // owns the session (for example after the bar was shown), hand focus
        // back to the target app before sending keys.
        if (
          [
            "press",
            "hotkey",
            "type",
            "paste",
            "keydown",
            "keyup",
            "focus_next",
            "focus_previous",
          ].includes(s.action)
        ) {
          const focused = await ctx.ensureFocus?.(signal);
          if (focused === false)
            throw new Reobserve(
              "Could not focus the target app. No keyboard input was sent.",
              "focus-unavailable",
            );
          signal.throwIfAborted();
          if (focused === true) receipt.focusVerified = true;
        }
        switch (s.action) {
          case "focus_next":
          case "focus_previous":
          case "activate":
          case "media_pause":
          case "media_play":
          case "media_seek":
          case "media_volume": {
            const began = performance.now();
            const result = ctx.structuredAction
              ? await ctx.structuredAction(s, {
                  signal,
                  previousBinding: focusBinding,
                  check: () => {
                    ctx.checkWork?.();
                    ctx.checkTarget?.();
                  },
                  dispatch: async () => {
                    await check();
                    dispatch(s);
                  },
                  pressKey: async (key) => {
                    if (
                      !require("./focus-navigation").isFocusNavigation(s) ||
                      !["tab", "shift+tab"].includes(key)
                    )
                      throw Error("Unsupported local navigation key.");
                    await check();
                    dispatch(s);
                    driver.press(key);
                    keySent();
                  },
                })
              : {
                  status: "not-dispatched",
                  failureKind: "unavailable",
                  reason:
                    "Structured interface unavailable; choose keyboard or visual targeting.",
                };
            signal.throwIfAborted();
            ctx.checkWork?.();
            (receipt.interfaces ??= []).push({
              action: s.action,
              route: result.route,
              status: result.status,
              durationMs: Math.round(performance.now() - began),
              ...(Number.isInteger(result.keyCount) && {
                keyCount: result.keyCount,
                trace: result.trace,
                stepIndex: receipt.completed,
                target: s.text,
              }),
            });
            if (require("./focus-navigation").isFocusNavigation(s))
              focusBinding =
                result.status === "verified" ? result.focusBinding : null;
            if (
              require("./focus-navigation").isFocusNavigation(s) &&
              result.status === "verified" &&
              !focusBinding
            )
              throw new Reobserve(
                "Native focus result lacks its bound control; dependent input was not sent.",
                "focus-changed",
              );
            const structuredEvidence =
              result.status === "verified"
                ? {
                    evidenceSource: "structured-state",
                    adapterSource: String(
                      result.evidence?.source ||
                        result.route ||
                        "structured-state",
                    ).slice(0, 80),
                    evidence: String(
                      result.evidence?.detail ||
                        result.reason ||
                        `Adapter verified the local ${s.action} result.`,
                    ).slice(0, 500),
                    ...(Number.isFinite(result.evidence?.observedAt) && {
                      observedAt: result.evidence.observedAt,
                    }),
                  }
                : null;
            if (
              effectId != null &&
              ["not-dispatched", "incomplete", "verified"].includes(
                result.status,
              )
            ) {
              effects.ledger.reconcile(effectId, {
                state: result.status === "verified" ? "verified" : "failed",
                evidence: {
                  type:
                    result.status === "verified" ||
                    result.status === "incomplete"
                      ? "observation"
                      : "receipt",
                  effectId,
                  at: effects.ledger.clock(),
                  detail:
                    result.status === "verified"
                      ? structuredEvidence.evidence
                      : result.status === "incomplete"
                        ? result.evidence?.detail || result.reason
                        : "Structured adapter confirmed no operation was dispatched.",
                },
              });
              if (
                result.status === "verified" &&
                (!require("./focus-navigation").isFocusNavigation(s) ||
                  receipt.completed === 0)
              )
                receipt.structuredEvidence = {
                  action: s.action,
                  ...structuredEvidence,
                  outcome: "verified",
                  effectId,
                };
            }
            if (!["dispatched", "verified"].includes(result.status)) {
              receipt.error =
                result.reason ||
                "Structured result unavailable; inspect before choosing another route.";
              receipt.failed = s.action;
              receipt.failedIndex = receipt.completed;
              receipt.notDispatched = result.status === "not-dispatched";
              receipt.failureKind = result.failureKind;
              return;
            }
            if (!require("./focus-navigation").isFocusNavigation(s)) keySent();
            break;
          }
          case "open":
          case "switch": {
            if (!ctx.switchApp)
              throw Error("Application switching unavailable.");
            try {
              dispatch(s);
              await ctx.switchApp(s.text, s.action === "open", signal);
            } catch (error) {
              if (signal.aborted) throw error;
              receipt.error =
                (error?.recovery ||
                  error?.message ||
                  "Could not open the app.") +
                " The rest of this batch was not sent. Inspect the screen and continue with a different path.";
              receipt.failed = s.action;
              return;
            }
            keySent();
            await delay(220, null, { signal });
            break;
          }
          case "focus": {
            if (!ctx.focusApp) throw Error("Focusing an app is unavailable.");
            try {
              dispatch(s);
              await ctx.focusApp(s.text || "", signal);
            } catch (error) {
              if (signal.aborted) throw error;
              receipt.error =
                (error?.recovery ||
                  error?.message ||
                  "Could not focus the app.") +
                " The rest of this batch was not sent. Inspect the screen and continue with a different path.";
              receipt.failed = s.action;
              return;
            }
            keySent();
            await delay(220, null, { signal });
            break;
          }
          case "open_url": {
            if (!ctx.openUrl) throw Error("Opening a website is unavailable.");
            try {
              dispatch(s);
              await ctx.openUrl(s.text, signal);
            } catch (error) {
              if (signal.aborted) throw error;
              receipt.error =
                (error?.recovery ||
                  error?.message ||
                  "Could not open the URL.") +
                " The rest of this batch was not sent. Inspect the screen and continue.";
              receipt.failed = s.action;
              return;
            }
            keySent();
            await delay(220, null, { signal });
            break;
          }
          case "move":
            await move(s, true);
            break;
          case "drag": {
            const own = !down;
            if (own) {
              if (!inside(last, bounds))
                throw Error("Move to the selected display first.");
              if (ctx.beforePointer?.(last)) await wait(35);
              await check(true);
              down = true;
              dispatch(s);
              driver.mouseButton(last, true);
              dispatched();
            }
            await move(s, true);
            await check();
            if (own) {
              driver.mouseButton(last, false);
              down = false;
            }
            break;
          }
          case "click":
          case "right":
          case "double":
            if (s.x !== undefined) await move(s, !!ctx.smoothClicks);
            if (!inside(last, bounds))
              throw Error("Move to the selected display first.");
            if (ctx.recheckCenter && !s.relative) {
              await ctx.recheckCenter(
                s.x === undefined ? normalizedLocation(last, bounds) : s,
              );
              await check();
            }
            if (ctx.beforePointer?.(last)) await wait(35);
            await check(true);
            ctx.verifyClick?.();
            if (ctx.visualTiming) {
              const normalized = normalizedLocation(last, bounds);
              receipt.pointer = {
                state: "attempted",
                bounds: { ...bounds },
                normalized: [normalized.x, normalized.y],
                target: [last.x, last.y],
              };
              try {
                const cursor = point();
                receipt.pointer.cursorBefore = [cursor.x, cursor.y];
                if (ctx.foregroundIdentity) {
                  const foreground = ctx.foregroundIdentity();
                  receipt.pointer.externalForeground = !!foreground;
                  receipt.pointer.foregroundPid = foreground?.pid;
                }
              } catch {} // Optional diagnostics must never change execution.
            }
            dispatch(s);
            try {
              driver.click(
                last,
                s.action === "right" ? "right" : "left",
                s.action === "double" ? 2 : 1,
              );
            } catch (error) {
              if (receipt.pointer)
                receipt.pointer.state =
                  error instanceof PointerAlignmentError
                    ? "rejected"
                    : "uncertain";
              // This typed guard is explicitly pre-click. Generic native
              // exceptions do NOT carry that guarantee and stay unknown.
              if (effectId != null && error instanceof PointerAlignmentError)
                effects.ledger.reconcile(effectId, {
                  state: "failed",
                  evidence: {
                    type: "receipt",
                    effectId,
                    at: effects.ledger.clock(),
                    detail:
                      "Pointer validation rejected the click before posting input.",
                  },
                });
              throw error;
            }
            if (receipt.pointer) {
              receipt.pointer.state = "dispatched";
              try {
                const cursor = point();
                receipt.pointer.cursorAfter = [cursor.x, cursor.y];
              } catch {}
            }
            if (ctx.visualTiming)
              receipt.clickPoint = [
                Math.round(((last.x - bounds.x) * 1000) / bounds.width),
                Math.round(((last.y - bounds.y) * 1000) / bounds.height),
              ];
            dispatched();
            break;
          case "down":
          case "up":
            if (!inside(last, bounds))
              throw Error("Move to the selected display first.");
            if (ctx.beforePointer?.(last)) await wait(35);
            await check(s.action === "down");
            if (s.action === "down") down = true;
            dispatch(s);
            driver.mouseButton(last, s.action === "down");
            if (s.action === "up") down = false;
            dispatched();
            break;
          case "keydown":
            dispatch(s);
            held.add(s.text);
            driver.modifier(s.text, true);
            keySent();
            break;
          case "keyup":
            dispatch(s);
            driver.modifier(s.text, false);
            keySent();
            held.delete(s.text);
            break;
          case "release":
            release();
            if (receipt.releasePending) throw Error(receipt.error);
            break;
          case "scroll":
            if (!inside(last, bounds))
              throw Error("Move to the selected display first.");
            {
              const violation = ctx.checkStep?.(s);
              if (violation)
                throw Object.assign(new Reobserve(violation.reason), {
                  code: violation.code,
                });
            }
            if (ctx.beforePointer?.(last)) await wait(35);
            const focused = await ctx.ensureFocus?.(signal);
            if (focused === false)
              throw new Reobserve(
                "Could not focus the target app. No scroll was sent.",
                "focus-unavailable",
              );
            if (focused === true) receipt.focusVerified = true;
            await check(true);
            if (ctx.beforeScroll) {
              await ctx.beforeScroll(s, signal);
              await check(true);
            }
            dispatch(s);
            try {
              await require("../scroll-dispatch").dispatchScroll(
                driver,
                s,
                last,
                bounds,
                receipt,
              );
            } catch (error) {
              // Only the native pre-post packet check proves no input was
              // sent. Other failures stay uncertain and must not be replayed.
              if (effectId != null && receipt.scroll?.state === "rejected")
                effects.ledger.reconcile(effectId, {
                  state: "failed",
                  evidence: {
                    type: "receipt",
                    effectId,
                    at: effects.ledger.clock(),
                    detail:
                      "Native wheel validation rejected input before posting.",
                  },
                });
              throw error;
            }
            ctx.scrollSent?.(s, normalizedLocation(last, bounds));
            dispatched();
            break;
          case "press":
          case "hotkey":
            let copyBefore;
            {
              const violation = ctx.checkStep?.(s);
              if (violation)
                throw Object.assign(new Reobserve(violation.reason), {
                  code: violation.code,
                });
            }
            if (ctx.beforeScroll) {
              await ctx.beforeScroll(s, signal);
              await check();
            }
            // Focus can change while ensureFocus/beforeScroll awaits. Do
            // not carry editable permission across that asynchronous gap.
            if (textEdit && (await ctx.editableFocus(signal)) !== true)
              throw new Reobserve(
                "Editable focus changed. No Delete key was sent. Inspect the current control before editing.",
                "focus-changed",
              );
            try {
              await checkBoundFocus(s);
              copyBefore = await require("./copy-material").before(
                s,
                ctx,
                signal,
              );
              // A clipboard read may await permissions/IPC. Recheck ownership,
              // pointer and bound focus before dispatching the original key.
              await check();
              await checkBoundFocus(s);
              dispatch(s);
              driver.press(s.text);
              if (focusBinding && ["enter", "space"].includes(s.text))
                focusSubmitted = true;
            } catch (error) {
              // Escape cannot target a system panel (Spotlight) that reports
              // no foreground app. Skip it instead of aborting the task.
              if (!/No foreground app/i.test(error?.message || "")) throw error;
            }
            ctx.scrollSent?.(s, normalizedLocation(last, bounds));
            keySent();
            if (copyBefore)
              await require("./copy-material").after(
                copyBefore,
                ctx,
                receipt,
                signal,
              );
            break;
          case "paste":
          case "type": {
            const literal = require("./text-input");
            if (literal.needsClipboard(s, ctx)) {
              await literal.paste(s.text, {
                clipboard: ctx.clipboard,
                driver,
                signal,
                check: async () => {
                  await check();
                  await checkBoundFocus(s);
                },
                dispatch: () => dispatch(s),
              });
              keySent();
              break;
            }
            const chars = Array.from(s.text);
            for (let i = 0; i < chars.length; i += 60) {
              await check();
              await checkBoundFocus(s);
              dispatch(s);
              driver.type(chars.slice(i, i + 60).join(""));
              keySent();
              receipt.partialCharacters = Math.min(i + 60, chars.length);
              await delay(36, null, { signal });
            }
            break;
          }
          case "sleep":
          case "observe":
            await wait(s.ms);
            break;
          case "wait": {
            const ms = s.ms - performance.now();
            if (ms > 5000) throw Error("Wait too long.");
            await wait(ms);
            break;
          }
          case "inspect":
          case "display":
            break;
          default:
            throw Error("Invalid desktop action");
        }
      }
      delete receipt.partialCharacters;
      (receipt.durations ??= []).push(Math.round(performance.now() - started));
      receipt.completed++;
      receipt.at = Math.round(performance.now());
      // Verification belongs to a local adapter, never to model prose or a
      // successful return from the native driver. It is optional: unsupported
      // effects remain dispatched-unverified, not fabricated successes.
      if (effectId != null) {
        signal.throwIfAborted();
        ctx.checkWork?.();
        ctx.verifyEffect?.(s, effectId);
        signal.throwIfAborted();
        ctx.checkWork?.();
      }
      settlingEffect = effectId;
      effectId = null;
      if (
        [
          "click",
          "double",
          "right",
          "press",
          "hotkey",
          "up",
          "drag",
          "scroll",
        ].includes(s.action)
      )
        await wait(s.action === "press" && s.text === "meta" ? 250 : 40);
      settlingEffect = null;
    }
  } finally {
    try {
      if (effectId != null) effects.ledger.transition(effectId, "unknown");
      if (settlingEffect != null)
        effects.ledger.transition(settlingEffect, "unknown");
      // A later pre-dispatch failure says nothing about the settled prefix.
      // Do not turn a rejected clipboard preparation into an unknown hotkey.
      // Cancellation during the post-input settle happens AFTER effectId was
      // cleared. Preserve uncertainty for this invocation's sent prefix too;
      // do not accidentally downgrade already verified receipts or effects
      // owned by a different streamed invocation sharing the receipt object.
      if (signal.aborted)
        for (const id of batchEffects) effects.ledger.transition(id, "unknown");
      if (effects && receipt.effectIds?.length)
        receipt.effects = receipt.effectIds
          .map((id) => effects.ledger.get(id))
          .filter(Boolean);
    } finally {
      // Receipt/diagnostic failures must never skip native cleanup.
      signal.removeEventListener("abort", release);
      release();
    }
  }
}
module.exports = { execute, duration, location, sendsInput };
