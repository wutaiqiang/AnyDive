const test = require("node:test");
const assert = require("node:assert/strict");
const {
  captionLanguage,
  languageName,
  parseCaptionReply,
  parseCaptionPartial,
  promptText,
  translateCaption,
  translatePage,
} = require("../app/translate-caption");

const IMAGE = "data:image/jpeg;base64,AAAA";

test("caption target follows the command language and falls back to the interface", () => {
  assert.equal(
    captionLanguage({ language: "en", interfaceLanguage: "zh-Hans" }),
    "en",
  );
  assert.equal(
    captionLanguage({ language: "auto", interfaceLanguage: "zh-Hans" }),
    "zh-Hans",
  );
  assert.equal(captionLanguage({}, "en"), "en");
  assert.equal(languageName("zh-Hans"), "Simplified Chinese");
  assert.equal(languageName("en"), "English");
});

test("caption translation sends the cropped image and parses the labeled reply", async () => {
  let seen;
  const request = async (url, options) => {
    seen = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [
          {
            message: {
              content: "SOURCE: hello world\nTRANSLATION: 你好世界",
            },
          },
        ],
      }),
    };
  };
  const result = await translateCaption(
    { base: "https://example.com/v1", model: "vision-mini", key: "secret" },
    IMAGE,
    { target: "Simplified Chinese", request },
  );
  assert.deepEqual(result, { source: "hello world", translation: "你好世界" });
  assert.equal(seen.url, "https://example.com/v1/chat/completions");
  assert.equal(seen.options.headers.Authorization, "Bearer secret");
  const body = JSON.parse(seen.options.body);
  assert.equal(body.model, "vision-mini");
  assert.equal(body.stream, true);
  assert.equal(body.temperature, 0);
  assert.equal(body.max_tokens, 512);
  assert.match(body.messages[0].content, /Simplified Chinese/);
  assert.match(body.messages[0].content, /Ignore browser chrome/);
  assert.match(
    body.messages[0].content,
    /Reply with only the translated subtitle/,
  );
  assert.doesNotMatch(body.messages[0].content, /SOURCE:/);
  assert.ok(Array.isArray(body.messages[1].content));
  assert.equal(body.messages[1].content[0].type, "text");
  assert.deepEqual(body.messages[1].content[1], {
    type: "image_url",
    image_url: { url: IMAGE },
  });
});

test("DeepSeek fast profile disables thinking and streams translation partials", async () => {
  let body;
  const partials = [];
  const chunks = ["SOURCE: hello world\n", "TRANSLATION: 你好", "世界"];
  const encoder = new TextEncoder();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"index":0,"delta":{"content":' +
                JSON.stringify(chunk) +
                "}}]}\n\n",
            ),
          );
        controller.enqueue(
          encoder.encode(
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
          ),
        );
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  const result = await translateCaption(
    {
      base: "https://api.deepseek.com",
      model: "deepseek-flash",
      key: "secret",
      host: "direct",
    },
    IMAGE,
    {
      target: "Simplified Chinese",
      onPartial: (value) => partials.push(value),
      request: async (url, options) => {
        body = JSON.parse(options.body);
        return response;
      },
    },
  );
  assert.deepEqual(result, { source: "hello world", translation: "你好世界" });
  assert.deepEqual(partials, [
    { source: "hello world", translation: "你好" },
    { source: "hello world", translation: "你好世界" },
  ]);
  assert.deepEqual(body.thinking, { type: "disabled" });
  assert.equal(body.stream, true);
});

test("SAME, NONE and alternative caption formats are parsed", () => {
  assert.deepEqual(parseCaptionReply("SAME"), {
    source: "",
    translation: "",
    same: true,
  });
  assert.deepEqual(parseCaptionReply("NONE"), {
    source: "",
    translation: "",
    none: true,
  });
  assert.deepEqual(parseCaptionReply("hello world\n---\n你好世界"), {
    source: "hello world",
    translation: "你好世界",
  });
  assert.deepEqual(
    parseCaptionReply("SOURCE: hello world\nTRANSLATION: 你好世界"),
    { source: "hello world", translation: "你好世界" },
  );
  assert.deepEqual(parseCaptionReply("SOURCE: hello world\nTRANSLATION:"), {
    source: "hello world",
    translation: "",
  });
  assert.equal(parseCaptionPartial("SAME"), null);
  assert.equal(parseCaptionPartial("SOURCE: hello\n"), null);
  assert.deepEqual(parseCaptionPartial("SOURCE: hello\nTRANSLATION: 你"), {
    source: "hello",
    translation: "你",
  });
  assert.deepEqual(parseCaptionPartial("你好"), {
    source: "",
    translation: "你好",
  });
  assert.equal(parseCaptionPartial("SA"), null);
  assert.equal(parseCaptionPartial("SOURCE"), null);
  assert.equal(parseCaptionPartial("SOURCE: hello world"), null);
  assert.equal(parseCaptionPartial("TRANSLATION:"), null);
  assert.deepEqual(
    parseCaptionPartial("SOURCE: hello world\nTRANSLATION: 你好世界"),
    {
      source: "hello world",
      translation: "你好世界",
    },
  );
});

