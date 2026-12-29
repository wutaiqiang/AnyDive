const questions = require("../questions");
const { looksLikeMarkup } = require("./embedded");
const { textGoalOperation } = require("./turn-policy");

// The same resident transport and memory can answer with the visual port
// closed. No capture, desktop executor, previous screenshot or implicit
// microphone/TTS opt-in is involved. Screen ink remains an explicit tool.
async function askText(pilot, text, decision) {
  const { c, env, harness } = pilot;
  const speaker = pilot.speaker(env.speaker);
  const scope = `text:${speaker.id}`;
  const intent = harness.intentCurrent(scope);
  if (intent?.controller.signal.aborted) return;
  const inkToken = env.screenInkToken?.(intent, speaker);
  const mediaToken = env.systemMediaToken?.(intent, speaker);
  if (pilot.run) pilot.pause();
  pilot.cancelPrefill();
  pilot.abortPreview();
  const source = env.voiceMetrics ? "voice" : "text";
  const inputTiming = require("../system-clock").inputTiming(env.voiceMetrics);
  env.voiceMetrics = env.submitted = env.clientWait = undefined;
  const run = (pilot.run = new AbortController());
  run.speaker = Object.freeze(speaker);
  const signal = AbortSignal.any(
    [run.signal, intent?.controller.signal].filter(Boolean),
  );
  let token, work, sideCheckpoint, settledAside, planned, previous;
  const cancelWork = () => {
    if (work.signal.reason !== "completed") run.abort(work.signal.reason);
  };
  const speechToken = Object.freeze({ signal });
  const memory = pilot.dialogue;
  let turn,
    streamed = false,
    textFinished = false,
    answer = "";
  const cancelSpeech = () => {
    c.cancelText?.(speechToken);
    if (streamed) c.cancelReply?.(speechToken);
    streamed = false;
  };
  try {
    if (memory?.ready)
      await require("../visual-lanes").abortable(memory.ready, signal);
    signal.throwIfAborted();
    if (pilot.run !== run) return;
    sideCheckpoint = harness.checkpointGoal(scope);
    previous = harness.goalCurrent(scope);
    planned = textGoalOperation(previous, text);
    const options = { scope, intent, source, speakerId: speaker.id };
    if (planned.operation === "ignore") return;
    if (["cancel", "interrupt"].includes(planned.operation)) {
      if (previous) {
        if (planned.operation === "cancel") harness.cancelGoal("user", options);
        else harness.pauseGoal("user", options);
      }
      c.done(
        c.translate(
          previous
            ? planned.operation === "cancel"
              ? "Task cancelled"
              : "Paused · Add instructions or resume"
            : "No task is paused.",
        ),
      );
      return;
    }
    if (planned.operation === "answer" || planned.operation === "modify")
      harness.updateGoal(text, { ...options, objective: planned.goal });
    else if (planned.operation === "continue") harness.resumeGoal(options);
    else if (planned.operation === "stack") harness.stackGoal(text, options);
    else harness.beginGoal(text, options);
    token = harness.goalToken(scope);
    require("../interaction-trace").goal(token);
    work = run.work = harness.beginWork({ kind: "planner", token, signal });
    work.signal.addEventListener("abort", cancelWork, { once: true });
    if (work.signal.aborted) cancelWork();
    work.check();
    turn = memory?.start();
    const base = pilot.baseFor(true, false, { speaker });
    // Local assistant controls do not require screenshots or desktop input
    // authority. Keep the desktop tool absent for every text-only request.
    if (
      speaker.role === "owner" &&
      typeof env.assistantControl === "function"
    ) {
      base.localOnly = true;
      delete base.inkOnly;
      base.allowAssistant = true;
      delete base.tool_choice;
    }
    base.instructions +=
      "\nScreen sharing is off. No images are supplied. Answer concisely in text. Ask the user to enable live screen for desktop actions or visual questions; never claim to see the screen or to have executed input. An explicit screen_ink request can still draw/clear the overlay without reading the screen.";
    const context = {
      runtime: pilot.runtimeFor(true, speaker),
      request: text,
      outputContract: require("../reply-delivery").outputContract(
        env.outputChannels?.(),
      ),
      speaker: { id: speaker.id, name: speaker.name, role: speaker.role },
      taskContext: work.context(),
      conversation: memory?.context(text) ?? pilot.memory.context(),
      ...(planned.operation === "answer" && {
        answeredQuestion: {
          id: previous.pendingQuestion.id,
          text: previous.pendingQuestion.text,
          answer: text,
        },
      }),
      ...(planned.operation === "conversation" &&
        previous?.pendingQuestion && {
          unrelatedPendingQuestion: {
            referenceOnly: true,
            goalId: previous.id,
            text: previous.pendingQuestion.text,
          },
        }),
      audioRuntime: env.audioRuntime?.(speaker),
      startupSystemTime: require("../system-clock").startupSystemTime(),
      ...(base.allowInk && { screenDrawingState: env.screenInkState?.() }),
      inputSource: require("../asr-phonetics").inputSource(source),
      ...(inputTiming && { inputTiming }),
      timeContext: require("../system-clock").decisionTime(),
    };
    pilot.wire.previous = null;
    pilot.wire.warm?.();
    c.status(c.translate("Thinking…"), "Thinking");
    const send = () =>
      pilot.wire.send(
        base,
        [],
        () => [{ role: "user", content: JSON.stringify(context) }],
        signal,
        {},
        (message, values) => {
          if (!signal.aborted && pilot.run === run)
            c.status(c.translate(message, values));
        },
        undefined,
        {
          text: (partial) => {
            if (
              signal.aborted ||
              pilot.run !== run ||
              !partial?.trim() ||
              looksLikeMarkup(partial)
            )
              return;
            c.streamText?.(partial, speechToken);
            streamed =
              c.streamReply?.(partial, speechToken) === true || streamed;
          },
          tool: cancelSpeech,
        },
      );
    let result = decision(await send());
    signal.throwIfAborted();
    work.check();
    if (result.media) {
      cancelSpeech();
      if (
        !base.allowMedia ||
        speaker.role !== "owner" ||
        harness.intentCurrent(scope) !== intent ||
        typeof env.readSystemMedia !== "function"
      )
        throw Error("Media context unavailable for this turn.");
      context.mediaContext = await env.readSystemMedia(
        result.media,
        signal,
        mediaToken,
      );
      signal.throwIfAborted();
      work.check();
      base.allowMedia = false;
      base.tool_choice = "none";
      pilot.wire.previous = null;
      result = decision(await send());
      signal.throwIfAborted();
      work.check();
      if (
        result.media ||
        result.call ||
        result.control ||
        result.ink ||
        result.location ||
        result.observation
      )
        throw Error(
          "Media reference is answer-only. No tools or actions were authorized.",
        );
    }
    if (result.control) {
      cancelSpeech();
      if (
        speaker.role !== "owner" ||
        typeof env.assistantControl !== "function"
      )
        throw Error("Assistant settings are unavailable for this speaker.");
      answer = await env.assistantControl(result.control, signal);
      signal.throwIfAborted();
      work.check();
      work.signal.removeEventListener("abort", cancelWork);
      work.close();
      settledAside = harness.finishGoalAside(answer, {
        checkpoint: sideCheckpoint,
        token,
      });
      if (!settledAside)
        throw new DOMException("Assistant setting superseded.", "AbortError");
    } else if (result.call) {
      cancelSpeech();
      answer = c.translate(
        "Turn on Live screen to operate the desktop. No actions were sent.",
      );
      harness.blockGoal(
        "screen-disabled",
        {
          kind: "capability",
          reason:
            "No desktop input tools are available while live screen is off.",
        },
        token,
      );
    } else if (result.ink) {
      cancelSpeech();
      if (
        speaker.role !== "owner" ||
        typeof env.screenInk !== "function" ||
        harness.intentCurrent(scope) !== intent
      )
        throw Error("Screen annotation is unavailable for this turn.");
      const drawingResult = await env.screenInk(
        result.ink,
        signal,
        inkToken,
        text,
      );
      signal.throwIfAborted();
      answer = require("../screen-ink-tool").resultMessage(
        drawingResult,
        c.translate,
      );
    } else answer = result.answer;
    if (typeof answer !== "string" || !answer.trim())
      throw Error("No answer from this model.");
    const question = questions.fromReply(answer);
    const status = result.call
      ? "paused"
      : question
        ? "clarification"
        : "answered";
    if (memory)
      memory.finish(turn, text, answer, status, {
        key: c.key,
        speaker: speaker.name || speaker.id,
        speakerIdentity: speaker,
        goal: token,
      });
    else
      pilot.memory.add(text, answer, speaker, {
        goal: token,
        key: c.key,
        status,
      });
    // The response owns its output, but settlement may pause/restore a Goal.
    // Retire its worker first so that pausing the Goal cannot cancel the very
    // question that needs to be displayed/read to the user.
    work.signal.removeEventListener("abort", cancelWork);
    work.close();
    if (
      !settledAside &&
      !question &&
      planned.operation === "conversation" &&
      ["active", "paused"].includes(previous?.status)
    )
      settledAside = harness.finishGoalAside(answer, {
        checkpoint: sideCheckpoint,
        token,
      });
    if (!settledAside) {
      if (question) {
        harness.setGoalQuestion(question, token);
        harness.pauseGoal("question", token);
      } else {
        const completed = harness.completeGoal(answer, token);
        if (!completed) harness.pauseGoal("unresolved", token);
        else if (harness.goalStack(scope).length)
          harness.popGoal({ scope, intent });
      }
    }
    signal.throwIfAborted();
    c.finishText?.(answer, speechToken);
    textFinished = true;
    const finishedStream = streamed;
    if (streamed) {
      streamed = false;
      c.finishReply?.(answer, speechToken);
    }
    c.done(answer, {
      kind: "answer",
      question: true,
      ...(finishedStream && { streamed: true, replyToken: speechToken }),
    });
    memory?.schedule(pilot.wire, c.model, {
      voice: env.voiceActive?.(),
      speaking: env.transcribing,
    });
  } catch (error) {
    cancelSpeech();
    if (!signal.aborted) c.fail(error.message);
    if (token) harness.pauseGoal("text-interrupted", token);
  } finally {
    if (!textFinished) cancelSpeech();
    if (memory && turn && memory.active === turn)
      memory.finish(turn, text, "", "paused", {
        key: c.key,
        goal: token,
        speaker: speaker.name || speaker.id,
        speakerIdentity: speaker,
      });
    work?.signal.removeEventListener("abort", cancelWork);
    work?.close();
    if (pilot.run === run) pilot.run = null;
  }
}

module.exports = { askText };
