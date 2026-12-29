const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ActionAttention,
  detailImage,
  groundingAttentionRegion,
} = require("../app/pilot/action-attention");
const { review } = require("../app/pilot/step-review");
const target = {
  x: 900,
  y: 950,
  box: [880, 930, 920, 970],
  role: "action",
  source: "zoom",
};
const frame = { frame: 1, displayId: 9, lane: "screen", app: "Editor" };
const ticket = { fresh: true, pending: { row: { id: 3 } } };
test("grounding reuses only the same-frame same-surface attention, never old target pixels", () => {
  const loop = armed();
  const after = { ...frame, frame: 2 };
  const window = loop.forStep(ticket, after, 2, "same");
  assert.deepEqual(
    groundingAttentionRegion(window, after, 2, "same", target),
    window.region,
  );
  for (const [input, revision, page, point] of [
    [{ ...after, frame: 3 }, 2, "same", target],
    [{ ...after, displayId: 10 }, 2, "same", target],
    [{ ...after, app: "Browser" }, 2, "same", target],
    [{ ...after, lane: "camera" }, 2, "same", target],
    [after, 3, "same", target],
    [after, 2, "different page", target],
    [after, 2, "same", { x: 20, y: 20 }],
  ])
    assert.equal(
      groundingAttentionRegion(window, input, revision, page, point),
      undefined,
    );
});
function armed(clock) {
  const loop = new ActionAttention({ clock });
  assert(
    loop.arm({ stepId: 3, target, frame, displayRevision: 2, page: "same" }),
  );
  return loop;
}
test("attention adds target surroundings and stays inside the source, not the cursor", () => {
  const loop = armed();
  const detail = loop.forStep(
    ticket,
    { ...frame, frame: 2, cursor: [0, 0] },
    2,
    "same",
  );
  assert(detail);
  assert(detail.region.x + detail.region.w <= 1000);
  assert(detail.region.y + detail.region.h <= 1000);
  assert(detail.region.w >= 320 && detail.region.h >= 240);
  assert.match(detail.policy, /NOT proof/);
  loop.clear("verified");
  assert.equal(loop.forStep(ticket, { ...frame, frame: 3 }, 2, "same"), null);
});
test("surface changes, stale evidence, another step and expiration zoom out", () => {
  for (const [changed, revision, page, input] of [
    [{ displayId: 10 }, 2, "same", ticket],
    [{ app: "Mail" }, 2, "same", ticket],
    [{ lane: "camera" }, 2, "same", ticket],
    [{}, 3, "same", ticket],
    [{}, 2, "new", ticket],
    [{}, 2, "same", { ...ticket, fresh: false }],
    [{}, 2, "same", { fresh: true, pending: { row: { id: 4 } } }],
  ]) {
    const loop = armed();
    assert.equal(
      loop.forStep(input, { ...frame, frame: 2, ...changed }, revision, page),
      null,
    );
    assert.equal(loop.focus, null);
  }
  let now = 0;
  const loop = armed(() => now);
  now = 10001;
  assert.equal(loop.forStep(ticket, { ...frame, frame: 2 }, 2, "same"), null);
});
test("guessed targets, navigation and broad containers do not establish attention", () => {
  for (const change of [
    { source: "planner" },
    { role: "navigation" },
    { box: [0, 0, 900, 980] },
    { box: [0, 0, 30, 30] },
  ]) {
    const loop = new ActionAttention();
    assert.equal(
      loop.arm({
        stepId: 3,
        target: { ...target, ...change },
        frame,
        displayRevision: 2,
      }),
      false,
    );
  }
});
test("fractional target extents at every edge still yield an integer in-bounds window", () => {
  for (const box of [
    [869.8, 859.8, 1000, 1000],
    [0, 0, 130.2, 140.2],
    [0, 859.8, 130.2, 1000],
  ]) {
    const loop = new ActionAttention();
    assert(
      loop.arm({
        stepId: 3,
        frame,
        target: {
          ...target,
          x: (box[0] + box[2]) / 2,
          y: (box[1] + box[3]) / 2,
          box,
        },
      }),
    );
    const detail = loop.forStep(ticket, { ...frame, frame: 2 });
    assert(detail);
    assert(Object.values(detail.region).every(Number.isSafeInteger));
    assert(detail.region.x + detail.region.w <= 1000);
    assert(detail.region.y + detail.region.h <= 1000);
  }
  assert.equal(
    armed().forStep(ticket, { ...frame, frame: NaN }, 2, "same"),
    null,
  );
  assert.equal(armed().forStep(ticket, frame, 2, "same"), null);
});
test("invalid crop regions cannot reach the native decoder", () => {
  for (const region of [
    undefined,
    {},
    { x: -1, y: 0, w: 10, h: 10 },
    { x: 999, y: 0, w: 2, h: 10 },
    { x: 0, y: 0, w: NaN, h: 10 },
  ])
    assert.equal(
      detailImage("AFTER", region, {
        createFromDataURL: () => assert.fail("Invalid region"),
      }),
      null,
    );
});
test("detail is cropped locally from exact AFTER and never acquires another screenshot", () => {
  let received, cropBox, resized;
  const crop = {
    resize: (options) => {
      resized = options;
      return crop;
    },
    toJPEG: () => Buffer.from("pixels"),
  };
  const native = {
    createFromDataURL: (image) => {
      received = image;
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 2000, height: 1200 }),
        crop: (box) => {
          cropBox = box;
          return crop;
        },
      };
    },
  };
  const detail = detailImage(
    "the-fresh-after",
    { x: 100, y: 200, w: 400, h: 300 },
    native,
  );
  assert.equal(received, "the-fresh-after");
  assert.deepEqual(cropBox, { x: 200, y: 240, width: 800, height: 360 });
  assert.deepEqual(resized, { width: 640 });
  assert.match(detail.image, /^data:image\/jpeg;base64,/);
  assert.equal(
    detailImage(
      "x",
      {},
      {
        createFromDataURL: () => {
          throw Error("decoder unavailable");
        },
      },
    ),
    null,
  );
});
test("step review keeps full AFTER and ignores detail from another frame/step", async () => {
  for (const change of [
    {},
    { frame: 1 },
    { stepId: 4 },
    { frame: undefined, stepId: undefined },
  ]) {
    const correct = !Object.keys(change).length;
    let body;
    await review(
      { host: "ollama", base: "http://localhost:11434/v1", model: "fixture" },
      {
        step: { id: 3, observedFrame: 2 },
        before: "BEFORE",
        after: "AFTER",
        attention: {
          frame: 2,
          stepId: 3,
          image: "DETAIL",
          region: { x: 100, y: 200, w: 300, h: 240 },
          ...change,
        },
        transport: async (_, options) => {
          body = JSON.parse(options.body);
          return Response.json({
            choices: [
              {
                message: {
                  content:
                    '{"outcome":"uncertain","evidence":"A different dialog is visible"}',
                },
              },
            ],
          });
        },
      },
    );
    const images = body.messages[1].content
      .filter((p) => p.type === "image_url")
      .map((p) => p.image_url.url);
    assert.deepEqual(
      images,
      correct ? ["BEFORE", "AFTER", "DETAIL"] : ["BEFORE", "AFTER"],
    );
    if (correct)
      assert.match(
        body.messages[0].content,
        /different page, recipient, modal or focus/,
      );
  }
});
