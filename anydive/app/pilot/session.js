const { createHash } = require("node:crypto");
const questions = require("../questions");
const interaction = require("../interaction");
const { DesktopFormatError } = require("../chat-stream");
const { Memory, excerpt } = require("./memory");
const { WorkingMemory } = require("./working-memory");
const { Transport } = require("./transport");
const { planBatch, pilotInstructions } = require("./dsl");
const { embeddedCall, looksLikeMarkup } = require("./embedded");
const { recordInputs, recordChoice, taskContext } = require("./task-memory");
const { CommandStream } = require("./stream");
const { execute, sendsInput } = require("./execute");
const { readable } = require("./output");
const {
  Reobserve,
  Takeover,
  WindowsInputError,
  WindowsPointerStalled,
  PointerAlignmentError,
} = require("../input-guard");
const planModes = ["both", "speculate", "prefill", "off"];
function normalizePlanMode(value) {
  return planModes.includes(value) ? value : "both";
}
const imageDigest = (image) =>
  createHash("sha256")
    .update(String(image || ""))
    .digest("hex")
    .slice(0, 24);
const simplifySpeech = (text) =>
  String(text || "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.。!！?？,，、;；:：]+$/u, "")
    .trim();
const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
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
const controlTargets = [
  "",
  "zh-Hans",
  "zh-Hant",
  "en",
  "ja",
  "ko",
  "fr",
  "de",
  "es",
  "ru",
  "it",
  "pt",
];
function controlIntent(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new DesktopFormatError("Invalid assistant control.");
  const { action, enabled, target = "", speak = false } = value;
  if (typeof speak !== "boolean")
    throw new DesktopFormatError("Invalid assistant control.");
  if (action === "reply_voice") {
    if (typeof enabled !== "boolean" || target !== "")
      throw new DesktopFormatError("Invalid assistant control.");
    return { action, enabled };
  }
  if (action === "live_translation") {
    if (typeof enabled !== "boolean" || !controlTargets.includes(target))
      throw new DesktopFormatError("Invalid assistant control.");
    return { action, enabled, target, speak };
  }
  throw new DesktopFormatError("Invalid assistant control.");
}
function decision(r) {
  if (r?.status !== "completed" || r.error || !Array.isArray(r.output))
    throw Error("Incomplete OpenAI response.");
  const calls = [],
    answers = [];
  let controlResult;
  for (const o of r.output) {
    if (o.status && o.status !== "completed")
      throw Error("Incomplete OpenAI output.");
    if (o.type === "reasoning") continue;
    if (
      o.type === "function_call" &&
      ["desktop", "ask_user", "assistant"].includes(o.name) &&
      o.call_id &&
      typeof o.arguments === "string"
    ) {
      let args;
      try {
        args = JSON.parse(o.arguments);
      } catch {
        throw new DesktopFormatError("Invalid tool response.");
      }
      if (o.name === "assistant") {
        if (controlResult)
          throw new DesktopFormatError("Invalid assistant control.");
        controlResult = controlIntent(args);
        continue;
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
      for (const [n, p] of o.content.entries()) {
        const text = p.text || p.refusal || "";
        const embedded = embeddedCall(text);
        if (
          embedded?.name === "desktop" &&
          typeof embedded.args.commands === "string" &&
          embedded.args.commands.trim()
        ) {
          calls.push({
            type: "function_call",
            name: "desktop",
            call_id:
              "embedded-" +
              createHash("sha1")
                .update(text + "\0" + (o.id || "") + "\0" + n)
                .digest("hex")
                .slice(0, 16),
            input: embedded.args.commands,
          });
        } else if (embedded?.name === "assistant") {
          if (controlResult)
            throw new DesktopFormatError("Invalid assistant control.");
          controlResult = controlIntent(embedded.args);
        } else if (embedded?.name === "ask_user")
          calls.push({
            type: "function_call",
            name: "ask_user",
            call_id:
              "embedded-" +
              createHash("sha1")
                .update(text + "\0" + (o.id || "") + "\0" + n)
                .digest("hex")
                .slice(0, 16),
            question: questions.validate(embedded.args),
          });
        else if (embedded) {
          if (embedded.rest) answers.push(embedded.rest);
        } else answers.push(text);
      }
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
  if (controlResult) {
    if (calls.length || answers.join("").trim())
      throw Error("Expected one assistant control or action.");
    return { call: null, answer: "", control: controlResult };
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
  if (supplementPrefix.test(value)) return true;
  // A separate instruction replaces the goal instead of rewriting it.
  if (interaction.actionRequest(value)) return false;
  return value.length <= 24 || supplementaryReference.test(value);
}
// While a task is paused or running, only an explicit correction or a very
// short addition is merged into it. Other commands start a fresh goal.
function correction(text) {
  const value = String(text)
    .trim()
    .replace(/[.。!！?？]+$/u, "")
    .trim();
  if (!value) return false;
  if (supplementPrefix.test(value)) return true;
  if (interaction.actionRequest(value)) return false;
  if (supplementaryReference.test(value)) return value.length <= 24;
  return value.length <= 6;
}
// Keep the original goal and only the newest updates so a long session cannot
// grow into one request that mixes unrelated instructions.
const maxGoalUpdates = 3;
function mergeGoal(goal, text) {
  const [original, ...prior] = String(goal).split("\nUser update: ");
  const updates = [...prior, text].slice(-maxGoalUpdates);
  return excerpt(
    [original, ...updates.map((value) => "User update: " + value)].join("\n"),
    12000,
  );
}
// A quick addition or correction keeps the previous goal; a separate
// instruction replaces it instead of piling up "User update" lines.
function nextGoal({ goal, pending, endedAt, windows, resume, question, text }) {
  const followUp =
    !windows &&
    !pending &&
    !!goal &&
    !!endedAt &&
    performance.now() - endedAt <= 90000 &&
    supplement(text);
  const merging =
    !!goal && ((pending && (windows || correction(text))) || followUp);
  return {
    merging,
    redirected: pending && !resume && (windows || !merging),
    goal: resume || question ? goal : merging ? mergeGoal(goal, text) : text,
  };
}
function questionClarification(text) {
  const value = String(text)
    .trim()
    .replace(/[.。!！?？]+$/u, "")
    .trim();
  if (!value) return false;
  if (actionLike.test(value) || interaction.actionRequest(value)) return false;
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
    const voice = list.filter((row) => row.voice);
    return {
      key,
      count: list.length,
      p50: pct(0.5),
      p95: pct(0.95),
      actions: sum("actions"),
      tokens: sum("tokens"),
      partial: voice.filter((row) => row.speculate === "partial").length,
      warm: voice.filter((row) => row.prefill === "warm").length,
      voice: voice.length,
      cached: sum("cached"),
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
    this.workingMemory = new WorkingMemory();
    this.goal = "";
    this.pending = false;
    this.endedAt = 0;
    this.voiced = false;
    this.calm = 0;
    this.holdUntil = 0;
    this.previewTurn = null;
    this.active = null;
    this.prefillController = null;
    this.prefillRequest = null;
    this.prefillDigest = "";
    this.prefillAt = 0;
    this.lastPrefill = null;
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
    this.startIdlePrefill();
  }
  clearSpeechFrame() {
    this.onset?.abort();
    this.onset = null;
    this.speechFrame = null;
  }
  speaking() {
    this.prefillRequest?.abort();
    this.prefillRequest = null;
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
  // A settings round trip closes the transport and capture. Only retain
  // conversational state. Never transfer a frame or a proposed input batch.
  suspendedTask(includeConversation = false) {
    if (!this.pending && !(includeConversation && this.memory.context()))
      return;
    return {
      goal: this.goal,
      pending: !!this.pending,
      progress: this.progress,
      taskMemory: structuredClone(this.taskMemory),
      seen: new Set(this.seen),
      sequence: this.sequence,
      clarification: this.clarification,
      log: structuredClone(this.log),
      conversation: this.memory.context(),
      screen: this.screen,
      workingMemory: this.workingMemory.snapshot(),
    };
  }
  restoreTask(task) {
    const { conversation, workingMemory, ...state } = task;
    Object.assign(this, state);
    this.memory.turns = conversation?.previousTurns ?? [];
    this.memory.summary = conversation?.olderExcerpts ?? [];
    this.workingMemory.restore(workingMemory);
    this.wire.previous = null;
  }
  close() {
    this.listening = false;
    this.stopIdlePrefill();
    this.prefillDigest = "";
    this.prefillAt = 0;
    this.lastPrefill = null;
    this.memory.clear();
    this.workingMemory.clear();
    this.abortPreview();
    this.taskMemory = undefined;
    this.pause();
    this.log = [];
    this.goal = "";
    this.clarification = null;
    this.pending = false;
    this.endedAt = 0;
    this.active = null;
    this.seen.clear();
  }
  baseFor(question, assisted = false) {
    const c = this.c;
    const settings = this.settings;
    return {
      model: c.model,
      ...(question ? { tool_choice: "none" } : {}),
      ...(c.askUser && !question && { allowQuestions: true }),
      ...(this.env.assistantControl && !question && { allowAssistant: true }),
      store: false,
      max_output_tokens: 2048,
      parallel_tool_calls: false,
      instructions: question
        ? interaction.answerOnly + "\n" + c.preferences
        : pilotInstructions(assisted) +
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
  checkpointFor(text, question, snapshot, goal = this.goal) {
    const windows = (this.env.platform ?? process.platform) === "win32";
    return () => {
      const recent = this.log.slice(-12);
      const working = this.workingMemory.context(
        recent.map((row) => row?.frame).filter(Number.isInteger),
      );
      const context = JSON.stringify({
        conversation: this.memory.context(),
        history: recent,
        ...taskContext(this.taskMemory, this.log, this.clarification?.answer),
        ...(working && { workingMemory: working }),
        ...(windows && this.progress > 0 && { completedSteps: this.progress }),
        clarification: this.clarification?.answer,
        request: question ? text : goal,
        pausedGoal: question ? this.goal : undefined,
        instruction: question
          ? "Only answer. Keep the task paused. Return only the final answer."
          : "Prior turns are context only. Apply the latest user correction to the current goal. Resume from actual progress. Never replay completed actions. Return only the next desktop call.",
      });
      return [
        snapshot.screen,
        {
          role: "user",
          content: [
            ...snapshot.observation,
            { type: "input_text", text: context },
          ],
        },
      ];
    };
  }
  screenFor(frame) {
    return {
      role: "user",
      content: [
        {
          type: "input_text",
          text: JSON.stringify({
            screen:
              "Latest screen for the request that follows. Act only on these images. Coordinates are normalized_1000 relative to the full screen image.",
          }),
        },
        ...(frame.images || []).map((image_url) => ({
          type: "input_image",
          image_url,
        })),
      ],
    };
  }
  observationFor(onset, voice, description) {
    return [
      { type: "input_text", text: JSON.stringify(description) },
      ...(onset && onset.images?.[0]
        ? [
            {
              type: "input_text",
              text: JSON.stringify({
                referenceOnly:
                  "Past screen near speech onset. Resolve references here, act only on the latest screen.",
                speechStart: voice?.start,
                speechEnd: voice?.end,
                ...onset.meta,
              }),
            },
            { type: "input_image", image_url: onset.images[0] },
          ]
        : []),
    ];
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
    const goal = nextGoal({
      goal: this.goal,
      pending: wasPending,
      endedAt: this.endedAt,
      windows: (this.env.platform ?? process.platform) === "win32",
      resume,
      question,
      text,
    }).goal;
    this.abortPreview();
    const controller = new AbortController();
    const record = {
      text,
      question,
      goal,
      wasPending,
      speculative: metrics?.partial ? "partial" : "final",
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
      simplifySpeech(current.text) === simplifySpeech(text) &&
      current.question === question &&
      simplifySpeech(current.goal) === simplifySpeech(this.goal) &&
      current.wasPending === wasPending &&
      this.log.length === current.logLength &&
      this.memory.turns.length === current.memoryLength &&
      this.screen === current.screen &&
      this.env.displayRevision?.() === current.revision &&
      performance.now() - current.time <
        (current.speculative === "partial" ? 4000 : 15000);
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
    const { text, question, goal } = record;
    const windows = (env.platform ?? process.platform) === "win32";
    const assisted =
      windows &&
      !!env.controlHints &&
      require("../windows/grounding").assistedModel(this.c.model);
    const foreground = assisted ? env.foreground?.() : undefined;
    const windowState = foreground && env.windowState?.(foreground);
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
    if (assisted) {
      const hints = await env.controlHints(cap.display, signal, foreground);
      signal.throwIfAborted();
      if (
        hints.length &&
        (!foreground || env.windowState?.(foreground) === windowState)
      )
        description.controlCenters = hints;
    }
    const digest = imageDigest(frame.images?.[0]);
    record.prefill =
      typeof this.env.prefill === "function"
        ? !this.env.prefill()
          ? "off"
          : this.lastPrefill?.ok && this.lastPrefill.digest === digest
            ? "warm"
            : "miss"
        : undefined;
    const snapshot = {
      screen: this.screenFor(frame),
      observation: this.observationFor(
        voice ? onset : null,
        voice,
        description,
      ),
    };
    const checkpoint = this.checkpointFor(text, question, snapshot, goal);
    const times = {};
    // ask() resets the response chain on its first request too.
    this.wire.previous = null;
    const result = await this.wire.send(
      this.baseFor(question, assisted),
      [],
      checkpoint,
      signal,
      times,
      undefined,
      undefined,
    );
    record.network = times.network || 0;
    record.firstToken = times.firstToken ?? times.first;
    record.prefill = record.prefill || undefined;
    return result;
  }
  prefillAllowed() {
    return (
      this.listening &&
      !this.run &&
      !this.active &&
      !this.previewTurn &&
      !this.speechFrame &&
      typeof this.wire.prefill === "function" &&
      this.env.prefill?.() === true &&
      (!this.env.canPrefill || this.env.canPrefill())
    );
  }
  startIdlePrefill() {
    if (
      !this.listening ||
      this.prefillController ||
      typeof this.wire.prefill !== "function"
    )
      return;
    const controller = new AbortController();
    this.prefillController = controller;
    void this.idlePrefillLoop(controller.signal);
  }
  stopIdlePrefill() {
    const controller = this.prefillController;
    this.prefillController = null;
    controller?.abort();
    this.prefillRequest?.abort();
    this.prefillRequest = null;
  }
  // Warm one screen's stable prefix. The call is best-effort: a provider that
  // rejects a one-token request must not affect listening or a later task.
  async prefillNow(signal, providedFrame) {
    if (!this.prefillAllowed() || signal?.aborted) return null;
    const frame = providedFrame || (await this.env.capture.frame(null, signal));
    if (!frame?.images?.[0] || signal?.aborted) return null;
    const digest = imageDigest(frame.images[0]);
    const screen = this.screenFor(frame);
    const windows = (this.env.platform ?? process.platform) === "win32";
    const assisted =
      windows &&
      !!this.env.controlHints &&
      require("../windows/grounding").assistedModel(this.c.model);
    const times = {};
    try {
      const result = await this.wire.prefill(
        this.baseFor(false, assisted),
        () => [screen],
        signal,
        times,
      );
      this.prefillDigest = digest;
      this.prefillAt = performance.now();
      this.lastPrefill = {
        digest,
        at: this.prefillAt,
        ok: true,
        usage: result?.usage,
        timing: times,
      };
      return this.lastPrefill;
    } catch (error) {
      if (!signal?.aborted) {
        this.prefillAt = performance.now();
        this.lastPrefill = {
          digest,
          at: this.prefillAt,
          ok: false,
          detail: error?.message,
        };
      }
      return null;
    }
  }
  async idlePrefillLoop(signal) {
    const interval = Number(this.env.prefillIntervalMs?.());
    const gap = Number(this.env.prefillGapMs?.());
    const waitMs = Number.isFinite(interval) && interval > 0 ? interval : 2000;
    const minGap = Number.isFinite(gap) && gap >= 0 ? gap : 5000;
    let candidate = "";
    while (this.listening && !signal.aborted) {
      await sleep(waitMs, signal);
      if (signal.aborted || !this.listening) break;
      if (!this.prefillAllowed()) {
        candidate = "";
        continue;
      }
      const frame = await this.env.capture
        .frame(null, signal)
        .catch(() => null);
      const image = frame?.images?.[0];
      if (!image || signal.aborted) continue;
      const digest = imageDigest(image);
      if (digest === this.prefillDigest) {
        candidate = digest;
        continue;
      }
      // Require two consecutive stable captures so a playing video or
      // animation does not create a continuous stream of warm requests.
      if (digest !== candidate) {
        candidate = digest;
        continue;
      }
      if (performance.now() - this.prefillAt < minGap) continue;
      if (!this.prefillAllowed()) continue;
      const request = new AbortController();
      this.prefillRequest = request;
      const combined = AbortSignal.any([signal, request.signal]);
      try {
        await this.prefillNow(combined, frame);
      } finally {
        if (this.prefillRequest === request) this.prefillRequest = null;
      }
    }
  }
  async ask(text) {
    const c = this.c,
      env = this.env,
      cap = env.capture;
    const previous = this.active;
    if (this.run) this.pause({ preserveSpeech: true });
    this.prefillRequest?.abort();
    this.prefillRequest = null;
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
    const windows = (env.platform ?? process.platform) === "win32";
    const assisted =
      windows &&
      !!env.controlHints &&
      require("../windows/grounding").assistedModel(c.model);
    const confirm = windows && /^(?:确认|确认执行|确定|confirm)$/u.test(cmd);
    const resume =
      interaction.resume(cmd) &&
      (!windows || !!this.pending || !this.memory.context());
    let local;
    if (/^(停|暂停|停一下|等一下|先别动|pause|wait|hold on)$/.test(cmd))
      local = tr("Paused · Resume or add instructions");
    else if (
      /^(取消|取消任务|停止|停止任务|stop|cancel|cancel task)$/.test(cmd)
    ) {
      this.pending = false;
      this.goal = "";
      this.endedAt = 0;
      this.clarification = null;
      this.log = [];
      this.taskMemory = undefined;
      this.memory.clear();
      this.workingMemory.clear();
      this.wire.previous = null;
      local = tr("Task cancelled");
    } else if (confirm)
      local = tr(
        this.pending
          ? "Paused · Resume or add instructions"
          : "No task is paused.",
      );
    else if (!this.pending && resume) local = tr("No task is paused.");
    else if (
      !windows &&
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
    // Windows uses one visual session. Wording never changes desktop access.
    const activeQuestion =
      !windows &&
      !!previous?.question &&
      !previous.executed &&
      !resume &&
      questionClarification(text);
    const question =
      activeQuestion ||
      (!windows &&
        ((!!c.askUser && interaction.readOnly(text)) ||
          (wasPending &&
            /^(为什么|现在是什么情况|你看到了什么|屏幕上有什么|进展如何|现在进度|还要多久|你刚才|what (did you|is on|do you see)|why |how (far|long) )/i.test(
              cmd,
            ))));
    const prompt = activeQuestion
      ? excerpt(previous.text + "\nUser clarification: " + text, 12000)
      : text;
    const priorGoal = this.goal;
    const priorClarification = this.clarification;
    const priorProgress = this.progress;
    const priorLog = this.log;
    const priorWorking = this.workingMemory.snapshot();
    const priorTaskMemory = this.taskMemory
      ? structuredClone(this.taskMemory)
      : undefined;
    const planned = nextGoal({
      goal: this.goal,
      pending: wasPending,
      endedAt: this.endedAt,
      windows,
      resume,
      question,
      text,
    });
    const merging = planned.merging;
    const redirected = planned.redirected;
    if (!this.pending) {
      this.clarification = null;
      this.progress = 0;
      if (windows) this.log = [];
      this.taskMemory = windows
        ? { edits: [], interactions: [], choices: [] }
        : undefined;
    } else if (redirected && !question && !windows) {
      // A new instruction while the previous one is paused or running starts
      // a fresh goal with fresh progress.
      this.clarification = null;
      this.progress = 0;
      this.log = [];
      this.taskMemory = windows
        ? { edits: [], interactions: [], choices: [] }
        : undefined;
    }
    this.goal = planned.goal;
    if (!resume && !question) {
      if (merging && priorGoal) {
        if (!this.workingMemory.original) this.workingMemory.start(priorGoal);
        this.workingMemory.updateGoal(text);
      } else this.workingMemory.start(text);
    }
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
    const base = this.baseFor(question, assisted);
    const correctionLimit = env.correctionLimit ?? 1;
    let checkClicks = env.clickLoop?.();
    const guard = env.batchGuard?.();
    let output,
      region,
      guardedBatch,
      spent = 0,
      corrections = 0,
      answerRetries = 0;
    let retriedConnection = false;
    let acted = false,
      pointerReplanned = false;
    // One fresh decision per request, shared by streamed moves and final batches.
    const replanPointer = (error, receipt) => {
      if (
        !windows ||
        !(error instanceof WindowsPointerStalled) ||
        receipt.completed ||
        pointerReplanned
      )
        return false;
      pointerReplanned = true;
      return true;
    };
    // Streamed answers can begin speaking before the reply finishes.
    let speechStarted = false,
      speechTried = false;
    const speakPartial = (partial) => {
      if (!voice || typeof c.streamReply !== "function") return;
      if (typeof partial !== "string" || !partial.trim()) return;
      // Never narrate tool markup a model wrote instead of a tool call.
      if (looksLikeMarkup(partial)) return;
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
    const finish = (answer, aside = false) => {
      const request = question
        ? prompt
        : resume || (redirected && !aside)
          ? this.goal
          : this.goal || text || prompt;
      this.memory.add(request, answer);
      if (this.run === run && this.active === active) this.active = null;
      const kind = question
        ? "answer"
        : interaction.replyKind(answer, { acted });
      const streamed = interaction.spokenReply(answer, kind)
        ? finishSpeech(answer)
        : (cancelSpeech(), false);
      if (question || aside) {
        this.goal = priorGoal;
        this.pending = wasPending;
        if (aside && !question) {
          this.workingMemory.restore(priorWorking);
          this.clarification = priorClarification;
          this.progress = priorProgress;
          this.log = priorLog;
          this.taskMemory = priorTaskMemory;
        }
        this.wire.previous = null;
        return c.done(answer, {
          kind,
          question,
          ...(streamed && { streamed: true }),
        });
      }
      this.pending = false;
      this.clarification = null;
      this.endedAt = performance.now();
      this.log.push({
        completedTask: this.goal.slice(-500),
        answer: answer.slice(-500),
      });
      this.log = this.log.slice(-12);
      this.wire.previous = null;
      c.done(answer, { kind, question, ...(streamed && { streamed: true }) });
    };
    try {
      this.wire.warm?.();
      await env.prepare();
      combined.throwIfAborted();
      cap.select(this.screen);
      if (voice || redirected) cap.fence();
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
            checkClicks = env.clickLoop?.();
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
        const foreground = assisted ? env.foreground?.() : undefined;
        const windowState = foreground && env.windowState?.(foreground);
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
        if (frame.images?.[0]) this.workingMemory.observe(frame.images[0]);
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
        const digest = imageDigest(frame.images?.[0]);
        const prefillState =
          typeof env.prefill === "function"
            ? !env.prefill()
              ? "off"
              : this.lastPrefill?.ok && this.lastPrefill.digest === digest
                ? "warm"
                : "miss"
            : undefined;
        const times = {
          model: c.model,
          startup,
          clientWait,
          voice: i === 0 ? voice : undefined,
          effort: c.pilotRoute?.effort ?? settings.effort,
          tier: settings.tier,
          ...(prefillState && { prefill: prefillState }),
          ...frame.metrics,
        };
        const description = { frame: ++this.sequence, ...frame.meta };
        if (typeof env.screen === "function")
          env.screen(description.frame, frame.images?.[0], {
            ...description,
            images: frame.images?.length,
          });
        if (assisted) {
          const hints = await env.controlHints(
            cap.display,
            combined,
            foreground,
          );
          combined.throwIfAborted();
          if (revision !== env.displayRevision?.()) continue;
          if (
            hints.length &&
            (!foreground || env.windowState?.(foreground) === windowState)
          )
            description.controlCenters = hints;
        }
        const snapshot = {
          screen: this.screenFor(frame),
          observation: this.observationFor(
            i === 0 ? onset : null,
            voice,
            description,
          ),
        };
        const checkpoint = this.checkpointFor(prompt, question, snapshot);
        if (i % 12 === 0) this.wire.previous = null;
        c.status("Thinking…", "Thinking");
        const stream = new CommandStream(
          this,
          combined,
          times,
          description.frame,
          revision,
        );
        let r, call, answer, grounding, control;
        // Keep the display trace separate from checkpoints, memory and stats.
        // A superseded turn must never update the replacement task's UI.
        const trace = (state, error) => {
          if (!audit && (!env.trace || this.run !== run)) return;
          const receipt = stream.receipt;
          const total = times.total ?? performance.now() - begin;
          const entry = {
            frame: description.frame,
            intent: redirected ? "redirect" : "task",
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
            changed: this.workingMemory.lastChanged,
            win32Error:
              error instanceof WindowsInputError ? error.win32Error : undefined,
            detail: error?.hint || error?.message,
            ...(grounding && { grounding }),
            ...(times.speculate && { speculate: times.speculate }),
            ...(times.prefill && { prefill: times.prefill }),
            timing: {
              capture: times.capture,
              encode: times.encode,
              headers: times.headers,
              firstToken: times.firstToken ?? times.first,
              firstAction: times.firstAction,
              network: times.network,
              cached: times.cached,
              grounding: times.grounding,
              execution: times.execution,
              total,
              tokens: r?.usage?.total_tokens ?? times.tokens,
            },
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
            ...(env.beta && {
              diagnostics: {
                context: JSON.parse(checkpoint()[1].content.at(-1).text),
                view: description,
                bounds: cap.display?.bounds,
                scale: cap.display?.scaleFactor,
                resume,
                redirected,
              },
            }),
          });
          if (preview) {
            r = await preview.response;
            times.network = preview.network || 0;
            times.firstToken = preview.firstToken;
            times.speculate = preview.speculative;
            times.prefill = preview.prefill;
          } else {
            const hooks = {};
            if (voice && typeof c.streamReply === "function") {
              hooks.text = speakPartial;
              hooks.tool = cancelSpeech;
            }
            if (typeof env.debugOutput === "function") {
              hooks.stream = (update) => {
                if (this.run !== run) return;
                const output = readable(update);
                if (!output.trim()) return;
                env.debugOutput({
                  frame: description.frame,
                  intent: redirected ? "redirect" : "task",
                  model: c.model,
                  elapsed: Math.round(performance.now() - begin),
                  state: "streaming",
                  phase: update.kind,
                  output,
                });
              };
            }
            r = await this.wire.send(
              base,
              output
                ? [
                    output,
                    snapshot.screen,
                    { role: "user", content: snapshot.observation },
                  ]
                : [],
              checkpoint,
              stream.signal,
              times,
              (message, values) => c.status(tr(message, values)),
              question ? undefined : stream,
              ...(Object.keys(hooks).length ? [hooks] : []),
            );
          }
          combined.throwIfAborted();
          ({ call, answer, control } = decision(r));
          if (question && (call || control)) {
            trace("rejected");
            cancelSpeech();
            return finish(tr("Task still paused. No actions taken."));
          }
          if (control) {
            cancelSpeech();
            if (typeof env.assistantControl !== "function")
              throw Error(tr("Assistant control is unavailable."));
            const message = await env.assistantControl(control);
            combined.throwIfAborted();
            trace("executed");
            this.workingMemory.restore(priorWorking);
            this.taskMemory = priorTaskMemory;
            this.goal = priorGoal;
            this.clarification = priorClarification;
            this.progress = priorProgress;
            this.log = priorLog;
            this.pending = wasPending;
            this.wire.previous = null;
            if (this.run === run && this.active === active) this.active = null;
            return c.done(message || tr("Done"), { kind: "result" });
          }
          await stream.finish(call);
          combined.throwIfAborted();
          if (!question && env.holdingForCommand?.()) {
            // Allow inference to finish while the user types. Submission,
            // dismissal, focus loss or the task deadline retires this plan.
            c.status("Send your instructions to continue", "Thinking");
            combined.throwIfAborted();
            await require("node:events").once(combined, "abort");
            combined.throwIfAborted();
          }
        } catch (error) {
          await stream.cancel();
          cancelSpeech();
          if (
            !combined.aborted &&
            (stream.error instanceof Reobserve ||
              replanPointer(stream.error, stream.receipt))
          ) {
            this.progress += stream.receipt.completed;
            stream.receipt.error =
              stream.error.recovery || stream.error.message;
            trace("replan", stream.error);
            this.wire.previous = null;
            output = undefined;
            cap.fence();
            continue;
          }
          if (
            windows &&
            env.recover &&
            !combined.aborted &&
            !stream.started &&
            !retriedConnection &&
            !env.holdingForCommand?.() &&
            (error.retryable ||
              ["ECONNRESET", "ETIMEDOUT", "UND_ERR_SOCKET"].includes(
                error.cause?.code,
              ))
          ) {
            retriedConnection = true;
            trace("retry", error);
            this.wire.previous = null;
            output = undefined;
            cap.fence();
            await require("node:timers/promises").setTimeout(500, null, {
              signal: combined,
            });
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
            if (stream.error instanceof WindowsInputError)
              stream.receipt.error = stream.error.message;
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
        times.cached =
          r.usage?.input_tokens_details?.cached_tokens ??
          r.usage?.prompt_cache_hit_tokens ??
          0;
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
          // A gateway may end the turn with the same confirmation instead
          // of using the answer. Rebuild context once, without granting a
          // new approval or replaying an action. A changed choice is new.
          const previous = this.clarification;
          const prompt = JSON.stringify([value.question, value.options]);
          if (
            windows &&
            !question &&
            previous?.prompt === prompt &&
            previous.goal === this.goal &&
            previous.progress === this.progress &&
            (value.options.includes(previous.answer.userAnswer) ||
              /^(?:确认|确定|confirm)[。.!！]?$/iu.test(
                previous.answer.userAnswer,
              ))
          ) {
            if (previous.retried) {
              this.pause();
              c.done(
                tr(
                  "Paused · The model repeated an answered question. Add details or resume.",
                ),
              );
              return false;
            }
            previous.retried = true;
            this.wire.previous = null;
            output = undefined;
            cap.fence();
            record();
            return true;
          }
          clearTimeout(timer);
          remaining -= performance.now() - activeSince;
          env.disarm?.();
          const reply = await c.askUser(value, combined);
          combined.throwIfAborted();
          const answer = { question: value.question, userAnswer: reply };
          checkClicks = env.clickLoop?.();
          if (windows && !question)
            this.clarification = {
              answer,
              prompt,
              progress: this.progress,
              goal: this.goal,
            };
          if (this.taskMemory)
            recordChoice(this.taskMemory, answer, description.frame);
          this.log.push(answer);
          this.log = this.log.slice(-12);
          acted = false;
          await env.prepare();
          combined.throwIfAborted();
          activeSince = performance.now();
          timer = setTimeout(() => budget.abort(), Math.max(1, remaining));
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
          return true;
        };
        if (!call) {
          const followup = c.askUser && questions.fromReply(answer);
          if (followup) {
            if (!(await waitForAnswer(followup))) return;
            continue;
          }
          // An action request answered in prose was never executed, so the
          // user only hears the model describe the action it did not take.
          // Give the model one more chance to return the desktop call (or
          // ask_user when a choice blocks progress) before accepting prose.
          if (
            !question &&
            !acted &&
            answerRetries < 1 &&
            interaction.actionRequest(text)
          ) {
            answerRetries++;
            cancelSpeech();
            trace("retry", Error("Answered an action request in prose."));
            this.log.push({
              error:
                "No action was executed. If the latest request asks you to " +
                "operate the desktop or media, call the desktop tool now " +
                "with the next command batch; use ask_user only when a user " +
                "choice blocks progress. Otherwise answer briefly. Never " +
                "claim an action happened.",
            });
            this.log = this.log.slice(-12);
            this.wire.previous = null;
            output = undefined;
            cap.fence();
            continue;
          }
          trace("answer");
          record();
          // A direct reply during an interrupted task can be a side question.
          // Keep the previous goal resumable when no new operation was issued.
          return finish(answer, redirected && i === 0);
        }
        if (this.seen.has(call.call_id)) {
          const error = Error("Paused · Duplicate tool request.");
          trace("rejected", error);
          throw error;
        }
        this.seen.add(call.call_id);
        if (call.question) {
          if (!(await waitForAnswer(call.question))) return;
          continue;
        }
        let steps;
        try {
          const plan = planBatch(call.input, env.platform, assisted);
          steps = plan.steps;
          if (plan.commands) {
            call = {
              ...call,
              input: plan.commands,
              discarded: [plan.discarded, call.discarded]
                .filter(Boolean)
                .join("\n"),
            };
            stream.receipt.screenCheck = plan.verifyClick
              ? "Stopped after the click. No following input was sent. Check the target and focus before continuing."
              : "The batch ends at the Windows key. Verify the visible target on the new screen before typing. No later input was sent.";
          }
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
            if (!(await waitForAnswer(followup))) return;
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
          const preview =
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
              .join("\n");
          return finish(preview);
        }
        if (!question && env.ground && frame.images?.[0]) {
          const targetIndex = steps.findIndex(
            (step, index) =>
              index >= stream.receipt.completed &&
              ["click", "double", "right"].includes(step.action) &&
              Number.isInteger(step.x) &&
              Number.isInteger(step.y),
          );
          if (targetIndex >= 0) {
            const original = {
              x: steps[targetIndex].x,
              y: steps[targetIndex].y,
            };
            const groundStart = performance.now();
            try {
              const result = await env.ground({
                image: frame.images[0],
                capture: cap,
                goal: this.goal || text,
                commands: call.input,
                fallback: original,
                signal: combined,
              });
              times.grounding = performance.now() - groundStart;
              if (result) {
                const x = Number(result.x),
                  y = Number(result.y);
                grounding = {
                  ...result,
                  original,
                };
                if (
                  Number.isFinite(x) &&
                  Number.isFinite(y) &&
                  x >= 0 &&
                  x <= 1000 &&
                  y >= 0 &&
                  y <= 1000
                ) {
                  steps[targetIndex].x = Math.round(x);
                  steps[targetIndex].y = Math.round(y);
                }
              }
            } catch (error) {
              times.grounding = performance.now() - groundStart;
              if (combined.aborted) throw error;
              grounding = {
                ...original,
                confidence: 0,
                source: "planner",
                votes: 0,
                cropCount: 0,
                detail: error?.message,
              };
            }
          }
        }
        if (stream.started) checkClicks = env.clickLoop?.();
        const loop = !stream.started && checkClicks?.(steps, frame.images[0]);
        if (loop?.region || loop?.pause) {
          const reason =
            "Repeated click on a similar screen. This batch was skipped. Check the full view and detail crop before choosing a different visible target. Use full-view coordinates. Report uncertainty if the target cannot be identified.";
          trace(loop.pause ? "interrupted" : "replan", Error(reason));
          record();
          if (loop.pause) {
            this.pause();
            return c.done(
              tr("Paused · Repeated clicks without visible progress"),
            );
          }
          this.log.push({
            frame: description.frame,
            completed: 0,
            error: reason,
          });
          this.log = this.log.slice(-12);
          this.wire.previous = null;
          output = undefined;
          region = loop.region;
          cap.fence();
          continue;
        }
        const repeat = !stream.started && guard?.(steps, digest);
        if (repeat) {
          const reason =
            "The same action batch already ran on an unchanged screen. This repeat was skipped. Inspect the current screen and take a different approach, or report what blocks progress instead of repeating.";
          trace(repeat.pause ? "interrupted" : "replan", Error(reason));
          record();
          if (repeat.pause) {
            this.pause();
            return c.done(
              tr("Paused · Repeated actions without visible progress"),
            );
          }
          this.log.push({
            frame: description.frame,
            completed: 0,
            error: reason,
          });
          this.log = this.log.slice(-12);
          this.wire.previous = null;
          output = undefined;
          cap.fence();
          continue;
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
          const controls = this.controls(cap.display, inputWatch, revision);
          if (description.controlCenters && foreground) {
            controls.verifyClick = () => {
              if (
                env.foreground() !== foreground ||
                env.windowState?.(foreground) !== windowState
              )
                throw new Reobserve("Foreground window changed");
            };
          }
          await (env.execute || execute)(
            steps.slice(receipt.completed),
            controls,
            combined,
            receipt,
          );
          combined.throwIfAborted();
          loop?.commit?.();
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
          if (
            !combined.aborted &&
            (error instanceof Reobserve ||
              (!steps.some((step) => step.deletion) &&
                replanPointer(error, receipt)))
          ) {
            // Preserve partial receipts. Never run the remainder on the new screen.
            receipt.error = error.recovery || error.message;
            trace("replan", error);
            cap.fence();
            this.wire.previous = null;
            output = undefined;
            continue;
          }
          if (error instanceof WindowsInputError)
            receipt.error =
              error.message +
              " Check the current screen on resume. Do not replay the interrupted batch.";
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
          if (this.run === run) {
            this.progress += receipt.completed;
          }
          times.actions = receipt.completed;
          times.execution =
            performance.now() - actionStart + (times.streamingMs || 0);
          receipt.remaining = steps.length - receipt.completed;
          if (combined.aborted || receipt.remaining) receipt.interrupted = true;
          if (this.run === run && this.taskMemory)
            recordInputs(this.taskMemory, steps, receipt);
          if (this.run === run) this.workingMemory.record({ steps, receipt });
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
          (!deadline.aborted &&
            (e instanceof Takeover || e instanceof WindowsInputError)) ||
          /took control|Deletion cancelled/.test(message)
        ) {
          this.pause();
          if (message === "Deletion cancelled") {
            this.pending = false;
            this.taskMemory = undefined;
            this.clarification = null;
            this.goal = "";
            this.log = [];
            this.workingMemory.clear();
          }
          c.done(c.translate(message));
        } else if (windows && this.pending && env.recover) {
          // Close the broken transport, keeping only the current session.
          // A resume starts with a new image and the last known receipt.
          this.pause();
          this.wire.previous = null;
          env.recover(message);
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
module.exports = {
  Pilot,
  summary,
  options,
  decision,
  clearStats,
  normalizePlanMode,
};
