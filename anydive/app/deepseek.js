const ChatCompletions = require("./chat-completions");
const { maxSteps, validate } = require("./commands");
const { normalize } = require("./applications");
const model = "deepseek-flash";
const gatewayBase = "https://apic1.ohmycdn.com/v1";
const gatewayModel = "deepseek/deepseek-v4.1-flash-1214";
const terraModel = "openai/gpt-6.1-terra";
function taskModel(gateway, selected) {
  if (!gateway) return model;
  return selected === terraModel ? terraModel : gatewayModel;
}
const { completionOptions, chatCompletions } = require("./model-request");
function parameters(id, route, profile = "task") {
  const host = route?.host ?? (id === model ? "direct" : "gateway");
  return completionOptions({ ...route, host, model: id }, profile);
}
const endpoint = "https://api.deepseek.com/chat/completions";

// Adapt Chat Completions to Pilot. Never treat assistant prose as commands.
class DeepSeekTransport extends require("./windows/chat").ChatTransport {
  requireTools = true;
  label = "DeepSeek";
  constructor(key, request = fetch, gateway = false, selected, route) {
    super(
      route?.base ?? (gateway ? gatewayBase : "https://api.deepseek.com"),
      route?.host === "ollama" ? "" : key,
      request,
      route?.host === "inkling"
        ? require("./gateway-url").normalizeSelfHostedBase
        : undefined,
    );
    if (route) {
      this.route = route;
      if (require("./inkling").matches(route)) {
        this.inkling = require("./inkling");
        this.allowCommandArray = true;
      }
      this.model = route.model;
      this.label = route.name;
      return;
    }
    this.model = taskModel(gateway, selected);
    if (gateway) this.label = "OhMyGPT";
  }
  async send(...args) {
    if (this.route?.host === "ollama")
      await require("./pilot/routes").checkLocal(
        this.route,
        true,
        this.request,
        args[3],
      );
    return super.send(...args);
  }
  configureRequest(request, base) {
    request.model = this.model;
    request.stream = this.route?.host !== "ollama";
    if (
      !this.route ||
      ["gateway", "direct", "openai", "qwen"].includes(this.route.host)
    )
      request.stream_options = { include_usage: true };
    Object.assign(request, parameters(this.model, this.route));
    delete request.parallel_tool_calls;
    for (const item of request.tools || []) {
      if (!item?.function?.strict) continue;
      const { strict, ...fn } = item.function;
      item.function = fn;
    }
    if (base?.memoryOnly) {
      // No desktop policy or tool deltas for an idle, text-only summary.
      request.stream = false;
      delete request.stream_options;
    } else this.inkling?.configure(request, base?.inklingFallback);
  }
  configurePrefill(request, base) {
    this.configureRequest(request, base);
    request.stream = false;
    delete request.stream_options;
    Object.assign(request, parameters(this.model, this.route, "prefill"));
  }
  feed(call, stream, times, start, status, typedDesktop = false) {
    // Structured batches remain visible through stream hooks, but are not
    // dispatched until the complete arguments pass validation. In particular
    // a commands-first mixed reply must not execute before actions is rejected.
    if (typedDesktop) return;
    if (stream.blocked || !call.id.trim() || call.function.name !== "desktop")
      return;
    const raw = call.function.arguments;
    if (raw.length > 100000) throw Error("Desktop command batch too large.");
    // Wait for the complete envelope, not just its first commands field.
    // Otherwise a later conflicting actions field or misplaced metadata can
    // reject a batch AFTER its scroll prefix already ran. Stream UI updates
    // continue; this adds no model turn and preserves normal raw-tool streaming.
    let commands;
    try {
      const args = JSON.parse(raw);
      if (!args || typeof args.commands !== "string") return;
      delete args.observation;
      delete args.focusedApp;
      commands = require("./pilot/desktop-actions").compile(args);
      require("./pilot/dsl").planBatch(commands);
    } catch {
      return; // Final parsing owns the exact repair receipt/history.
    }
    const end = commands.lastIndexOf("\n") + 1;
    if (!end || end <= stream.prefix.length) return;
    status?.("Generating actions · {count}", {
      count: commands.split("\n").length - 1,
    });
    stream.feed(call.id, commands);
    if (stream.started) times.firstAction ??= performance.now() - start;
  }
}

class DeepSeekVision extends ChatCompletions {
  static label = "DeepSeek";
  static visualDesktop = require("./vision-desktop");
  static endpoint = endpoint;
  static stream = true;
  options() {
    return { thinking: { type: "disabled" } };
  }
}

