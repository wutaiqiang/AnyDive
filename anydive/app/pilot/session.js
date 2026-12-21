const questions = require("../questions");
const interaction = require("../interaction");
const { DesktopFormatError } = require("../chat-stream");
const { Memory, excerpt } = require("./memory");
const { Transport } = require("./transport");
const { parse, instructions } = require("./dsl");
const { CommandStream } = require("./stream");
const { execute, sendsInput } = require("./execute");
const {
  Reobserve,
  Takeover,
  PointerAlignmentError,
} = require("../input-guard");
function options(p = {}) {
  const integer = (v, d, max) =>
    Number.isInteger(v) && v >= 1 && v <= max ? v : d;
  return {
    effort: ["low", "medium", "high"].includes(p.effort) ? p.effort : "low",
    tier: ["default", "priority"].includes(p.tier) ? p.tier : "default",
    speed: ["fast", "balanced", "deliberate"].includes(p.speed)
      ? p.speed
      : "balanced",
    minutes: integer(p.minutes, 15, 180),
    tokens: integer(p.tokens, 200000, 5000000),
  };
}
function decision(r) {
  if (r?.status !== "completed" || r.error || !Array.isArray(r.output))
    throw Error("Incomplete OpenAI response.");
  const calls = [],
    answers = [];
  for (const o of r.output) {
    if (o.status && o.status !== "completed")
      throw Error("Incomplete OpenAI output.");
    if (o.type === "reasoning") continue;
    if (
      o.type === "function_call" &&
      ["desktop", "ask_user"].includes(o.name) &&
      o.call_id &&
      typeof o.arguments === "string"
    ) {
      let args;
      try {
        args = JSON.parse(o.arguments);
      } catch {
        throw new DesktopFormatError("Invalid tool response.");
      }
      if (o.name === "ask_user") {
        calls.push({ ...o, question: questions.validate(args) });
        continue;
      }
      if (typeof args?.commands !== "string")
        throw new DesktopFormatError("Invalid tool response.");
      calls.push({ ...o, input: args.commands });
      continue;
    }
    if (o.type === "message") {
      for (const p of o.content) answers.push(p.text || p.refusal || "");
    } else if (
      o.type === "custom_tool_call" &&
      o.name === "desktop" &&
      typeof o.input === "string" &&
      typeof o.call_id === "string" &&
      o.call_id
    )
      calls.push(o);
    else throw Error("Unexpected OpenAI output.");
  }
  if (calls.length > 1 || (!calls.length && !answers.join("").trim()))
    throw Error("Expected one desktop batch or an answer.");
  return { call: calls[0], answer: answers.join("\n") };
}
// Short or explicitly connected follow-ups usually add to the task that just
// finished (for example “再点一下保存” or “换成第二个”). Long unrelated requests
// still start a fresh goal.
const supplementPrefix =
  /^(?:还有|另外|顺便|补充|对了|不过|但是|而且|并且|然后|再|也|先别|不要|别|不对|不是|就是|我是说|我说的是|意思是|准确地说|更正|纠正|改成|改为|换成|换用|用|把|将|加|加上|去掉|删掉|删除|接着|以及|and\b|also\b|plus\b|then\b|but\b|actually\b|instead\b|i mean\b|use\b|change\b|make\b|add\b)/iu;
const supplementaryReference =
  /(?:这个|那个|它|这里|那里|刚才|上面|前面|之前|当前|里面|下面|右边|左边)/u;
const actionLike =
  /(?:打开|进入|点击|双击|点一下|点开|搜索|查找|筛选|排序|关闭|保存|发送|删除|输入|滚动|切换|返回|刷新|open\b|go to\b|click\b|search\b|find\b|sort\b|filter\b|close\b|save\b|send\b|delete\b|type\b|scroll\b|switch\b)/iu;
const clarificationPrefix =
  /^(?:不对|不是|我是说|我说的是|意思是|准确地说|更正|纠正|只要|只说|只讲|只看|简短|再短|详细|具体|换成|改成|换用|用中文|用英文|英文|中文|总结|概括|解释|说明|补充|还有|另外|其实|就是|actually\b|i mean\b|instead\b)/iu;
