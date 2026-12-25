const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { WorkScheduler } = require("../app/harness/scheduler");
const {
  startRequest,
  finishRequest,
  chatCompletions,
} = require("../app/model-request");
const route = { base: "https://example.test/v1", model: "fixture" };
const answer = () =>
  Response.json({ choices: [{ message: { content: "ok" } }] });
const options = (scheduler, extra = {}) => ({
  scheduler,
  messages: [{ role: "user", content: "hello" }],
  request: async () => answer(),
  ...extra,
});

test("HTTP headers do not release the slot while its SSE body is still active", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  let source;
  const body = new ReadableStream({ start: (c) => (source = c) });
  const first = chatCompletions(
    route,
    options(s, {
      request: async () =>
        new Response(body, {
          headers: { "Content-Type": "text/event-stream" },
        }),
    }),
  );
  await tick();
  let dispatched = 0;
  const second = chatCompletions(
    route,
    options(s, {
      request: async () => {
        dispatched++;
        return answer();
      },
    }),
  );
  await tick();
  assert.equal(dispatched, 0);
  assert.equal(s.snapshot().queued, 1);
  source.enqueue(
    Buffer.from(
      'data: {"choices":[{"index":0,"delta":{"content":"done"},"finish_reason":"stop"}]}\n\n',
    ),
  );
  assert.equal((await first).message.content, "done");
  assert.equal((await second).message.content, "ok");
  assert.equal(dispatched, 1);
  assert.equal(s.snapshot().active, 0);
});

test("preempted noncooperative HTTP cannot publish a late response", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const late = Promise.withResolvers();
  let backgroundSignal;
  let cancelledBody = 0;
  const seen = [];
  const background = chatCompletions(
    route,
    options(s, {
      profile: "prefill",
      request: (_url, { signal }) => {
        backgroundSignal = signal;
        return late.promise;
      },
      onText: (text) => seen.push(text),
    }),
  );
  const rejected = assert.rejects(background, { name: "AbortError" });
  await tick();
  const foreground = await chatCompletions(route, options(s));
  await rejected;
  assert.equal(backgroundSignal.aborted, true);
  assert.equal(foreground.message.content, "ok");
  late.resolve(
    new Response(
      new ReadableStream({
        cancel: () => cancelledBody++,
      }),
    ),
  );
  await tick();
  assert.equal(cancelledBody, 1);
  assert.deepEqual(seen, []);
  assert.equal(s.snapshot().active, 0);
});

test("preempting an open stream cancels its reader and no old tokens escape", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  let cancelledBody = 0;
  const background = chatCompletions(
    route,
    options(s, {
      scheduling: { priority: "P2" },
      request: async () =>
        new Response(
          new ReadableStream({
            cancel: () => cancelledBody++,
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        ),
      onText: () => assert.fail("A cancelled stream published text."),
    }),
  );
  const rejected = assert.rejects(background, { name: "AbortError" });
  await tick();
  await chatCompletions(route, options(s));
  await rejected;
  assert.equal(cancelledBody, 1);
  assert.equal(s.snapshot().active, 0);
});

test("a request cancelled in the queue never reaches the API", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const held = await s.acquire();
  const ctrl = new AbortController();
  const queued = chatCompletions(
    route,
    options(s, {
      signal: ctrl.signal,
      request: () => assert.fail("Cancelled queued request was dispatched."),
    }),
  );
  const rejected = assert.rejects(queued, { name: "AbortError" });
  await tick();
  ctrl.abort();
  await rejected;
  held.release();
  assert.equal(s.snapshot().queued, 0);
});

test("timeouts include queue time, not just time after dispatch", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const held = await s.acquire();
  const keepAlive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(
      chatCompletions(
        route,
        options(s, {
          timeoutMs: 10,
          request: () =>
            assert.fail("Timed-out queued request was dispatched."),
        }),
      ),
      { name: "TimeoutError" },
    );
  } finally {
    clearTimeout(keepAlive);
    held.release();
  }
  assert.equal(s.snapshot().active, 0);
});

test("HTTP rejection, invalid JSON and callbacks all release their lease", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  for (const request of [
    async () => Response.json({}, { status: 429 }),
    async () => new Response("not JSON"),
    async () => {
      throw Error("network broke");
    },
  ]) {
    await assert.rejects(chatCompletions(route, options(s, { request })));
    assert.equal(s.snapshot().active, 0);
  }
  await assert.rejects(
    chatCompletions(
      route,
      options(s, {
        request: async () =>
          new Response(
            'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
            { headers: { "Content-Type": "text/event-stream" } },
          ),
        onText: () => {
          throw Error("renderer failed");
        },
      }),
    ),
    /renderer failed/,
  );
  assert.equal(s.snapshot().active, 0);
  await chatCompletions(route, options(s));
});

test("scheduler metadata is local only and never goes into the model body", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  await chatCompletions(
    route,
    options(s, {
      scheduling: { priority: "P2", key: "camera" },
      request: async (_url, init) => {
        const body = JSON.parse(init.body);
        assert.equal(body.model, "fixture");
        for (const name of ["scheduler", "scheduling", "priority", "key"])
          assert.equal(Object.hasOwn(body, name), false);
        return answer();
      },
    }),
  );
});

test("alternate response readers explicitly finish and release only once", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const opened = await startRequest({
    scheduler: s,
    url: route.base,
    body: {},
    request: async () => answer(),
  });
  assert.equal(s.snapshot().active, 1);
  await opened.response.json();
  finishRequest(opened.response);
  finishRequest(opened.response);
  assert.equal(s.snapshot().active, 0);
});

test("a noncooperative JSON reader cannot hold a cancelled call open", async () => {
  const s = new WorkScheduler({ capacity: 1 });
  const late = Promise.withResolvers();
  const background = chatCompletions(
    route,
    options(s, {
      profile: "prefill",
      request: async () => {
        const response = answer();
        response.json = () => late.promise;
        return response;
      },
    }),
  );
  const rejected = assert.rejects(background, { name: "AbortError" });
  await tick();
  await chatCompletions(route, options(s));
  await rejected;
  late.resolve({ choices: [{ message: { content: "obsolete" } }] });
  await tick();
  assert.equal(s.snapshot().active, 0);
});
