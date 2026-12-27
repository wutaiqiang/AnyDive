const test = require("node:test");
const assert = require("node:assert/strict");
const { locateObject, fullBox } = require("../app/locate-object");
const { asrPhonetics } = require("../app/asr-phonetics");
const route = {
  host: "fixture",
  base: "https://example.test/v1",
  model: "fixture",
  key: "fixture",
};
const response = (patch = {}) =>
  Response.json({
    choices: [
      {
        message: {
          role: "assistant",
          content: JSON.stringify({
            found: true,
            ambiguous: false,
            confidence: 0.95,
            box: [300, 300, 200, 100],
            label: "海蓝科技",
            ...patch,
          }),
        },
      },
    ],
  });

function native() {
  const image = (width, height) => ({
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    crop: (r) => image(r.width, r.height),
    resize: (r) => image(r.width, r.height),
    toBitmap: () => Buffer.alloc(width * height * 4, 100),
    toJPEG: () => Buffer.from("jpeg"),
  });
  return {
    createFromDataURL: () => image(1440, 900),
    createFromBitmap: (_, s) => image(s.width, s.height),
  };
}

test("the independent marker sees original wording and pronunciation aid, not a hard-coded replacement", async () => {
  let body;
  const text = "圈出海兰科技的新闻";
  const result = await locateObject(
    route,
    "data:image/jpeg;base64,YQ==",
    "海兰科技的新闻",
    {
      latestRequest: text,
      speechPhonetics: asrPhonetics(text, () => ["hai", "lan", "ke", "ji"]),
      request: async (_, options) => {
        body = JSON.parse(options.body);
        return response();
      },
    },
  );
  const context = JSON.parse(body.messages[1].content[0].text);
  assert.equal(context.latestRequest, text);
  assert.equal(context.target, "海兰科技的新闻");
  assert.deepEqual(context.speechPhonetics.search, [
    "hailankeji",
    "hai lan ke ji",
  ]);
  assert.match(body.messages[0].content, /one visible candidate/);
  assert.match(body.messages[0].content, /Explicit spelling/);
  assert.equal(result.label, "海蓝科技");
  assert(!body.tools);
});

test("refinement uses the same image and maps canonical crop units back exactly once", async () => {
  const posts = [];
  const result = await locateObject(
    route,
    "data:image/jpeg;base64,YQ==",
    "目标新闻",
    {
      latestRequest: "圈出目标新闻",
      refine: true,
      nativeImage: native(),
      request: async (_, options) => {
        const b = JSON.parse(options.body);
        posts.push(b);
        if (posts.length === 1) return response();
        const viewport = JSON.parse(
          b.messages[1].content[0].text,
        ).contentViewport;
        return response({
          box: [viewport[0] + 100, viewport[1] + 50, 200, 100],
        });
      },
    },
  );
  assert.equal(posts.length, 2);
  assert.match(posts[1].messages[0].content, /1000x1000 detail canvas/);
  const viewport = JSON.parse(
    posts[1].messages[1].content[0].text,
  ).contentViewport;
  const expected = fullBox([viewport[0] + 100, viewport[1] + 50, 200, 100], {
    viewport,
    region: { x: 240, y: 260, w: 320, h: 180 },
  });
  assert.deepEqual(result.box, expected);
  // Canonical blank margins cannot be accepted as an object.
  assert.equal(
    fullBox([100, 10, 100, 20], {
      viewport: [0, 200, 1000, 600],
      region: { x: 200, y: 300, w: 400, h: 300 },
    }),
    null,
  );
});

test("missing/ambiguous detail cannot fall back to an imprecise full-screen box", async () => {
  let n = 0;
  const result = await locateObject(
    route,
    "data:image/jpeg;base64,YQ==",
    "某条新闻",
    {
      refine: true,
      nativeImage: native(),
      request: async () =>
        response(
          ++n === 1
            ? {}
            : { found: false, ambiguous: true, confidence: 0, box: null },
        ),
    },
  );
  assert.equal(result, null);
  assert.equal(n, 2);
});

test("cancelled old marker cannot launch a refinement read", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    locateObject(route, "data:image/jpeg;base64,YQ==", "某条新闻", {
      signal: controller.signal,
      refine: true,
      nativeImage: native(),
      request: async () => {
        calls++;
        controller.abort();
        return response();
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
});

test("recorded corner-shaped box gets one same-frame semantic repair, never an inferred conversion", async () => {
  const posts = [],
    receipts = [];
  const image = "data:image/jpeg;base64,YQ==";
  const result = await locateObject(route, image, "充电宝上的容量字样", {
    latestRequest: "标记一下容量的位置",
    report: (receipt) => receipts.push(receipt),
    request: async (_, options) => {
      const body = JSON.parse(options.body);
      posts.push(body);
      return response({
        box:
          posts.length === 1
            ? [381, 580, 424, 642]
            : { x: 381, y: 580, width: 43, height: 62 },
      });
    },
  });
  assert.equal(posts.length, 2);
  assert.deepEqual(result.box, [381, 580, 43, 62]);
  assert.equal(
    posts[0].messages[1].content[1].image_url.url,
    posts[1].messages[1].content[1].image_url.url,
  );
  assert.equal(
    JSON.parse(posts[1].messages[1].content[0].text).formatRepair,
    "invalid-box",
  );
  assert.equal(receipts.filter((r) => r.state === "retry").length, 1);
});
test("invalid named boxes and repeated invalid responses stop; genuine absence is never retried", async () => {
  for (const bad of [
    { box: [360, 548, 430, 590] },
    { box: { x: 360, y: 548, right: 430, bottom: 590 } },
    { found: false, ambiguous: true, confidence: 0, box: null },
  ]) {
    let calls = 0;
    const result = await locateObject(
      route,
      "data:image/jpeg;base64,YQ==",
      "充电宝",
      {
        request: async () => {
          calls++;
          return response(bad);
        },
      },
    );
    assert.equal(result, null);
    assert.equal(calls, bad.found === false ? 1 : 2);
  }
});
test("superseded malformed result cannot launch a format-repair request", async () => {
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    locateObject(route, "data:image/jpeg;base64,YQ==", "充电宝", {
      signal: controller.signal,
      request: async () => {
        calls++;
        controller.abort();
        return response({ box: [381, 580, 424, 642] });
      },
    }),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
});

test("camera localization interprets user viewpoint but returns untouched raw-frame boxes; desktop stays unmirrored", async () => {
  const {
    cameraOrientation,
    instructions,
  } = require("../app/camera-orientation");
  for (const source of ["camera", "screen"]) {
    let body;
    const image = "data:image/jpeg;base64,YQ==";
    const result = await locateObject(route, image, "左边的笔", {
      source,
      cameraOrientation: cameraOrientation(true),
      latestRequest: "圈出画面左边的笔",
      request: async (_, options) => {
        body = JSON.parse(options.body);
        return response({ box: [700, 100, 100, 200] });
      },
    });
    assert.deepEqual(
      result.box,
      [700, 100, 100, 200],
      "no coordinate flip in model/locator layer",
    );
    assert.equal(body.messages[1].content[1].image_url.url, image);
    const sent = JSON.parse(body.messages[1].content[0].text);
    assert.equal(sent.source, source);
    assert.equal(
      body.messages[0].content.includes(instructions),
      source === "camera",
    );
    assert.equal(
      sent.cameraOrientation?.previewMirrored,
      source === "camera" ? true : undefined,
    );
  }
});