function supplement(text) {
  const value = String(text)
    .trim()
    .replace(/[.。!！?？]+$/u, "")
    .trim();
  if (!value) return false;
  return (
    value.length <= 24 ||
    supplementPrefix.test(value) ||
    supplementaryReference.test(value)
  );
}
function questionClarification(text) {
  const value = String(text)
    .trim()
    .replace(/[.。!！?？]+$/u, "")
    .trim();
  if (!value) return false;
  if (actionLike.test(value)) return false;
  return (
    (interaction.readOnly(value) && supplement(value)) ||
    clarificationPrefix.test(value) ||
    supplementaryReference.test(value)
  );
}
const stats = [];
function clearStats() {
  stats.length = 0;
}
function summary() {
  const groups = new Map();
  for (const row of stats) {
    const label = [row.model, row.effort, row.tier].join(" / ");
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(row);
  }
  return [...groups].map(([key, list]) => {
    const samples = list.map((t) => t.total).sort((a, b) => a - b);
    const pct = (p) => Math.round(samples[Math.ceil(samples.length * p) - 1]);
    const sum = (k) => list.reduce((n, t) => n + (t[k] || 0), 0);
    return {
      key,
      count: list.length,
      p50: pct(0.5),
      p95: pct(0.95),
      actions: sum("actions"),
      tokens: sum("tokens"),
      last: list.at(-1),
      lastVoice: list.findLast((row) => row.voice)?.voice,
    };
  });
}
class Pilot {
  constructor(client, env) {
    this.c = client;
    this.env = env;
    this.settings = options(env.options);
    this.wire = env.wire || new Transport(client.key);
    this.log = [];
    this.seen = new Set();
    this.sequence = 0;
    this.screen = 1;
    this.memory = new Memory();
    this.goal = "";
    this.pending = false;
    this.endedAt = 0;
    this.voiced = false;
    this.calm = 0;
    this.holdUntil = 0;
    this.previewTurn = null;
    this.active = null;
  }
  candidate(probability) {
    if (probability >= 0.6) {
      if (this.voiced) return;
      this.voiced = true;
      // Hold inputs briefly for a fresh onset after a pause. Continuous audio
      // from this computer (for example a playing video) must not keep the
      // executor waiting indefinitely.
      if (this.calm >= 15) this.holdUntil = performance.now() + 300;
      this.calm = 0;
    } else {
      this.voiced = false;
      this.calm = probability < 0.35 ? Math.min(15, this.calm + 1) : 0;
    }
  }
  controls(display, input, revision) {
    const ctx = this.env.controls(display);
    const checkWindow = ctx.checkTarget ?? this.env.firstWindow?.check;
    return {
      ...ctx,
      ...input,
      checkTarget: () => {
        checkWindow?.();
        if (revision !== this.env.displayRevision?.()) throw new Reobserve();
      },
      hesitating: () => performance.now() < this.holdUntil,
    };
  }
  listen() {
    if (this.listening) return;
    this.env.capture.select(this.screen);
    this.listening = true;
  }
  clearSpeechFrame() {
    this.onset?.abort();
    this.onset = null;
    this.speechFrame = null;
  }
  speaking() {
    this.wire.warm?.();
    if (!this.listening) return;
    this.clearSpeechFrame();
    const capture = this.env.capture;
    const ctrl = (this.onset = new AbortController());
    capture.fence();
    void capture
      .frame(null, ctrl.signal)
      .then((frame) => {
        if (!ctrl.signal.aborted) this.speechFrame = frame;
      })
      .catch(() => {});
  }
  pause(options = {}) {
    this.holdUntil = 0;
    this.voiced = false;
    this.calm = 0;
    this.abortPreview();
    this.run?.abort();
    this.wire.close();
    if (!options.preserveSpeech) this.clearSpeechFrame();
    if (!this.listening) this.env.capture.stop();
  }
  close() {
    this.listening = false;
    this.memory.clear();
    this.abortPreview();
    this.pause();
    this.log = [];
    this.goal = "";
    this.pending = false;
    this.endedAt = 0;
    this.active = null;
    this.seen.clear();
  }
  baseFor(question) {
    const c = this.c;
    const settings = this.settings;
    return {
      model: c.model,
      ...(question ? { tool_choice: "none" } : {}),
      ...(c.askUser && !question && { allowQuestions: true }),
      store: false,
      max_output_tokens: 2048,
      parallel_tool_calls: false,
      instructions: question
        ? interaction.answerOnly + "\n" + c.preferences
        : instructions +
          (c.macShortcuts ? "\n" + c.macShortcuts : "") +
          (c.askUser ? interaction.instructions : "") +
          (c.askUser ? questions.instructions : "") +
          "\n" +
          c.preferences,
      service_tier: settings.tier,
      ...(/^gpt-[56]/.test(c.model)
        ? { reasoning: { effort: settings.effort }, text: { verbosity: "low" } }
        : {}),
    };
  }
  checkpointFor(text, question, image) {
    return () => [
      {
        role: "user",
        content: JSON.stringify({
          conversation: this.memory.context(),
          history: this.log.slice(-12),
          request: question ? text : this.goal,
          pausedGoal: question ? this.goal : undefined,
          instruction: question
            ? "Only answer. Keep the task paused."
            : "Prior turns are context only. Apply the latest user correction to the current goal. Resume from actual progress. Never replay completed actions.",
        }),
      },
      image,
    ];
  }
  imageFor(onset, voice, description, frame) {
    return {
      role: "user",
      content: [
        ...(onset && onset.images?.[0]
          ? [
              {
                type: "input_text",
                text: JSON.stringify({
                  referenceOnly:
                    "Past screen near speech onset. Resolve references here, act only on the latest screen.",
                  speechStart: voice.start,
                  speechEnd: voice.end,
                  ...onset.meta,
                }),
              },
              { type: "input_image", image_url: onset.images[0] },
            ]
          : []),
        { type: "input_text", text: JSON.stringify(description) },
        ...frame.images.map((image_url) => ({
          type: "input_image",
          image_url,
        })),
      ],
    };
  }
  // Start the request for an utterance whose pause window is still open.
  // Nothing is executed or announced until ask() confirms the final text.
  speculate(text, metrics) {
    if (this.run || !text || !text.trim()) return null;
    const c = this.c;
    const cmd = text
      .trim()
      .toLowerCase()
      .replace(/[.。!！?？,，]+$/u, "");
    if (
      /^(停|暂停|停一下|等一下|先别动|pause|wait|hold on|取消|取消任务|停止|停止任务|stop|cancel|cancel task)$/.test(
        cmd,
      ) ||
      (!this.pending && /^(继续|继续执行|resume|continue)$/.test(cmd)) ||
      (this.pending &&
        /^(进度怎么样|进度如何|现在到哪了|你在做什么|what are you doing|status)$/.test(
          cmd,
        ))
    )
      return null;
    const resume = /^(继续|继续执行|resume|continue)$/.test(cmd);
    const wasPending = !!this.pending;
    const question =
      (!!c.askUser && interaction.readOnly(text)) ||
      (this.pending &&
        /^(为什么|现在是什么情况|你看到了什么|屏幕上有什么|进展如何|现在进度|还要多久|你刚才|what (did you|is on|do you see)|why |how (far|long) )/i.test(
          cmd,
        ));
    const followUp =
      !this.pending &&
      !!this.goal &&
      !!this.endedAt &&
      performance.now() - this.endedAt <= 90000 &&
      supplement(text);
    const goal =
      resume || question
        ? this.goal
        : (this.pending || followUp) && this.goal
          ? excerpt(this.goal + "\nUser update: " + text, 12000)
          : text;
    this.abortPreview();
    const controller = new AbortController();
    const record = {
      text,
      question,
      goal,
      wasPending,
      logLength: this.log.length,
      memoryLength: this.memory.turns.length,
      screen: this.screen,
      revision: this.env.displayRevision?.(),
      time: performance.now(),
      controller,
      network: 0,
      frame: null,
      metrics: {},
    };
    this.previewTurn = record;
    record.response = this.preview(record, metrics, controller.signal);
    record.response.catch(() => {});
    return record;
  }
  abortPreview() {
    const current = this.previewTurn;
    if (!current) return;
    this.previewTurn = null;
    current.controller.abort();
    if (!this.run) this.env.restoreVisibility?.();
  }
  takePreview(text, question, wasPending) {
    const current = this.previewTurn;
    if (!current) return null;
    this.previewTurn = null;
    const fresh =
      current.frame &&
      current.text === text &&
      current.question === question &&
      current.goal === this.goal &&
      current.wasPending === wasPending &&
      this.log.length === current.logLength &&
      this.memory.turns.length === current.memoryLength &&
      this.screen === current.screen &&
      this.env.displayRevision?.() === current.revision &&
      performance.now() - current.time < 15000;
    if (!fresh) {
      current.controller.abort();
      this.env.restoreVisibility?.();
      return null;
    }
    return current;
  }
  async preview(record, voice, signal) {
    const env = this.env;
    const cap = env.capture;
    const { text, question } = record;
    // Read the onset frame before ask() clears it.
    const onset = this.speechFrame;
    this.wire.warm?.();
    await env.prepare();
    signal.throwIfAborted();
    cap.select(this.screen);
    if (voice) cap.fence();
    const revision = env.displayRevision?.();
    const frame = await cap.frame(null, signal);
    signal.throwIfAborted();
    if (revision !== env.displayRevision?.()) throw Error("Display changed");
    record.frame = frame;
    record.metrics = frame.metrics || {};
    const description = { frame: this.sequence + 1, ...frame.meta };
    const image = this.imageFor(
      voice ? onset : null,
      voice,
      description,
      frame,
    );
    const checkpoint = this.checkpointFor(text, question, image);
    const times = {};
    // ask() resets the response chain on its first request too.
    this.wire.previous = null;
    const result = await this.wire.send(
      this.baseFor(question),
      [],
      checkpoint,
      signal,
      times,
      undefined,
      undefined,
    );
    record.network = times.network || 0;
    return result;
  }
  async ask(text) {
    const c = this.c,
      env = this.env,
      cap = env.capture;
    const previous = this.active;
    if (this.run) this.pause({ preserveSpeech: true });
    const run = (this.run = new AbortController());
    const signal = run.signal;
    const tr = c.translate;
    const audit = env.audit?.();
    const voice = env.voiceMetrics;
    const onset = voice ? this.speechFrame : null;
    this.clearSpeechFrame();
    env.voiceMetrics = undefined;
    const cmd = text
      .trim()
      .toLowerCase()
      .replace(/[.。!！?？,，]+$/u, "");
    const resume = /^(继续|继续执行|resume|continue)$/.test(cmd);
    let local;
    if (/^(停|暂停|停一下|等一下|先别动|pause|wait|hold on)$/.test(cmd))
      local = tr("Paused · Resume or add instructions");
    else if (
      /^(取消|取消任务|停止|停止任务|stop|cancel|cancel task)$/.test(cmd)
    ) {
      this.pending = false;
      this.goal = "";
      this.endedAt = 0;
      this.log = [];
      this.memory.clear();
      this.wire.previous = null;
      local = tr("Task cancelled");
    } else if (!this.pending && resume) local = tr("No task is paused.");
    else if (
      this.pending &&
      /^(进度怎么样|进度如何|现在到哪了|你在做什么|what are you doing|status)$/.test(
        cmd,
      )
    ) {
      local = tr("Paused · Actions completed {count}", {
        count: this.progress,
      });
    }
    if (local) {
      this.active = null;
      this.run = null;
      env.voiceMetrics = env.submitted = env.clientWait = undefined;
      return c.done(local);
    }
    const wasPending = !!this.pending;
    const activeQuestion =
      !!previous?.question &&
      !previous.executed &&
      !resume &&
      questionClarification(text);
    const question =
      activeQuestion ||
      (!!c.askUser && interaction.readOnly(text)) ||
      (this.pending &&
        /^(为什么|现在是什么情况|你看到了什么|屏幕上有什么|进展如何|现在进度|还要多久|你刚才|what (did you|is on|do you see)|why |how (far|long) )/i.test(
          cmd,
        ));
    const prompt = activeQuestion
      ? excerpt(previous.text + "\nUser clarification: " + text, 12000)
      : text;
    if (!this.pending) this.progress = 0;
    // A quick supplement right after a task finishes still refers to that
    // task. Keep the completed goal in context instead of replacing it.
    const followUp =
      !this.pending &&
      !!this.goal &&
      !!this.endedAt &&
      performance.now() - this.endedAt <= 90000 &&
      supplement(text);
    this.goal =
      resume || question
        ? this.goal
        : (this.pending || followUp) && this.goal
          ? excerpt(this.goal + "\nUser update: " + text, 12000)
          : text;
    if (!question) this.pending = true;
    const active = (this.active = {
      text: prompt,
      question,
      goal: this.goal,
      wasPending,
      executed: false,
    });
    const started = env.submitted ?? performance.now();

    const clientWait = env.clientWait;
    env.submitted = env.clientWait = undefined;
    const settings = this.settings;
    const budget = new AbortController();
    const deadline = budget.signal;
    let remaining = settings.minutes * 60000;
    let activeSince = performance.now();
    let timer = setTimeout(() => budget.abort(), remaining);
    const combined = AbortSignal.any([signal, deadline]);
    const base = this.baseFor(question);
    const correctionLimit = env.correctionLimit ?? 1;
    let output,
      region,
      guardedBatch,
      spent = 0,
      corrections = 0;
    let acted = false;
    // Streamed answers can begin speaking before the reply finishes.
    let speechStarted = false,
      speechTried = false;
    const speakPartial = (partial) => {
      if (!voice || typeof c.streamReply !== "function") return;
      if (typeof partial !== "string" || !partial.trim()) return;
      if (!speechTried) {
        speechTried = true;
        speechStarted = c.streamReply(partial) === true;
      } else if (speechStarted) c.streamReply(partial);
    };
    const cancelSpeech = () => {
      if (!speechStarted) return;
      speechStarted = false;
      c.cancelReply?.();
    };
    const finishSpeech = (answer) => {
      if (!speechStarted) return false;
      speechStarted = false;
      c.finishReply?.(answer);
      return true;
    };
    const finish = (answer) => {
      this.memory.add(question ? prompt : this.goal || prompt, answer);
      if (this.run === run && this.active === active) this.active = null;
      const kind = question
        ? "answer"
        : interaction.replyKind(answer, { acted });
      const streamed = interaction.spokenReply(answer, kind)
        ? finishSpeech(answer)
        : (cancelSpeech(), false);
      if (question) {
        this.pending = wasPending;
        this.wire.previous = null;
        return c.done(answer, { kind, ...(streamed && { streamed: true }) });
      }
      this.pending = false;
      this.endedAt = performance.now();
      this.log.push({
        completedTask: this.goal.slice(-500),
        answer: answer.slice(-500),
      });
      this.log = this.log.slice(-12);
      this.wire.previous = null;
      c.done(answer, { kind, ...(streamed && { streamed: true }) });
    };
    try {
      this.wire.warm?.();
      await env.prepare();
      combined.throwIfAborted();
      cap.select(this.screen);
      if (voice) cap.fence();
      const startup = performance.now() - started;
      for (let i = 0; ; i++) {
        if (spent >= settings.tokens)
          throw Error(tr("Task token budget reached."));
        combined.throwIfAborted();
        const begin = performance.now();
        if (!question) c.arm();
        c.status("Looking…", "Looking");
        const revision = env.displayRevision?.();
        if (revision !== this.captureRevision) {
          if (this.captureRevision !== undefined) {
            // Refresh bounds and the native stream, even for the same display ID.
            cap.stop();
            cap.select(this.screen);
            region = null;
          }
          this.captureRevision = revision;
        }
        // A request started while the speaker paused is reused when the
        // finalized transcript and screen are unchanged.
        let preview =
          i === 0 ? this.takePreview(prompt, question, wasPending) : null;
        let frame;
        if (preview?.frame) frame = preview.frame;
        else
          try {
            frame = await cap.frame(region, combined);
          } catch (error) {
            if (!combined.aborted && revision !== env.displayRevision?.())
              continue;
            throw error;
          }
        combined.throwIfAborted();
        if (revision !== env.displayRevision?.()) {
          preview?.controller.abort();
          continue;
        }
        // A streamed prefix and its suffix can use separate controls. Keep
        // both guarded until the full input batch has a fresh, valid frame.
        if (env.firstWindow) {
          if (!frame.images?.[0])
            throw Error("Could not capture the main display.");
          env.firstWindow.check();
          if (guardedBatch === env.firstWindow) env.firstWindow = null;
        }
        region = null;
        const times = {
          model: c.model,
          startup,
          clientWait,
          voice: i === 0 ? voice : undefined,
          effort: c.pilotRoute?.effort ?? settings.effort,
          tier: settings.tier,
          ...frame.metrics,
        };
        const description = { frame: ++this.sequence, ...frame.meta };
        const image = this.imageFor(
          i === 0 ? onset : null,
          voice,
          description,
          frame,
        );
        const checkpoint = this.checkpointFor(prompt, question, image);
        if (i % 12 === 0) this.wire.previous = null;
        c.status("Thinking…", "Thinking");
        const stream = new CommandStream(
          this,
          combined,
          times,
          description.frame,
          revision,
        );
        let r, call, answer;
        // Keep the display trace separate from checkpoints, memory and stats.
        // A superseded turn must never update the replacement task's UI.
        const trace = (state, error) => {
          if (!audit && (!env.trace || this.run !== run)) return;
          const receipt = stream.receipt;
          const entry = {
            frame: description.frame,
            model: c.model,
            elapsed: Math.round(performance.now() - begin),
            state,
            commands: call?.input ?? stream.prefix,
            discarded: call?.discarded,
            answer,
            completed: receipt.completed,
            requested: receipt.requested,
            partial: receipt.partialCharacters,
            line: error?.line,
            detail: error?.hint || error?.message,
          };
          audit?.({
            ...entry,
            tokens: r?.usage?.total_tokens ?? 0,
            estimated: r?.usage?.estimated,
          });
          if (this.run === run) env.trace?.(entry);
        };
        try {
          audit?.({
            state: "request",
            frame: description.frame,
            model: c.model,
            detail: question ? prompt : this.goal,
          });
          if (preview) {
            r = await preview.response;
            times.network = preview.network || 0;
          } else {
            r = await this.wire.send(
              base,
              output ? [output, image] : [],
              checkpoint,
              stream.signal,
              times,
              (message, values) => c.status(tr(message, values)),
              question ? undefined : stream,
              voice && typeof c.streamReply === "function"
                ? { text: speakPartial, tool: cancelSpeech }
                : undefined,
            );
          }
          combined.throwIfAborted();
          ({ call, answer } = decision(r));
          if (question && call) {
            trace("rejected");
            cancelSpeech();
            return finish(tr("Task still paused. No actions taken."));
          }
          await stream.finish(call);
          combined.throwIfAborted();
        } catch (error) {
          await stream.cancel();
          cancelSpeech();
          if (!combined.aborted && stream.error instanceof Reobserve) {
            this.progress += stream.receipt.completed;
            stream.receipt.error = stream.error.message;
            trace("replan", stream.error);
            this.wire.previous = null;
            output = undefined;
            cap.fence();
            continue;
          }
          if (
            !question &&
            !combined.aborted &&
            !stream.started &&
            error instanceof DesktopFormatError &&
            corrections < correctionLimit
          ) {
            trace("retry", error);
            corrections++;
            this.log.push({
              error:
                'No actions executed in this batch. Invalid desktop arguments. Reissue one desktop call with exactly one JSON field "commands" containing a non-empty string of command lines. No Markdown.',
            });
            this.log = this.log.slice(-12);
            this.wire.previous = null;
            output = undefined;
            cap.fence();
            continue;
          }
          trace(
            combined.aborted || stream.started ? "interrupted" : "failed",
            stream.error || error,
          );
          if (question && !combined.aborted)
            return finish(tr("Could not answer. Task still paused."));
          if (stream.started && combined.aborted && this.run === run)
            this.progress += stream.receipt.completed;
          if (stream.started && !combined.aborted) {
            this.pause();
            this.progress += stream.receipt.completed;
            return c.done(
              tr("Paused · Actions completed {count}", {
                count: stream.receipt.completed,
              }) +
                " · " +
                tr((stream.error || error).message),
            );
          }
          throw error;
        }
        times.tier = r.service_tier || settings.tier;
        times.tokens = r.usage?.total_tokens || 0;
        times.input = r.usage?.input_tokens || 0;
        times.output = r.usage?.output_tokens || 0;
        times.cached = r.usage?.input_tokens_details?.cached_tokens || 0;
        if (
          c.model === "gpt-6.1-sol" &&
          times.tier === "default" &&
          r.usage?.input_tokens != null &&
          r.usage?.output_tokens != null &&
          times.input <= 272000
        ) {
          times.cost =
            ((times.input - times.cached) * 2 +
              times.cached * 0.1 +
              times.output * 10) /
            1000000;
        }
        spent += times.tokens;
        const record = () => {
          times.total = performance.now() - begin;
          times.task = performance.now() - started;
          if (times.voice) {
            times.voice.toDecisionMs = performance.now() - voice.start;
            times.voice.afterSpeechMs =
              performance.now() - voice.end + voice.endpointMs;
            times.voice.onsetFrameMs =
              onset?.meta.frameTime == null
                ? undefined
                : onset.meta.frameTime - voice.start;
          }
          stats.push(times);
          if (stats.length > 200) stats.shift();
        };
        const waitForAnswer = async (value) => {
          if (!c.askUser) throw Error("Questions are unavailable.");
          clearTimeout(timer);
          remaining -= performance.now() - activeSince;
          env.disarm?.();
          const reply = await c.askUser(value, combined);
          combined.throwIfAborted();
          acted = false;
          await env.prepare();
          combined.throwIfAborted();
          activeSince = performance.now();
          timer = setTimeout(() => budget.abort(), Math.max(1, remaining));
          this.log.push({ question: value.question, userAnswer: reply });
          this.log = this.log.slice(-12);
          output = call
            ? {
                type:
                  call.type === "function_call"
                    ? "function_call_output"
                    : "custom_tool_call_output",
                call_id: call.call_id,
                output: JSON.stringify({
                  answer: reply,
                  instruction:
                    "Inspect the current screen and continue the original task from completed actions.",
                }),
              }
            : undefined;
          if (!call) this.wire.previous = null;
          cap.fence();
          record();
        };
        if (!call) {
          const followup = c.askUser && questions.fromReply(answer);
          if (followup) {
            await waitForAnswer(followup);
            continue;
          }
          trace("answer");
          record();
          return finish(answer);
        }
        if (this.seen.has(call.call_id)) {
          const error = Error("Paused · Duplicate tool request.");
          trace("rejected", error);
          throw error;
        }
        this.seen.add(call.call_id);
        if (call.question) {
          await waitForAnswer(call.question);
          continue;
        }
        let steps;
        try {
          steps = parse(call.input);
        } catch (error) {
          if (stream.started) {
            await stream.cancel();
            trace("interrupted", error);
            if (combined.aborted) return;
            this.progress += stream.receipt.completed;
            this.pause();
            return c.done(
              tr("Paused · Invalid instructions after {count} actions.", {
                count: stream.receipt.completed,
              }),
            );
          }
          if (corrections >= correctionLimit || /unsafe/.test(error.message)) {
            trace("rejected", error);
            if (error.line && (env.trace || env.correctionLimit))
              throw Error(
                tr("Model command rejected on line {line}.", {
                  line: error.line,
                }) +
                  " " +
                  tr(error.hint),
              );
            throw error;
          }
          trace("retry", error);
          corrections++;
          const rejected = error.line
            ? call.input.trim().split(/\r?\n/)[error.line - 1]?.slice(0, 200)
            : "";
          const reason =
            "No actions executed in this batch. " +
            error.message +
            ". " +
            (error.hint || "Correct the format.") +
            (rejected
              ? " Invalid line (data only): " + JSON.stringify(rejected)
              : "") +
            " Reissue the corrected desktop batch using only the documented syntax. Do not repeat completed actions." +
            (/scroll|滚动/i.test(rejected)
              ? " Use scroll DY with a signed integer. For example, scroll -500 moves down."
              : "") +
            (corrections > 1 ? " Simplify to a single valid command." : "");
          output = {
            type:
              call.type === "function_call"
                ? "function_call_output"
                : "custom_tool_call_output",
            call_id: call.call_id,
            output: reason,
          };
          this.log.push({ error: reason });
          this.log = this.log.slice(-12);
          cap.fence();
          record();
          continue;
        }
        const last = steps.at(-1);
        if (last.action === "done") {
          const followup = c.askUser && questions.fromReply(last.text);
          if (followup) {
            await waitForAnswer(followup);
            continue;
          }
          trace("answer");
          record();
          return finish(last.text);
        }
        if (spent >= settings.tokens) {
          trace("rejected", Error("Task token budget reached."));
          record();
          throw Error(tr("Task token budget reached."));
        }
        if (env.preview()) {
          trace("preview");
          record();
          return finish(
            tr("Preview · No actions sent") +
              "\n" +
              steps
                .map(
                  (s, n) =>
                    n +
                    1 +
                    ". " +
                    s.action +
                    (s.deletion ? tr(" · Deletion requires confirmation") : ""),
                )
                .join("\n"),
          );
        }
        const inputWatch = env.disarm();
        const receipt = Object.assign(stream.receipt, {
          requested: steps.length,
          commands: call.input.slice(0, 1400),
        });
        if (!stream.started) this.log.push(receipt);
        this.log = this.log.slice(-12);
        c.status(
          tr("Executing actions · {count}", { count: steps.length }),
          "Executing",
        );
        const actionStart = performance.now();
        trace("running");
        active.executed = true;
        // Stop can close the client before the executor's promise settles.
        const interrupted = () => trace("interrupted");
        if (env.trace || audit)
          signal.addEventListener("abort", interrupted, { once: true });
        try {
          await (env.execute || execute)(
            steps.slice(receipt.completed),
            this.controls(cap.display, inputWatch, revision),
            combined,
            receipt,
          );
          combined.throwIfAborted();
          if (last.action === "display") {
            cap.select(last.index);
            this.screen = last.index;
          }
          if (last.action === "inspect") region = last;
          cap.fence();
          if (env.firstWindow && steps.some(sendsInput))
            guardedBatch = env.firstWindow;
          corrections = 0;
          acted = true;
          trace("executed");
        } catch (error) {
          if (error instanceof Reobserve && !combined.aborted) {
            // Preserve partial receipts. Never run the remainder on the new screen.
            receipt.error = error.message;
            trace("replan", error);
            cap.fence();
            this.wire.previous = null;
            output = undefined;
            continue;
          }
          // Only a verified pre-click miss can be replanned. Never replay
          // a partial batch, reviewed deletion or streamed input.
          const missedClick =
            error instanceof PointerAlignmentError &&
            ["click", "right", "double"].includes(
              steps[receipt.completed]?.action,
            );
          if (missedClick) {
            receipt.error =
              "Pointer alignment failed before the click. No click or subsequent steps were sent. Inspect the new screen and replan from completed actions.";
          }
          if (
            !missedClick ||
            combined.aborted ||
            receipt.completed ||
            stream.started ||
            steps.some((s) => s.deletion) ||
            corrections >= correctionLimit
          ) {
            if (!signal.aborted) trace("interrupted", error);
            throw error;
          }
          corrections++;
          cap.fence();
          trace("replan", error);
        } finally {
          if (env.trace || audit)
            signal.removeEventListener("abort", interrupted);
          if (this.run === run) this.progress += receipt.completed;
          times.actions = receipt.completed;
          times.execution =
            performance.now() - actionStart + (times.streamingMs || 0);
          receipt.remaining = steps.length - receipt.completed;
          if (combined.aborted || receipt.remaining) receipt.interrupted = true;
          record();
        }
        const { commands, ...result } = receipt;
        output = {
          type:
            call.type === "function_call"
              ? "function_call_output"
              : "custom_tool_call_output",
          call_id: call.call_id,
          output: JSON.stringify(result),
        };
      }
    } catch (e) {
      cancelSpeech();
      if (!signal.aborted) {
        const message = deadline.aborted
          ? tr("Task time limit reached.")
          : e.message;
        if (!deadline.aborted && e instanceof PointerAlignmentError) {
          this.pause();
          c.done(tr("Paused · Could not verify the pointer position."));
        } else if (
          (!deadline.aborted && e instanceof Takeover) ||
          /took control|Deletion cancelled/.test(message)
        ) {
          this.pause();
          if (message === "Deletion cancelled") {
            this.pending = false;
            this.goal = "";
            this.log = [];
          }
          c.done(c.translate(message));
        } else c.fail(message);
      }
    } finally {
      cancelSpeech();
      clearTimeout(timer);
      if (this.run === run) {
        this.run = null;
        if (!this.listening) cap.stop();
      }
    }
  }
}
module.exports = { Pilot, summary, options, decision, clearStats };
