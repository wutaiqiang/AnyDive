const questions = require("../questions");
const { looksLikeMarkup } = require("./embedded");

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
  if (pilot.run) pilot.pause();
  pilot.cancelPrefill();
  pilot.abortPreview();
  const source = env.voiceMetrics ? "voice" : "text";
  env.voiceMetrics = env.submitted = env.clientWait = undefined;
  const run = (pilot.run = new AbortController());
  run.speaker = Object.freeze(speaker);
  const signal = AbortSignal.any(
    [run.signal, intent?.controller.signal].filter(Boolean),
  );
  let token, work, sideCheckpoint, settledAside;
  const cancelWork = () => {
    if (work.signal.reason !== "completed") run.abort(work.signal.reason);
  };
  const speechToken = Object.freeze({ signal });
  const memory = pilot.dialogue;
  let turn,
    streamed = false,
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
    const previous = harness.goalCurrent(scope);
    if (previous?.pendingQuestion)
      harness.updateGoal(text, {
        scope,
        intent,
        objective: previous.objective,
      });
    else
      harness.beginGoal(text, { scope, intent, source, speakerId: speaker.id });
    token = harness.goalToken(scope);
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
      request: text,
      speaker: { id: speaker.id, name: speaker.name, role: speaker.role },
      taskContext: work.context(),
      conversation: memory?.context(text) ?? pilot.memory.context(),
      startupSystemTime: require("../system-clock").startupSystemTime(),
      ...(base.allowInk && { screenDrawingState: env.screenInkState?.() }),
    };
    pilot.wire.previous = null;
    pilot.wire.warm?.();
    c.status(c.translate("Thinking…"), "Thinking");
    const reply = await pilot.wire.send(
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
          streamed = c.streamReply?.(partial, speechToken) === true || streamed;
        },
        tool: cancelSpeech,
      },
    );
    signal.throwIfAborted();
    work.check();
    const result = decision(reply);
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
    } else if (result.ink) {
      cancelSpeech();
      if (
        speaker.role !== "owner" ||
        typeof env.screenInk !== "function" ||
        harness.intentCurrent(scope) !== intent
      )
        throw Error("Screen annotation is unavailable for this turn.");
      answer = await env.screenInk(result.ink, signal, inkToken);
      signal.throwIfAborted();
    } else answer = result.answer;
    if (!String(answer || "").trim()) throw Error("No answer from this model.");
    if (memory)
      memory.finish(turn, text, answer, "answered", {
        key: c.key,
        speaker: speaker.name || speaker.id,
        goal: token,
      });
    else pilot.memory.add(text, answer, speaker);
    const question = questions.fromReply(answer);
    if (!settledAside) {
      if (question) harness.setGoalQuestion(question, token);
      else harness.completeGoal(answer, token);
    }
    c.finishText?.(answer, speechToken);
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
    cancelSpeech();
    if (memory && turn && memory.active === turn)
      memory.finish(turn, text, "", "paused", { key: c.key, goal: token });
    work?.signal.removeEventListener("abort", cancelWork);
    work?.close();
    if (pilot.run === run) pilot.run = null;
  }
}

module.exports = { askText };
