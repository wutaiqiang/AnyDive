const test = require("node:test");
const assert = require("node:assert/strict");
const {
  captionLanguage,
  languageName,
  parseCaptionReply,
  parseCaptionPartial,
  promptText,
  translateCaption,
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