const fields = {
  open: ["text", "document"],
  switch: ["text"],
  create_text: ["text"],
  press: ["text"],
  type: ["text"],
  click: ["text"],
  scroll: ["dy"],
  wait: [],
};
const instructions = `Translate natural language into a JSON desktop action plan for a local executor on ${process.platform}. Your output is a proposed plan. The executor handles local permissions and review after planning.
For action requests always plan all feasible requested steps. Application launch and file operations are native APIs independent of screen state. Paths are automatically generated. Never guess recipients, controls or input focus, or run scripts. For questions or a required clarification only, return {"answer":"..."} in the user's language.
For actions return {"targets":[],"steps":[]}. First enumerate ALL explicitly requested launch targets in order as strings in targets, preserving the user's spelling and language. Include repeated launches. If no launches are requested use []. targets lists only the text of open steps; never list switch steps there.
Then plan the ENTIRE task in one ordered batch of 1 to ${maxSteps} steps. Emit one open step per launch target. Use switch when the user asks to switch to an app or the app may be named by an alias or pinyin. Do not omit later steps. Use only these shapes:
{"action":"open","text":"exact application display name","document":false} opens an installed application. Set document to true to pass the latest new file from this batch. Never use paths or URLs for applications.
{"action":"switch","text":"application name, alias or pinyin such as 微信, WeChat or weixin"} switches to an application, using system search on macOS when it cannot launch directly. Never use paths or URLs.
{"action":"create_text","text":"literal full file contents"} creates a new plain text file.
{"action":"click","text":"exact visible control label given by user"}
{"action":"type","text":"literal text"}
{"action":"press","text":"primary+space"} sends one key with optional primary, meta, ctrl, alt, shift modifiers joined by +. Use enter, escape, space, tab, left/right/up/down, volumeup, volumedown or mute for special keys.
{"action":"scroll","dy":integer from -3000 to 3000}
{"action":"wait"}
Return only one JSON object matching these shapes. No Markdown, commentary or extra text.`;

class PlanError extends Error {}
function decode(message) {
  let args;
  try {
    args = JSON.parse(message?.content);
  } catch {
    throw new PlanError("Expected a JSON object.");
  }
  if (
    typeof args?.answer === "string" &&
    args.answer.trim() &&
    Object.keys(args).length === 1
  )
    return { answer: args.answer };
  if (
    !Array.isArray(args?.steps) ||
    !Array.isArray(args.targets) ||
    Object.keys(args).length !== 2 ||
    !args.steps.length ||
    args.steps.length > maxSteps
  )
    throw new PlanError("Expected targets and one complete batch of steps.");
  for (const s of args.steps) {
    if (
      typeof s?.action !== "string" ||
      !Object.hasOwn(fields, s.action) ||
      Object.keys(s).some(
        (k) => k !== "action" && !fields[s.action].includes(k),
      ) ||
      (s.action === "click" &&
        (typeof s.text !== "string" || !s.text.trim() || s.text.length > 96))
    )
      throw new PlanError("Use only the exact fields shown for each action.");
  }
  const launches = args.steps.filter((s) => s.action === "open");
  if (
    launches.length !== args.targets.length ||
    launches.some(
      (s, i) =>
        !normalize(s.text) || normalize(s.text) !== normalize(args.targets[i]),
    )
  )
    throw new PlanError(
      "The open steps must cover every launch target in order.",
    );
  try {
    return { steps: validate(args.steps) };
  } catch (error) {
    if (["Invalid text", "Unsupported shortcut"].includes(error.message))
      throw new PlanError(
        error.message +
          ". Use a non-empty text string and one supported chord per press.",
      );
    throw error;
  }
}
async function query(
  key,
  text,
  signal,
  request = fetch,
  gateway = false,
  selected,
  route,
  inkContext,
) {
  const id = route?.model ?? taskModel(gateway, selected);
  const label = route?.name ?? (gateway ? "OhMyGPT" : "DeepSeek");
  const host = route?.host ?? (id === model ? "direct" : "gateway");
  const base =
    route?.base ?? (gateway ? gatewayBase : "https://api.deepseek.com");
  if (!key && !route?.optional) throw Error(label + " API key required.");
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(45000)]);
  const metrics = {
    headers: 0,
    body: 0,
    validation: 0,
    review: 0,
    requests: 0,
  };
  let correction = "";
  const handbook = require("./handbook").prompt(text);
  const rawUser = handbook ? text + "\n\n" + handbook : text;
  const clock = require("./system-clock").startupSystemTime();
  const user =
    clock || inkContext
      ? JSON.stringify({
          ...(clock && { startupSystemTime: clock }),
          request: rawUser,
          ...(inkContext && { screenDrawingState: inkContext }),
        })
      : rawUser;
  for (;;) {
    timeout.throwIfAborted();
    metrics.requests++;
    if (route?.host === "ollama")
      await require("./pilot/routes").checkLocal(
        route,
        false,
        request,
        timeout,
      );
    const temperature = route
      ? route.host === "direct" && route.effort === "none"
      : id !== terraModel;
    const { message, timing } = await chatCompletions(
      {
        ...route,
        host,
        base,
        model: id,
        key: route?.host === "ollama" ? "" : key,
      },
      {
        profile: "task",
        messages: [
          {
            role: "system",
            content:
              instructions +
              correction +
              (inkContext
                ? "\n" + require("./screen-ink-tool").instructions
                : ""),
          },
          { role: "user", content: user },
        ],
        signal: timeout,
        timeoutMs: 0,
        request,
        label,
        errorFor: (status) => Error(label + " HTTP " + status),
        ...(temperature ? { temperature: 0 } : {}),
        ...(inkContext
          ? {
              tools: [
                {
                  type: "function",
                  function: (() => {
                    const { strict, ...tool } =
                      require("./screen-ink-tool").tool;
                    return tool;
                  })(),
                },
              ],
            }
          : { response_format: { type: "json_object" } }),
      },
    );
    metrics.headers += timing.headersMs;
    metrics.body += timing.bodyMs;
    timeout.throwIfAborted();
    const complete = performance.now();
    try {
      if (inkContext && message.tool_calls?.length) {
        if (
          message.tool_calls.length !== 1 ||
          !message.tool_calls[0]?.id ||
          message.tool_calls[0]?.function?.name !== "screen_ink"
        )
          throw Error("Unsupported drawing tool request.");
        return {
          ink: require("./screen-ink-tool").intent(
            JSON.parse(message.tool_calls[0].function.arguments),
          ),
          metrics,
        };
      }
      return { ...decode(message), metrics };
    } catch (error) {
      if (correction || !(error instanceof PlanError)) throw error;
      correction = "\nPrevious plan rejected. " + error.message;
    } finally {
      metrics.validation += performance.now() - complete;
    }
  }
}

