const questions = require("../questions");
const { looksLikeMarkup } = require("./embedded");

// The same resident transport and memory can answer with the visual port
// closed. No capture, desktop executor, previous screenshot or implicit
// microphone/TTS opt-in is involved. Screen ink remains an explicit tool.
async function askText(pilot, text, decision) {
  const { c, env, harness } = pilot;
  if (pilot.run) pilot.pause();
  pilot.cancelPrefill();
  pilot.abortPreview();
  const speaker = pilot.speaker(env.speaker);
  const source = env.voiceMetrics ? "voice" : "text";
  env.voiceMetrics = env.submitted = env.clientWait = undefined;
  const run = (pilot.run = new AbortController());
  run.speaker = Object.freeze(speaker);
  const scope = `text:${speaker.id}`;
  const previous = harness.goalCurrent(scope);
  if (previous?.pendingQuestion)
    harness.updateGoal(text, { scope, objective: previous.objective });
  else harness.beginGoal(text, { scope, source, speakerId: speaker.id });
  const token = harness.goalToken(scope);
  const work = (run.work = harness.beginWork({
    kind: "planner",
    token,
    signal: run.signal,
  }));
  const signal = run.signal;
  const cancelWork = () => {
    if (work.signal.reason !== "completed") run.abort(work.signal.reason);
  };
  work.signal.addEventListener("abort", cancelWork, { once: true });
  const speechToken = Object.freeze({ signal });
  const intent = harness.current;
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
    if (memory?.ready) await memory.ready;
    signal.throwIfAborted();
    turn = memory?.start();
    const base = pilot.baseFor(true, false, { speaker });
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
    if (result.call || result.control) {
      cancelSpeech();
      answer = c.translate(
        "Turn on Live screen to operate the desktop. No actions were sent.",
      );
    } else if (result.ink) {
      cancelSpeech();
      if (
        speaker.role !== "owner" ||
        typeof env.screenInk !== "function" ||
        harness.current !== intent
      )
        throw Error("Screen annotation is unavailable for this turn.");
      answer = await env.screenInk(result.ink, signal);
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
    if (question) harness.setGoalQuestion(question, token);
    else harness.completeGoal(answer, token);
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
    harness.pauseGoal("text-interrupted", token);
  } finally {
    cancelSpeech();
    if (memory && turn && memory.active === turn)
      memory.finish(turn, text, "", "paused", { key: c.key, goal: token });
    work.signal.removeEventListener("abort", cancelWork);
    work.close();
    if (pilot.run === run) pilot.run = null;
  }
}

module.exports = { askText };