test("previous subtitles and the current source are included in the prompt", () => {
  const text = promptText(
    [
      { source: "first line", translation: "第一行" },
      { source: "second line", translation: "第二行" },
    ],
    "second line",
  );
  assert.match(text, /first line => 第一行/);
  assert.match(text, /second line => 第二行/);
  assert.match(text, /Previous subtitle:\nsecond line/);
  assert.match(text, /Read the subtitle in this screenshot/);
});

test("content arrays, local models and failures are handled", async () => {
  const arrayReply = await translateCaption(
    {
      base: "http://127.0.0.1:11434/v1",
      model: "local",
      key: "",
      host: "ollama",
    },
    IMAGE,
    {
      request: async (url, options) => {
        assert.equal(options.headers.Authorization, undefined);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: [{ text: "SOURCE: hello\nTRANSLATION: 你好" }],
                },
              },
            ],
          }),
        };
      },
    },
  );
  assert.deepEqual(arrayReply, { source: "hello", translation: "你好" });
  await assert.rejects(
    translateCaption(
      { base: "https://example.com/v1", model: "m", key: "k" },
      IMAGE,
      {
        request: async () => ({
          ok: false,
          status: 401,
          json: async () => ({}),
        }),
      },
    ),
    /401/,
  );
  assert.deepEqual(await translateCaption({}, "", {}), {
    source: "",
    translation: "",
    none: true,
  });
  await assert.rejects(translateCaption({}, IMAGE, {}), /vision model/);
});

test("audio text translation keeps the spoken source and honors SAME/NONE", async () => {
  const { translateText } = require("../app/translate-caption");
  const bodies = [];
  const reply = (content) => async (url, options) => {
    bodies.push(JSON.parse(options.body));
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content } }] }),
    };
  };
  const route = {
    base: "https://example.com/v1",
    model: "fast-mini",
    key: "k",
  };
  const translated = await translateText(route, "今天我们来聊聊模型", {
    target: "English",
    request: reply("TRANSLATION: Today we talk about models"),
  });
  assert.deepEqual(translated, {
    source: "今天我们来聊聊模型",
    translation: "Today we talk about models",
  });
  assert.equal(bodies[0].stream, true);
  assert.equal(bodies[0].temperature, 0);
  assert.match(bodies[0].messages[0].content, /English/);
  assert.match(bodies[0].messages[1].content, /今天我们来聊聊模型/);
  assert.deepEqual(
    await translateText(route, "今天我们来聊聊模型", {
      target: "English",
      request: reply("SAME"),
    }),
    { source: "", translation: "", same: true },
  );
  assert.deepEqual(
    await translateText(route, "今天我们来聊聊模型", {
      target: "English",
      request: reply("NONE"),
    }),
    { source: "", translation: "", none: true },
  );
});

test("audio translation streams model output directly into translation", async () => {
  const { translateText } = require("../app/translate-caption");
  const encoder = new TextEncoder();
  const chunks = ["Today", " we talk about models"];
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(
            encoder.encode(
              'data: {"choices":[{"index":0,"delta":{"content":' +
                JSON.stringify(chunk) +
                "}}]}\n\n",
            ),
          );
        controller.enqueue(
          encoder.encode(
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
          ),
        );
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  let body;
  const partials = [];
  const result = await translateText(
    { base: "https://example.com/v1", model: "fast-mini", key: "k" },
    "今天我们来聊聊模型",
    {
      target: "English",
      onPartial: (value) => partials.push(value),
      request: async (_, options) => {
        body = JSON.parse(options.body);
        return response;
      },
    },
  );
  assert.deepEqual(partials, [
    { source: "今天我们来聊聊模型", translation: "Today" },
    { source: "今天我们来聊聊模型", translation: "Today we talk about models" },
  ]);
  assert.deepEqual(result, {
    source: "今天我们来聊聊模型",
    translation: "Today we talk about models",
  });
  assert.match(body.messages[0].content, /Reply with only the translated line/);
  assert.doesNotMatch(body.messages[0].content, /SOURCE:/);
});

test("page translation reads the page snapshot once with reading order", async () => {
  let body;
  const result = await translatePage(
    { base: "https://example.com/v1", model: "fast-mini", key: "k" },
    {
      title: "DeepSeek V4",
      description: "A technical report",
      headings: ["Introduction", "Results"],
      text: "This paper studies reasoning models.",
    },
    {
      target: "Simplified Chinese",
      request: async (_, options) => {
        body = JSON.parse(options.body);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: { content: "DeepSeek V4\n\n本文研究推理模型。" },
              },
            ],
          }),
        };
      },
    },
  );
  assert.deepEqual(result, {
    source: "DeepSeek V4",
    translation: "DeepSeek V4 本文研究推理模型。",
  });
  const user = body.messages[1].content;
  assert.match(user, /DeepSeek V4/);
  assert.match(user, /Introduction/);
  assert.match(user, /reasoning models/);
  assert.match(body.messages[0].content, /single page|webpage|reading order/i);
  assert.equal(body.stream, true);
});
