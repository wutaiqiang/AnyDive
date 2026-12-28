const test = require("node:test");
const assert = require("node:assert/strict");
const { outputContract, pageForReply } = require("../app/reply-delivery");
const { parsePage } = require("../app/harness/web-digest");
const { review } = require("../app/turn-review");
const route = {
  host: "qwen",
  base: "https://fixture.test/v1",
  model: "fixture",
  key: "fixture",
};

test("native speech delivery is explicit and independent of microphone or desktop permission", () => {
  for (const speech of [true, false]) {
    const result = outputContract({ speech });
    assert.equal(result.text, true);
    assert.equal(result.speech, speech);
    assert.match(result.policy, /automatically streams/);
    assert.match(result.policy, /no desktop tool/);
    assert.match(result.policy, /explicitly requested target language/);
    assert(result.policy.length < 380);
    assert.equal(result.deliveryPolicy, undefined);
    assert.match(result.policy, /When disabled, keep answering in text/);
  }
  assert.equal(outputContract().speech, false);
  assert.match(
    outputContract({}, "read-aloud").deliveryPolicy,
    /actual requested text/,
  );
  assert.match(
    outputContract({}, "translation").deliveryPolicy,
    /Return just the translation/,
  );
});

test("a larger page reading is supplied only to an explicit reading, remains bounded and marks truncation", () => {
  const body = "新闻正文。".repeat(1300);
  const page = parsePage(
    `<nav>导航栏</nav><article>${body}</article><footer>页尾广告</footer>`,
    "https://example.test/article",
  );
  const ordinary = pageForReply(page);
  const reading = pageForReply(page, "read-aloud");
  assert(ordinary.text.length <= 3200);
  assert.equal(ordinary.reading, undefined);
  assert.equal(reading.text.length, 6000);
  assert.equal(reading.truncated, true);
  assert.equal(reading.textScope, "article-or-main-source");
  assert.doesNotMatch(reading.text, /导航栏|页尾广告/);
  assert.equal(pageForReply(null, "read-aloud"), null);
  assert.deepEqual(pageForReply(page, "translation"), ordinary);
});

test("semantic review understands reading/translation as answer delivery, not external player control", async () => {
  for (const [text, replyMode] of [
    ["把这条新闻从头到尾念一遍", "read-aloud"],
    ["我说中文，你翻译成英文念出来：明天见。", "translation"],
  ]) {
    let request;
    const result = await review(
      route,
      text,
      {},
      {
        request: async (_, options) => {
          request = JSON.parse(options.body);
          return Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: "answer",
                    replyMode,
                    question: "",
                  }),
                },
              },
            ],
          });
        },
      },
    );
    assert.deepEqual(result, { mode: "answer", replyMode });
    assert.match(request.messages[0].content, /feeds reply text into its TTS/);
    assert.match(request.messages[0].content, /Return just the translation/);
    assert.equal(request.tools, undefined);
  }
  await assert.rejects(
    review(
      route,
      "朗读",
      {},
      {
        request: async () =>
          Response.json({
            choices: [
              {
                message: {
                  content:
                    '{"mode":"action","operation":"new","replyMode":"translation","question":""}',
                },
              },
            ],
          }),
      },
    ),
    /Invalid turn review/,
  );
});

test("completion contracts carry expectations only, never success claims or speech authority", async () => {
  const completion = { kind: "scroll", direction: "down", amount: "one" };
  const run = (value) =>
    review(
      route,
      "正文稍稍往上带一点",
      {},
      {
        request: async () =>
          Response.json({
            choices: [{ message: { content: JSON.stringify(value) } }],
          }),
      },
    );
  assert.deepEqual(
    await run({ mode: "action", operation: "new", question: "", completion }),
    { mode: "action", operation: "new", completion },
  );
  for (const value of [
    { mode: "answer", question: "", completion },
    { mode: "action", question: "", completion: { ...completion, done: true } },
    {
      mode: "action",
      question: "",
      completion: { ...completion, amount: "12" },
    },
    {
      mode: "action",
      question: "",
      completion: { ...completion, direction: "any" },
    },
  ])
    await assert.rejects(run(value), /Invalid turn review/);
});

test("mixed scroll/read retains output duty and rejects scroll-only completion without an extra router request", async () => {
  let request;
  const result = await review(
    route,
    "边滑动网页边把这个新闻念完",
    { goal: "往上挪一点", status: "paused" },
    {
      request: async (_, options) => {
        request = JSON.parse(options.body);
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  mode: "action",
                  operation: "new",
                  replyMode: "read-aloud",
                  question: "",
                  completion: {
                    kind: "scroll",
                    direction: "down",
                    amount: "one",
                  },
                }),
              },
            },
          ],
        });
      },
    },
  );
  assert.deepEqual(result, {
    mode: "action",
    operation: "new",
    replyMode: "read-aloud",
  });
  assert.match(
    request.messages[0].content,
    /does NOT resume an unrelated paused scroll goal/,
  );
  assert.match(request.messages[0].content, /moving the page is only a means/);
});