class DeepSeek {
  constructor(key, callbacks, request = fetch) {
    this.request = request;
    this.key = key;
    Object.assign(this, callbacks);
  }
  async ask(text) {
    this.turn?.abort();
    const { signal } = (this.turn = new AbortController());
    this.arm();
    this.status(this.translate?.("Thinking…") ?? "Thinking…");
    const inkToken = this.screenInkToken?.();
    const allowInk =
      typeof this.screenInk === "function" && this.allowScreenInk?.() !== false;
    const { answer, steps, metrics, ink } = await query(
      this.key,
      text,
      signal,
      this.request,
      this.gatewayTask === true,
      this.model,
      this.pilotRoute,
      allowInk
        ? this.screenInkState?.() || { revision: 0, drawing: false, pieces: [] }
        : undefined,
    );
    if (signal.aborted) return;
    if (ink) {
      const message = await this.screenInk(ink, signal, inkToken, text);
      if (!signal.aborted)
        this.done(
          message?.message ||
            message ||
            "Drawing on screen, one stroke at a time…",
        );
      return;
    }
    if (answer) return this.done(answer);
    const start = performance.now();
    const feedback = await this.act(steps, false, metrics);
    if (signal.aborted) return;
    const tr = this.translate ?? ((s) => s);
    const local =
      performance.now() - start - metrics.review + metrics.validation;
    const times = [
      ["Response headers", metrics.headers],
      ["Response body", metrics.body],
      ["Local", local],
    ];
    if (metrics.review) times.push(["Review", metrics.review]);
    this.done(
      [
        feedback || tr("Done"),
        times.map(([k, v]) => tr(k) + " " + Math.round(v) + " ms").join(" · "),
      ].join("\n"),
    );
  }
  interrupt() {
    this.turn?.abort();
    this.cancel();
  }
  close() {
    this.turn?.abort();
    this.key = null;
  }
  fail(message) {
    if (!this.turn?.signal.aborted) this.error(message);
  }
}
module.exports = {
  DeepSeek,
  DeepSeekVision,
  DeepSeekTransport,
  query,
  model,
  gatewayModel,
  terraModel,
  taskModel,
};
