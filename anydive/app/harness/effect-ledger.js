// Receipts survive goal replacement. There is no inference of application
// success from an OS dispatch, a changed frame, or a model saying "done".
// Keep unresolved effects in memory; refuse admission rather than evicting
// them when the ledger fills. Never persist typed payloads or credentials.
const { createHash } = require("node:crypto");
const { describeStep } = require("../pilot/working-memory");

class UncertainEffect extends Error {
  constructor(id) {
    super(
      "A previous matching input may already have taken effect. Inspect the application and reconcile its receipt before repeating it.",
    );
    this.name = "UncertainEffect";
    this.effectId = id;
  }
}

function risky(step) {
  return (
    step.deletion ||
    [
      "activate",
      "media_pause",
      "media_play",
      "media_seek",
      "media_volume",
      "click",
      "double",
      "right",
      "drag",
      "down",
      "type",
      "paste",
      "open",
      "switch",
      "open_url",
    ].includes(step.action) ||
    (["press", "hotkey"].includes(step.action) &&
      !/^(?:esc|escape|left|right|up|down|tab)$/i.test(step.text || ""))
  );
}

class EffectLedger {
  constructor({
    clock = () => performance.now(),
    maxEntries = 256,
    publish,
  } = {}) {
    this.clock = clock;
    this.maxEntries = maxEntries;
    this.publish = publish;
    this.rows = new Map();
    this.serial = 0;
  }
  // Check before asking for another confirmation too. Approval cannot make
  // an unknown deletion safe to replay, and must not become an empty ritual.
  assertReplaySafe(step, { app = "", display = "" } = {}) {
    const appTarget = ["open", "switch", "focus"].includes(step.action);
    const addressed = appTarget || step.action === "open_url";
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          // Both open and switch may use Spotlight/LaunchServices. Changing
          // the verb must not bypass an unresolved launch of the same app.
          action: appTarget ? "application" : step.action,
          text: step.text,
          x: step.x,
          y: step.y,
          relative: step.relative,
          // Approval metadata does not change the OS key that was sent.
          // A new editable-focus classification (or a new delete marker)
          // must not make an unknown key effect eligible for replay.
          deletion: ["press", "hotkey"].includes(step.action)
            ? undefined
            : !!step.deletion,
          // Launches target an explicit app/URL. A changed foreground or
          // monitor does not make a possibly completed launch safe to repeat.
          app: addressed ? "" : app,
          display: addressed ? "" : display,
        }),
      )
      .digest("hex");
    if (risky(step)) {
      // Changing AX/DOM into pointer/typing is not evidence that an unknown
      // operation failed. Keep harmless navigation/other-app work available,
      // but reconcile this surface before another potentially dependent edit.
      const prerequisite =
        appTarget ||
        step.action === "open_url" ||
        (["press", "hotkey"].includes(step.action) &&
          /^(?:(?:meta|ctrl)\+(?:f|l|tab)|(?:shift\+)?tab|esc|escape)$/u.test(
            step.text || "",
          ));
      const pendingInterface =
        !prerequisite &&
        [...this.rows.values()].find(
          (row) =>
            row.state === "unknown" &&
            row.app === String(app).slice(0, 100) &&
            row.display === String(display).slice(0, 100) &&
            /^(?:activate |media_(?:pause|play|seek|volume)(?: |$))/u.test(
              row.action,
            ),
        );
      if (pendingInterface) throw new UncertainEffect(pendingInterface.id);
      const prior = [...this.rows.values()].find(
        (row) => row.fingerprint === fingerprint && row.state === "unknown",
      );
      if (prior) throw new UncertainEffect(prior.id);
    }
    return fingerprint;
  }
  prepare(
    step,
    { token, app = "", display = "", frame = 0, beforeForeground } = {},
  ) {
    if (!token || token.scope !== "desktop")
      throw Error("Missing desktop effect ownership.");
    const fingerprint = this.assertReplaySafe(step, { app, display });
    if (this.rows.size >= this.maxEntries) {
      const disposable = [...this.rows.values()].find(
        (row) =>
          ["verified", "failed", "compensated"].includes(row.state) ||
          row.state === "dispatched",
      );
      if (disposable) this.rows.delete(disposable.id);
      else
        throw Error(
          "Effect ledger is full of unresolved inputs. Inspect pending effects before continuing.",
        );
    }
    const row = {
      ...require("../interaction-trace").current(),
      id: ++this.serial,
      ...token,
      frame,
      app: String(app).slice(0, 100),
      display: String(display).slice(0, 100),
      action: describeStep(step),
      ...(["open", "switch", "focus"].includes(step.action) && {
        expectation: {
          kind: "foreground",
          target: String(step.text || "").slice(0, 120),
        },
      }),
      ...(step.action === "open_url" && {
        expectation: {
          kind: "page-address",
          target: require("../browser-tabs").normalizeUrl(step.text, {
            preserveFragment: true,
          }),
        },
      }),
      fingerprint,
      risky: !!risky(step),
      state: "prepared",
      at: this.clock(),
      ...(["open", "switch", "focus"].includes(step.action) &&
      validIdentity(beforeForeground)
        ? { restore: { kind: "foreground", before: { ...beforeForeground } } }
        : {}),
    };
    this.rows.set(row.id, row);
    this.publish?.("effect.prepared", this.view(row));
    return row.id;
  }
  transition(id, state) {
    const row = this.rows.get(id);
    if (!row) return null;
    const allowed = {
      prepared: ["dispatched", "failed"],
      dispatched: ["dispatched", "unknown"],
      unknown: ["unknown"],
    };
    if (!allowed[row.state]?.includes(state)) return null;
    row.state = state;
    row.updatedAt = this.clock();
    this.publish?.("effect." + state, this.view(row));
    return this.view(row);
  }
  // Called only by a trusted observation/receipt adapter, never directly from
  // model-generated prose. Compensation must identify this exact effect.
  reconcile(id, { state, evidence } = {}) {
    const row = this.rows.get(id);
    const now = this.clock();
    if (
      !row ||
      !["dispatched", "unknown"].includes(row.state) ||
      !["verified", "failed", "compensated"].includes(state) ||
      !["observation", "receipt", "user"].includes(evidence?.type) ||
      evidence.effectId !== id ||
      !String(evidence.detail || "").trim() ||
      !Number.isFinite(now) ||
      !Number.isFinite(evidence.at) ||
      evidence.at < (row.updatedAt ?? row.at) ||
      evidence.at > now
    )
      return null;
    row.state = state;
    row.evidence = {
      type: evidence.type,
      detail: String(evidence.detail).slice(0, 240),
      at: evidence.at,
    };
    row.updatedAt = now;
    this.publish?.("effect." + state, this.view(row));
    return this.view(row);
  }
  view(row) {
    const { fingerprint, risky, restore, ...value } = row;
    return structuredClone(value);
  }
  recordForeground(id, identity) {
    const row = this.rows.get(id);
    if (
      row?.state === "verified" &&
      row.restore &&
      validIdentity(identity) &&
      identity.pid !== row.restore.before.pid
    )
      row.restore.after = { ...identity };
  }
  recovery(id) {
    const row = this.rows.get(id);
    return row?.state === "verified" && row.restore?.after
      ? structuredClone(row.restore)
      : null;
  }
  recoverable() {
    return [...this.rows.values()]
      .filter((r) => r.state === "verified" && r.restore?.after)
      .map((r) => ({
        id: r.id,
        from: r.restore.before.name,
        to: r.restore.after.name,
      }));
  }
  compensated(id, evidence) {
    const row = this.rows.get(id),
      now = this.clock();
    if (
      row?.state !== "verified" ||
      !row.restore?.after ||
      evidence?.effectId !== id ||
      evidence?.type !== "observation" ||
      !String(evidence.detail || "").trim() ||
      !Number.isFinite(evidence.at) ||
      evidence.at < (row.updatedAt ?? row.at) ||
      evidence.at > now
    )
      return false;
    row.state = "compensated";
    row.updatedAt = now;
    row.evidence = {
      type: "observation",
      detail: String(evidence.detail).slice(0, 240),
      at: evidence.at,
    };
    this.publish?.("effect.compensated", this.view(row));
    return true;
  }
  get(id) {
    const row = this.rows.get(id);
    return row ? this.view(row) : null;
  }
  context(scope = "desktop", goalId) {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.scope === scope &&
          (goalId == null || row.goalId === goalId || row.state === "unknown"),
      )
      .slice(-24)
      .map((row) => this.view(row));
  }
  // Trusted observation adapters must not use the model's last-24 context
  // window as the source of truth. The ledger itself remains bounded.
  dispatched(scope, goalId) {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.scope === scope &&
          row.goalId === goalId &&
          row.state === "dispatched",
      )
      .map((row) => this.view(row));
  }
  unresolved(scope, goalId) {
    return [...this.rows.values()]
      .filter(
        (row) =>
          row.scope === scope &&
          row.goalId === goalId &&
          row.state === "unknown",
      )
      .map((row) => row.id);
  }
  reset() {
    this.rows.clear();
  }
}
function validIdentity(value) {
  return (
    Number.isInteger(value?.pid) &&
    value.pid > 0 &&
    typeof value.bundle === "string" &&
    value.bundle.length > 0 &&
    value.bundle.length <= 4096 &&
    typeof value.name === "string" &&
    value.name.length > 0 &&
    value.name.length <= 120
  );
}

module.exports = { EffectLedger, UncertainEffect };
