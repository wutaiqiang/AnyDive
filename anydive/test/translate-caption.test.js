const test = require("node:test");
const assert = require("node:assert/strict");
const {
  captionLanguage,
  languageName,
  translateCaption,
} = require("../app/translate-caption");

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

test("translation sends one small chat request and cleans the reply", async () => {
  let seen;
  const request = async (url, options) => {
    seen = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '译文："你好世界"' } }],
      }),
    };
  };
  const text = await translateCaption(
    { base: "https://example.com/v1", model: "fast-model", key: "secret" },
    "hello world",
    { target: "Simplified Chinese", request },
  );
  assert.equal(text, "你好世界");
  assert.equal(seen.url, "https://example.com/v1/chat/completions");
  assert.equal(seen.options.headers.Authorization, "Bearer secret");
  const body = JSON.parse(seen.options.body);
  assert.equal(body.model, "fast-model");
  assert.equal(body.stream, false);
  assert.match(body.messages[0].content, /Simplified Chinese/);
  assert.equal(body.messages[1].content, "hello world");
});

test("content arrays, local models and failures are handled", async () => {
  const arrayReply = await translateCaption(
    {
      base: "http://127.0.0.1:11434/v1",
      model: "local",
      key: "",
      host: "ollama",
    },
    "hello",
    {
      request: async (url, options) => {
        assert.equal(options.headers.Authorization, undefined);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [{ message: { content: [{ text: "ni hao" }] } }],
          }),
        };
      },
    },
  );
  assert.equal(arrayReply, "ni hao");
  await assert.rejects(
    translateCaption(
      { base: "https://example.com/v1", model: "m", key: "k" },
      "hello",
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
  assert.equal(
    await translateCaption(
      { base: "https://example.com/v1", model: "m", key: "k" },
      "   ",
      {},
    ),
    "",
  );
  await assert.rejects(translateCaption({}, "hello", {}), /Choose a model/);
});
