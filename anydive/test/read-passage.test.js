const test = require("node:test");
const assert = require("node:assert/strict");
const { ReadingLane, intent, tool } = require("../app/read-passage-tool");

function fixture(deliver = async () => ({ spoken: false })) {
  const memory = {},
    controller = new AbortController();
  const lane = new ReadingLane({
    memory,
    deliver,
    signal: controller.signal,
    check() {},
  });
  return { lane, memory, controller };
}

test("reading output has a bounded current-frame schema and no input/settings authority", () => {
  assert.equal(tool.name, "read_passage");
  assert.deepEqual(intent({ frame: 3, text: " 正文。 " }), {
    frame: 3,
    text: "正文。",
  });
  for (const value of [
    null,
    {},
    { frame: 0, text: "a" },
    { frame: 1, text: "x".repeat(1501) },
    { frame: 1, text: "a", commands: "click 1,1" },
  ])
    assert.throws(() => intent(value), /reading passage/);
});

test("mouth remains pending while the next eye/hand can run; a second passage and finalization wait for delivery", async () => {
  const one = Promise.withResolvers();
  const played = [];
  const { lane } = fixture(async (text) => {
    played.push(text);
    if (played.length === 1) await one.promise;
    return { spoken: true };
  });
  await lane.submit({ frame: 1, text: "第一段。" }, 1);
  assert.equal(lane.context().passages[0].state, "queued");
  const snapshot = lane.context();
  let admitted = false;
  const second = lane
    .submit({ frame: 2, text: "第二段。" }, 2)
    .then(() => (admitted = true));
  await new Promise(setImmediate);
  assert.equal(admitted, false);
  assert.deepEqual(played, ["第一段。"]);
  one.resolve();
  await second;
  await lane.drain();
  assert.deepEqual(played, ["第一段。", "第二段。"]);
  assert(
    lane
      .context()
      .passages.every(
        (row) => row.state === "delivered" && row.channel === "speech",
      ),
  );
  assert.equal(
    snapshot.passages[0].state,
    "queued",
    "published snapshots are immutable",
  );
});

test("text-only delivery stays available and completed passages cannot loop", async () => {
  const { lane } = fixture();
  await lane.submit({ frame: 1, text: "第一段正文。" }, 1);
  await lane.drain();
  assert.equal(lane.context().passages[0].channel, "text");
  await assert.rejects(
    lane.submit({ frame: 1, text: "其他" }, 2),
    /current frame/,
  );
  await assert.rejects(
    lane.submit({ frame: 2, text: "第一段 正文。" }, 2),
    /already delivered/,
  );
});

test("late audio completion after interruption cannot certify delivered text", async () => {
  const done = Promise.withResolvers();
  const { lane, controller } = fixture(() => done.promise);
  await lane.submit({ frame: 1, text: "未播完的正文。" }, 1);
  controller.abort(new DOMException("new owner turn", "AbortError"));
  done.resolve({ spoken: true });
  await assert.rejects(lane.drain(), /new owner turn/);
  assert.equal(lane.context().passages[0].state, "interrupted");
});

test("playback failure is retained, bounded history never implies full-article coverage", async () => {
  const { lane } = fixture(async () => {
    throw Error("speaker failed");
  });
  await lane.submit({ frame: 1, text: "正文" }, 1);
  await assert.rejects(lane.drain(), /speaker failed/);
  assert.equal(lane.context().passages[0].state, "interrupted");
  const next = fixture();
  for (let i = 0; i < 12; i++) {
    await next.lane.submit(
      { frame: i + 1, text: i + "段" + "字".repeat(1000) },
      i + 1,
    );
    await next.lane.drain();
  }
  assert(
    next.memory.outputJournal.rows.reduce((n, r) => n + r.text.length, 0) <=
      6000,
  );
});

test("actual DeepSeek and Qwen chat adapters carry an admitted intermediate output, not a desktop action", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  const { Transport } = require("../app/pilot/transport");
  const { embeddedCall } = require("../app/pilot/embedded");
  const value = { frame: 1, text: "Source text." };
  const wrapped = JSON.stringify({ name: "read_passage", parameters: value });
  assert.equal(embeddedCall(wrapped).name, "read_passage");
  for (const host of ["direct", "qwen"]) {
    for (const embedded of [false, true]) {
      let body;
      const wire = new DeepSeekTransport(
        "fixture",
        async (_, init) => {
          body = JSON.parse(init.body);
          return Response.json({
            choices: [
              {
                finish_reason: embedded ? "stop" : "tool_calls",
                message: embedded
                  ? { content: wrapped }
                  : {
                      tool_calls: [
                        {
                          id: "read-1",
                          type: "function",
                          function: {
                            name: "read_passage",
                            arguments: JSON.stringify(value),
                          },
                        },
                      ],
                    },
              },
            ],
          });
        },
        false,
        undefined,
        { host, base: "https://example.test/v1", model: "fixture" },
      );
      try {
        const result = await wire.send(
          { allowReadPassage: true, instructions: "read" },
          [],
          () => [],
          new AbortController().signal,
          {},
        );
        assert(body.tools.some((t) => t.function.name === "read_passage"));
        assert.equal(body.allowReadPassage, undefined);
        assert.equal(result.output[0].name, "read_passage");
        assert.deepEqual(JSON.parse(result.output[0].arguments), value);
        await assert.rejects(
          wire.send(
            { instructions: "ordinary" },
            [],
            () => [],
            new AbortController().signal,
            {},
          ),
        );
      } finally {
        wire.close();
      }
    }
  }
  const responses = new Transport("fixture");
  try {
    const options = responses.requestOptions({ allowReadPassage: true });
    assert(options.tools.some((t) => t.name === "read_passage"));
    assert.equal(options.allowReadPassage, undefined);
    assert(
      !responses
        .requestOptions({})
        .tools.some((t) => t.name === "read_passage"),
    );
    assert.equal(
      responses.requestOptions({ allowReadPassage: true, tool_choice: "none" })
        .tools,
      undefined,
    );
  } finally {
    responses.close();
  }
});

test("a rejected duplicate can be corrected without poisoning the persistent output lane", async () => {
  const { lane } = fixture();
  await lane.submit({ frame: 1, text: "第一段。" }, 1);
  await lane.drain();
  await assert.rejects(
    lane.submit({ frame: 2, text: "第一段。" }, 2),
    /already delivered/,
  );
  await lane.submit({ frame: 2, text: "第二段。" }, 2);
  await lane.drain();
  assert.equal(lane.rows.length, 2);
  assert(lane.rows.every((r) => r.state === "delivered"));
});
