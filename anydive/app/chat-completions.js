const { Speech } = require("./speech");
const { startRequest, readChat, finishRequest } = require("./model-request");
const { instructions } = require("./realtime");
const { tool, validate, LocalCommands } = require("./commands");

const desktop = { instructions, tool, validate };

class ChatCompletions {
  constructor(key, callbacks, request = fetch) {
    Object.assign(this, callbacks);
    this.key = key;
    if (this.pilotEnv)
      this.pilot = new (require("./pilot/session").Pilot)(this, this.pilotEnv);
    this.shortcuts ??= new LocalCommands();
    this.request = request;
    this.history = [];
    if (this.constructor.responses && !this.pilot)
      this.memory = new (require("./pilot/memory").Memory)();
    this.rate = this.constructor.rate;
    this.speech = new Speech(
      () => {
        this.interrupt();
        this.status("Listening…");
      },
      (audio, pending) => this.ask(null, audio, pending),
      this.prepare,
      this.rate,
    );
  }
  audio(data) {
    this.speech.push(data);
  }
  async ask(text, audio, pending) {
    if (this.closed) return;
    if (audio && this.constructor.textOnly) throw Error("Text only");
    this.turn?.abort();
    const { label, visualDesktop, responses } = this.constructor;
    const withScreen = !responses || this.visionEnabled === true;
    const protocol = visualDesktop ?? desktop;
    const { tool, instructions } = protocol;
    const endpoint = this.constructor.endpoint ?? this.endpoint;
    const turn = pending?.controller ?? new AbortController();
    this.turn = turn;
    try {
      if (audio && this.speech.recognize) {
        this.arm();
        this.status("Transcribing locally…");
        text = await this.speech.transcript(audio, turn.signal, pending);
        if (turn.signal.aborted) return;
        if (!text) return this.done("Listening…");
        const step =
          !visualDesktop && this.shortcuts.match(text, this.language);
        if (step) {
          const result = await this.act(validate([step]), true);
          if (turn.signal.aborted) return;
          this.shortcuts.completed(step);
          this.done(result || "Done · " + text);
          return;
        }
        if (!visualDesktop && this.point && (await this.point(text))) {
          if (!turn.signal.aborted) this.done("Marked");
          return;
        }
        if (turn.signal.aborted) return;
        audio = null;
      }
      if (this.pilot) return await this.pilot.ask(text);
      const allowInk =
        typeof this.screenInk === "function" &&
        this.allowScreenInk?.() !== false;
      const inkToken = this.screenInkToken?.();
      const messages = [
        {
          role: "system",
          content:
            (withScreen
              ? instructions
              : "Answer in text. Screen sharing is off. Ask the user to enable Vision for desktop tasks. Never claim a desktop action was executed.") +
            "\n" +
            this.preferences +
            (allowInk ? "\n" + require("./screen-ink-tool").instructions : ""),
        },
        ...(this.memory?.messages() ?? this.history),
      ];
      const prompt = audio
        ? {
            type: "input_audio",
            input_audio: { format: "wav", data: audio.split(",")[1] },
          }
        : { type: "text", text };
      const historyEnd = messages.length;
      const seen = new Set();
      let corrected = false;
      for (let i = 0; i < 20 || (withScreen && this.autonomous?.()); i++) {
        // Retain the original request and 19 recent screen/action/result groups.
        if (messages.length > historyEnd + 60)
          messages.splice(historyEnd + 3, 3);
        this.arm();
        if (withScreen) this.status("Looking…");
        const url = withScreen ? await this.frame() : null;
        if (turn.signal.aborted) return;
        const hint = withScreen && this.observe && (await this.observe(url));
        if (turn.signal.aborted) return;
        const content = [
          i ? { type: "text", text: "Current screen." } : prompt,
          ...(allowInk
            ? [
                {
                  type: "text",
                  text: JSON.stringify({
                    screenDrawingState: this.screenInkState?.() || {
                      pieces: [],
                    },
                  }),
                },
              ]
            : []),
          ...(hint ? [{ type: "text", text: hint }] : []),
          ...(withScreen ? [{ type: "image_url", image_url: { url } }] : []),
        ];
        messages.push({ role: "user", content });
        this.status("Thinking…");
        const body = responses
          ? responses.body(this.model, messages, withScreen ? tool : null)
          : {
              model: this.model,
              ...(this.constructor.stream ? { stream: true } : {}),
              messages,
              tools: [
                {
                  type: "function",
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  },
                },
              ],
              ...this.options?.(),
            };
        if (allowInk) {
          const { strict, ...inkTool } = require("./screen-ink-tool").tool;
          body.tools = [
            ...(body.tools || []),
            responses
              ? { type: "function", ...inkTool }
              : { type: "function", function: inkTool },
          ];
        }
        const opened = await startRequest({
          url: endpoint,
          headers: {
            ...(this.key ? { Authorization: "Bearer " + this.key } : {}),
            ...this.constructor.headers,
          },
          body,
          signal: turn.signal,
          timeoutMs: 90000,
          request: this.request,
        });
        const res = opened.response;
        if (!res.ok)
          throw Error(
            {
              401: "Check your " + label + " API key.",
              402: label + " needs more credits.",
              429: label + " rate limit reached. Try again shortly.",
            }[res.status] ||
              label + " returned " + res.status + ". Check model availability.",
          );
        const message = responses
          ? await responses
              .read(res, opened.signal)
              .then((value) => {
                opened.signal.throwIfAborted();
                finishRequest(res, null, value);
                return value;
              })
              .catch((error) => {
                finishRequest(res, error);
                throw error;
              })
          : (
              await readChat({
                response: res,
                signal: opened.signal,
                started: opened.started,
                headersMs: opened.headersMs,
                label,
                onText: (partial) => {
                  if (!turn.signal.aborted) this.status(partial);
                },
              })
            ).message;
        if (turn.signal.aborted) return;
        if (!message) throw Error("No response from " + label + ".");
        if (!message.tool_calls?.length) {
          if (typeof message.content !== "string" || !message.content.trim())
            throw Error("No answer from this model.");
          if (this.memory)
            this.memory.add(text || "Previous spoken request", message.content);
          else
            this.history = [
              ...this.history,
              { role: "user", content: text || "Previous spoken request" },
              { role: "assistant", content: message.content },
            ].slice(-8);
          this.done(message.content);
          return;
        }
        if (
          allowInk &&
          message.tool_calls?.length === 1 &&
          message.tool_calls[0]?.id &&
          message.tool_calls[0].function?.name === "screen_ink"
        ) {
          const drawing = require("./screen-ink-tool").intent(
            JSON.parse(message.tool_calls[0].function.arguments),
          );
          const result = await this.screenInk(
            drawing,
            turn.signal,
            inkToken,
            text,
          );
          if (!turn.signal.aborted)
            this.done(
              require("./screen-ink-tool").resultMessage(
                result,
                this.translate,
              ),
            );
          return;
        }
        if (
          !withScreen ||
          message.tool_calls.length !== 1 ||
          !message.tool_calls[0]?.id ||
          message.tool_calls[0].function?.name !== tool.name
        )
          throw Error("Unsupported tool request.");
        const call = message.tool_calls[0];
        if (typeof call.id !== "string" || seen.has(call.id))
          throw Error("Paused · Duplicate tool request.");
        seen.add(call.id);
        let steps;
        try {
          const parsed = JSON.parse(call.function.arguments);
          steps = protocol.validate(parsed?.steps);
        } catch (error) {
          const reason =
            error instanceof SyntaxError
              ? "Invalid tool arguments from " + label + "."
              : error.message;
          if (!visualDesktop) throw Error(reason);
          if (corrected) throw Error(reason);
          corrected = true;
          content.splice(1);
          messages.push(message, {
            role: "tool",
            tool_call_id: call.id,
            content:
              "No steps in this call ran. " +
              reason +
              " Correct the action using the desktop schema and the latest screenshot.",
          });
          continue;
        }
        const result = await this.act(steps);
        if (turn.signal.aborted) return;
        content.splice(1);
        messages.push(message, {
          role: "tool",
          tool_call_id: call.id,
          content: result || "Executed",
        });
      }
      throw Error("Paused after 20 steps.");
    } catch (e) {
      if (!turn.signal.aborted) this.fail(e.message, e);
    }
  }
  interrupt(options) {
    this.pilot?.pause(options);
    this.turn?.abort();
    this.speech.reset();
    this.cancel();
  }
  close() {
    this.pilot?.close();
    this.memory?.clear();
    this.closed = true;
    this.turn?.abort();
    this.speech.reset();
    this.history = [];
  }
  fail(message, cause) {
    if (this.closed) return;
    // A failed turn is not the lifetime of a resident voice/text client.
    // ASR callbacks retain this instance; closing it here made every later
    // ask() silently return while the microphone still transcribed normally.
    // Retire transport/input work, but keep memory and the next-turn channel.
    this.pilot?.pause();
    this.turn?.abort();
    this.speech.reset();
    this.error(message, cause);
  }
}
module.exports = ChatCompletions;
