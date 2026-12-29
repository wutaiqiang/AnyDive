const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  layout,
  gridForSize,
  gridForRoutes,
  normalizeRoutes,
  zoomRegion,
  groundRefine,
  localToGlobal,
  parsePoint,
  commandContext,
  fuse,
  groundScreenshot,
  createCropAsk,
} = require("../app/pilot/grounding");

test("crop layout covers the display with overlap and stays in normalized bounds", () => {
  for (const count of [2, 3]) {
    const regions = layout(count, count, 0.2);
    assert.equal(regions.length, count * count);
    for (const region of regions) {
      assert(Number.isInteger(region.x + region.y + region.w + region.h));
      assert(region.x >= 0 && region.y >= 0);
      assert(region.x + region.w <= 1000);
      assert(region.y + region.h <= 1000);
      assert(region.w > 0 && region.h > 0);
    }
    assert.equal(regions[0].x, 0);
    assert.equal(regions[0].y, 0);
    assert.equal(regions.at(-1).x + regions.at(-1).w, 1000);
    assert.equal(regions.at(-1).y + regions.at(-1).h, 1000);
    assert(regions[0].x + regions[0].w > regions[1].x);
  }
});

test("grid size follows the captured resolution and caps total routes", () => {
  assert.deepEqual(gridForSize(1920, 1080), { columns: 2, rows: 2, crops: 4 });
  assert.deepEqual(gridForSize(2560, 1440), { columns: 3, rows: 2, crops: 6 });
  assert.deepEqual(gridForSize(3840, 2160), { columns: 4, rows: 2, crops: 8 });
  const large = gridForSize(5120, 2880);
  assert.equal(large.crops, 9);
  for (const [width, height] of [
    [1920, 1080],
    [2560, 1440],
    [3840, 2160],
    [5120, 2880],
  ]) {
    const grid = gridForSize(width, height);
    const regions = layout(grid.columns, grid.rows, 0.2);
    assert.equal(regions.length, grid.crops);
    assert(
      regions.every(
        (region) =>
          region.x >= 0 &&
          region.y >= 0 &&
          region.x + region.w <= 1000 &&
          region.y + region.h <= 1000,
      ),
    );
  }
});

test("the routes setting picks a fixed crop grid and auto keeps resolution scaling", () => {
  assert.deepEqual(gridForRoutes("1", 1920, 1080), {
    columns: 1,
    rows: 1,
    crops: 1,
  });
  assert.deepEqual(gridForRoutes("2", 1920, 1080), {
    columns: 2,
    rows: 1,
    crops: 2,
  });
  assert.deepEqual(gridForRoutes("2", 1080, 1920), {
    columns: 1,
    rows: 2,
    crops: 2,
  });
  assert.deepEqual(gridForRoutes("4", 1920, 1080), {
    columns: 2,
    rows: 2,
    crops: 4,
  });
  assert.deepEqual(gridForRoutes("6", 1920, 1080), {
    columns: 3,
    rows: 2,
    crops: 6,
  });
  assert.deepEqual(gridForRoutes("9", 1920, 1080), {
    columns: 3,
    rows: 3,
    crops: 9,
  });
  assert.deepEqual(gridForRoutes("auto", 2560, 1440), gridForSize(2560, 1440));
  assert.equal(normalizeRoutes("refine"), "refine");
  assert.equal(normalizeRoutes("auto"), "auto");
  assert.equal(normalizeRoutes("off"), "off");
  assert.equal(normalizeRoutes("6"), "6");
  assert.equal(normalizeRoutes("3"), "refine");
  assert.equal(normalizeRoutes(undefined), "refine");
});

test("coarse-to-fine zooms around the planner point and clamps at screen edges", () => {
  assert.deepEqual(zoomRegion({ x: 500, y: 500 }, 400), {
    x: 300,
    y: 300,
    w: 400,
    h: 400,
  });
  assert.deepEqual(zoomRegion({ x: 10, y: 990 }, 400), {
    x: 0,
    y: 600,
    w: 400,
    h: 400,
  });
});

test("coarse-to-fine refine reads one zoom crop and keeps the planner on a miss", async () => {
  const regions = [];
  const run = async (reply) =>
    groundRefine({
      image: "frame",
      goal: "click save",
      commands: "click 500,500",
      fallback: { x: 500, y: 500 },
      crop: (_image, region) => {
        regions.push(region);
        return "zoom";
      },
      ask: async ({ crop, index, total }) => {
        assert.equal(crop, "zoom");
        assert.equal(index, 1);
        assert.equal(total, 1);
        return reply;
      },
    });
  const hit = await run('{"found":true,"x":250,"y":250,"confidence":0.9}');
  assert.equal(hit.source, "zoom");
  assert.deepEqual([hit.x, hit.y], [400, 400]);
  assert.equal(hit.cropCount, 1);
  assert.deepEqual(regions[0], { x: 300, y: 300, w: 400, h: 400 });

  const miss = await run('{"found":false}');
  assert.equal(miss.source, "planner");
  assert.deepEqual([miss.x, miss.y], [500, 500]);
  assert.equal(miss.none, 1);

  const invalid = await run("not json");
  assert.equal(invalid.source, "planner");
  assert.equal(invalid.invalid, 1);

  const unsure = await run('{"found":true,"x":250,"y":250,"confidence":0.2}');
  assert.equal(unsure.source, "planner");
  assert.equal(unsure.found, 1);

  const failed = await groundRefine({
    image: "frame",
    goal: "click save",
    commands: "click 500,500",
    fallback: { x: 500, y: 500 },
    crop: () => "zoom",
    ask: async () => {
      throw Error("network");
    },
  });
  assert.equal(failed.source, "planner");
  assert.deepEqual([failed.x, failed.y], [500, 500]);
  assert.equal(failed.failed, 1);
  assert.equal(failed.crops[0].state, "error");
});

test("coarse-to-fine rejects crop-edge guesses and large jumps", async () => {
  const run = (fallback, reply, extra = {}) =>
    groundRefine({
      image: "frame",
      goal: "click search",
      commands: "click 380,440",
      fallback,
      crop: () => "zoom",
      ask: async () => reply,
      ...extra,
    });

  const shifted = await run(
    { x: 380, y: 440 },
    '{"found":true,"x":450,"y":200,"confidence":0.95}',
  );
  assert.equal(shifted.source, "zoom");
  assert.deepEqual([shifted.x, shifted.y], [360, 320]);

  // The model missed the crop and picked a point on its top edge. Keep the
  // planner instead of clicking an unrelated control.
  const edge = await run(
    { x: 366, y: 302 },
    '{"found":true,"x":835,"y":47,"confidence":0.95}',
    { maxShift: 300 },
  );
  assert.equal(edge.source, "planner");
  assert.deepEqual([edge.x, edge.y], [366, 302]);
  assert.equal(edge.crops[0].detail, "crop-edge");

  const far = await run(
    { x: 500, y: 500 },
    '{"found":true,"x":250,"y":250,"confidence":0.95}',
    { size: 200, maxShift: 30 },
  );
  assert.equal(far.source, "planner");
  assert.equal(far.crops[0].detail, "far-from-planner");
});

test("a single route may refine nearby but cannot override a distant planner point", async () => {
  const fallback = { x: 420, y: 610 };
  const run = (reply) =>
    groundScreenshot({
      image: "frame",
      goal: "click save",
      commands: "click 500,500",
      fallback,
      columns: 1,
      rows: 1,
      crop: () => "whole",
      ask: async () => reply,
    });
  const missing = await run('{"found":false}');
  assert.equal(missing.source, "planner");
  assert.deepEqual([missing.x, missing.y], [420, 610]);
  assert.equal(missing.cropCount, 1);
  const unsure = await run('{"found":true,"x":100,"y":200,"confidence":0.4}');
  assert.equal(unsure.source, "planner");
  assert.deepEqual([unsure.x, unsure.y], [420, 610]);
  const sure = await run('{"found":true,"x":100,"y":200,"confidence":0.9}');
  assert.equal(sure.source, "planner");
  assert.equal(sure.rejection, "uncorroborated-shift");
  assert.deepEqual([sure.x, sure.y], [420, 610]);
  const nearby = await run('{"found":true,"x":430,"y":610,"confidence":0.9}');
  assert.equal(nearby.source, "refined");
  assert.deepEqual([nearby.x, nearby.y], [430, 610]);
  const borderline = await run(
    '{"found":true,"x":100,"y":200,"confidence":0.75}',
  );
  assert.equal(borderline.source, "planner");
  assert.deepEqual([borderline.x, borderline.y], [420, 610]);
});

test("local crop coordinates map back to the full display", () => {
  assert.deepEqual(
    localToGlobal({ x: 400, y: 500, w: 600, h: 500 }, { x: 500, y: 500 }),
    { x: 700, y: 750 },
  );
  assert.deepEqual(
    parsePoint('{"found":true,"x":250,"y":750,"confidence":0.8}'),
    {
      found: true,
      x: 250,
      y: 750,
      confidence: 0.8,
    },
  );
  assert.deepEqual(parsePoint('{"found":false}'), { found: false });
  assert.deepEqual(parsePoint('```json\n{"none":true}\n```'), {
    found: false,
  });
  assert.deepEqual(parsePoint('Result: {"x":0,"y":1000}'), {
    found: true,
    x: 0,
    y: 1000,
    confidence: 0.5,
  });
  assert.equal(parsePoint('{"x":1001,"y":0}'), null);
  assert.equal(parsePoint("not json"), null);
});

test("grounding context hides typed values and the planner coordinate", () => {
  const context = commandContext('type "secret"\nclick 420,510\npaste "more"');
  assert.deepEqual(context, {
    beforeClick: ['type "[text]"'],
    nextAction: "click",
    afterClick: ["paste"],
    clickPurpose: "edit-field",
  });
  const text = JSON.stringify(context);
  assert.doesNotMatch(text, /secret|420|510|more/);
});

test("fusion trusts a nearby positive while three crops report no target", () => {
  const result = fuse(
    [
      { state: "none" },
      { state: "none" },
      { state: "none" },
      { state: "point", x: 300, y: 400, confidence: 0.9 },
    ],
    { x: 310, y: 405 },
  );
  assert.equal(result.source, "refined");
  assert.deepEqual([result.x, result.y], [300, 400]);
  assert.equal(result.cropCount, 4);
  assert.equal(result.answered, 4);
  assert.equal(result.found, 1);
  assert.equal(result.none, 3);
});

test("fusion clusters agreeing crops without averaging distant outliers", () => {
  const consensus = fuse(
    [
      { state: "point", x: 610, y: 310, confidence: 0.8 },
      { state: "point", x: 620, y: 315, confidence: 0.8 },
      { state: "point", x: 100, y: 100, confidence: 0.9 },
      { state: "none" },
    ],
    { x: 500, y: 500 },
  );
  assert.equal(consensus.source, "consensus");
  assert.equal(consensus.votes, 2);
  assert(consensus.x >= 610 && consensus.x <= 620);
  assert(consensus.y >= 310 && consensus.y <= 315);
  assert(!(consensus.x < 200 || consensus.y < 200));
});

test("fusion refines or falls back when agreement is weak", () => {
  const refined = fuse([{ state: "point", x: 520, y: 505, confidence: 0.7 }], {
    x: 500,
    y: 500,
  });
  assert.equal(refined.source, "refined");
  assert.deepEqual([refined.x, refined.y], [520, 505]);

  const single = fuse([{ state: "point", x: 800, y: 800, confidence: 0.9 }], {
    x: 200,
    y: 200,
  });
  assert.equal(single.source, "planner");
  assert.equal(single.rejection, "uncorroborated-shift");

  const planner = fuse([{ state: "point", x: 800, y: 800, confidence: 0.5 }], {
    x: 200,
    y: 200,
  });
  assert.equal(planner.source, "planner");
  assert.deepEqual([planner.x, planner.y], [200, 200]);

  const ambiguous = fuse(
    [
      { state: "point", x: 100, y: 100, confidence: 0.8 },
      { state: "point", x: 800, y: 800, confidence: 0.8 },
      { state: "none" },
      { state: "none" },
    ],
    { x: 500, y: 500 },
  );
  assert.equal(ambiguous.source, "planner");
});

test("fusion falls back to the planner when every crop reports no target", () => {
  const result = fuse(
    [
      { state: "none" },
      { state: "none" },
      { state: "none" },
      { state: "none" },
    ],
    { x: 420, y: 610 },
  );
  assert.equal(result.source, "planner");
  assert.deepEqual([result.x, result.y], [420, 610]);
  assert.equal(result.none, 4);
  assert.equal(result.answered, 4);
});

test("one surviving route cannot move a left-edge target to the middle of the screen", () => {
  const { verifiedPoint } = require("../app/pilot/grounding");
  for (const others of [
    [{ state: "cancelled" }, { state: "none" }, { state: "cancelled" }],
    [{ state: "none" }, { state: "none" }, { state: "none" }],
  ]) {
    const result = fuse(
      [...others, { state: "point", x: 567, y: 599, confidence: 0.99 }],
      { x: 69, y: 720 },
    );
    assert.equal(verifiedPoint(result), false);
    assert.equal(result.rejection, "uncorroborated-shift");
    assert.deepEqual([result.x, result.y], [69, 720]);
  }
});

test("a nearby planner does not break a tie between incompatible crop votes", () => {
  const { verifiedPoint } = require("../app/pilot/grounding");
  const result = fuse(
    [
      { state: "point", x: 44, y: 741, confidence: 0.93 },
      { state: "point", x: 567, y: 599, confidence: 0.91 },
      { state: "none" },
      { state: "cancelled" },
    ],
    { x: 69, y: 720 },
  );
  assert.equal(verifiedPoint(result), false);
  assert.equal(result.rejection, "ambiguous-votes");
});

test("a lone off-target grid result yields to the already parallel target zoom", async () => {
  const {
    groundWithRecovery,
    verifiedPoint,
  } = require("../app/pilot/grounding");
  const lanes = [];
  const result = await groundWithRecovery({
    image: "same-frame",
    goal: "adjust the volume",
    fallback: { x: 69, y: 720 },
    columns: 2,
    rows: 2,
    crop: () => "crop",
    ask: async ({ total, index, reference }) => {
      lanes.push([total, index]);
      assert.equal(reference, "same-frame");
      if (total === 1)
        return '{"found":true,"x":175,"y":500,"confidence":0.94}';
      return index === 4
        ? '{"found":true,"x":220,"y":279,"confidence":0.99}'
        : '{"found":false}';
    },
  });
  assert.equal(
    lanes.length,
    5,
    "four grid routes and one concurrent zoom, no serial widening",
  );
  assert.equal(verifiedPoint(result), true);
  assert.equal(result.recovery, true);
  assert.deepEqual([result.x, result.y], [70, 720]);
});

test("an uncorroborated grid shift plus missing zoom remains non-executable", async () => {
  const {
    groundWithRecovery,
    verifiedPoint,
  } = require("../app/pilot/grounding");
  const result = await groundWithRecovery({
    image: "same-frame",
    fallback: { x: 69, y: 720 },
    columns: 2,
    rows: 2,
    crop: () => "crop",
    ask: async ({ total, index }) =>
      total === 4 && index === 4
        ? '{"found":true,"x":220,"y":279,"confidence":0.99}'
        : '{"found":false}',
  });
  assert.equal(verifiedPoint(result), false);
  assert.equal(result.rejection, "uncorroborated-shift");
});

test("groundScreenshot runs crops concurrently and maps a local point to the full screen", async () => {
  let calls = 0;
  const result = await groundScreenshot({
    image: "frame",
    goal: "click the save button",
    commands: 'type "draft"\nclick 500,500',
    fallback: { x: 710, y: 610 },
    columns: 2,
    rows: 2,
    crop: (_image, region) =>
      "crop:" + [region.x, region.y, region.w, region.h].join(","),
    ask: async ({ crop, index }) => {
      calls++;
      assert.match(crop, /^crop:/);
      return index === 4
        ? '{"found":true,"x":460,"y":281,"confidence":0.9}'
        : '{"found":false}';
    },
  });
  assert.equal(calls, 4);
  assert.equal(result.source, "refined");
  assert.equal(result.x, 700);
  assert.equal(result.y, 600);
  assert.equal(result.cropCount, 4);
  assert.equal(result.answered, 4);
  assert.equal(result.found, 1);
  assert.equal(result.none, 3);
  assert.equal(result.crops.length, 4);
});

test("groundScreenshot stops at quorum once a positive answer is stored", async () => {
  let slowAborted = false;
  const result = await groundScreenshot({
    image: "frame",
    goal: "click the save button",
    commands: "click 500,500",
    fallback: { x: 100, y: 100 },
    columns: 2,
    rows: 2,
    quorum: 0.75,
    crop: () => "crop",
    ask: async ({ index, signal }) => {
      if (index === 1) return '{"found":true,"x":899,"y":899,"confidence":0.8}';
      if (index === 2) return '{"found":true,"x":101,"y":899,"confidence":0.8}';
      if (index === 3) return '{"found":false}';
      return new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            slowAborted = true;
            reject(Error("aborted"));
          },
          { once: true },
        );
      });
    },
  });
  assert(slowAborted);
  assert.equal(result.source, "consensus");
  assert.deepEqual([result.x, result.y], [500, 500]);
  assert.equal(result.cropCount, 4);
  assert.equal(result.settled, 3);
  assert.equal(result.answered, 3);
  assert.equal(result.crops.length, 3);
});

test("groundScreenshot waits for the last crop while every returned crop says none", async () => {
  const result = await groundScreenshot({
    image: "frame",
    goal: "click the save button",
    commands: "click 500,500",
    fallback: { x: 710, y: 610 },
    columns: 2,
    rows: 2,
    graceMs: 200,
    crop: () => "crop",
    ask: async ({ index }) => {
      if (index < 4) return '{"found":false}';
      await new Promise((resolve) => setTimeout(resolve, 20));
      return '{"found":true,"x":460,"y":281,"confidence":0.9}';
    },
  });
  assert.equal(result.source, "refined");
  assert.deepEqual([result.x, result.y], [700, 600]);
  assert.equal(result.cropCount, 4);
  assert.equal(result.answered, 4);
  assert.equal(result.none, 3);
});

test("groundScreenshot gives up after the grace window when every returned crop says none", async () => {
  let slowAborted = false;
  const result = await groundScreenshot({
    image: "frame",
    goal: "click the save button",
    commands: "click 500,500",
    fallback: { x: 100, y: 100 },
    columns: 2,
    rows: 2,
    quorum: 0.75,
    graceMs: 20,
    crop: () => "crop",
    ask: async ({ index, signal }) => {
      if (index < 4) return '{"found":false}';
      return new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            slowAborted = true;
            reject(Error("aborted"));
          },
          { once: true },
        );
      });
    },
  });
  assert(slowAborted);
  assert.equal(result.source, "planner");
  assert.deepEqual([result.x, result.y], [100, 100]);
  assert.equal(result.cropCount, 4);
  assert.equal(result.settled, 3);
  assert.equal(result.answered, 3);
  assert.equal(result.none, 3);
});

test("groundScreenshot bounds the total wait when crops stall below quorum", async () => {
  let slowAborted = false;
  const started = performance.now();
  const result = await groundScreenshot({
    image: "frame",
    goal: "click the save button",
    commands: "click 500,500",
    fallback: { x: 260, y: 160 },
    columns: 2,
    rows: 2,
    deadlineMs: 30,
    crop: () => "crop",
    ask: async ({ index, signal }) => {
      if (index === 1) return '{"found":true,"x":460,"y":281,"confidence":0.9}';
      return new Promise((_, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            slowAborted = true;
            reject(Error("aborted"));
          },
          { once: true },
        );
      });
    },
  });
  assert(slowAborted);
  assert(performance.now() - started < 2000);
  assert.equal(result.source, "refined");
  assert.deepEqual([result.x, result.y], [256, 156]);
  assert.equal(result.settled, 4);
  assert.equal(result.answered, 1);
  assert.equal(result.failed, 3);
  assert.equal(result.cropCount, 4);
  assert.equal(result.crops.length, 4);
});

test("crop requests send only local coordinates and the cropped image", async () => {
  const ask = createCropAsk(
    {
      base: "https://example.test/v1",
      model: "vision",
      host: "gateway",
      key: "k",
    },
    {
      request: async (url, init) => {
        assert.equal(url, "https://example.test/v1/chat/completions");
        const body = JSON.parse(init.body);
        assert.equal(body.stream, false);
        assert.match(body.messages[0].content, /normalized_1000/);
        assert(
          body.messages[0].content.indexOf('{"found":false}') <
            body.messages[0].content.indexOf('"x":0'),
        );
        const fields = JSON.parse(body.messages[1].content[0].text);
        // Goal and find stay ahead of the per-round context so concurrent
        // crops and successive rounds share a prompt-cache prefix.
        assert.deepEqual(Object.keys(fields), [
          "goal",
          "find",
          "crop",
          "cropCount",
          "context",
        ]);
        assert.equal(fields.crop, 2);
        assert.equal(fields.cropCount, 4);
        assert(fields.find.includes("first click"));
        assert.equal(
          body.messages[1].content[1].image_url.url,
          "data:image/jpeg;base64,AA",
        );
        assert(!init.body.includes("secret"));
        return Response.json({
          choices: [
            {
              message: {
                content: '{"found":true,"x":500,"y":500,"confidence":0.9}',
              },
            },
          ],
        });
      },
    },
  );
  const raw = await ask({
    crop: "data:image/jpeg;base64,AA",
    index: 2,
    total: 4,
    goal: "click save",
    commands: 'type "secret"\nclick 500,500',
    signal: new AbortController().signal,
  });
  assert.deepEqual(parsePoint(raw), {
    found: true,
    x: 500,
    y: 500,
    confidence: 0.9,
  });
});

test("a timed-out grid gets one parallel bounded zoom lane, not an unverified click", async () => {
  const {
    groundWithRecovery,
    verifiedPoint,
  } = require("../app/pilot/grounding");
  const seen = [];
  const result = await groundWithRecovery({
    image: "same-frame",
    goal: "open the selected video",
    commands: "click 500,500",
    fallback: { x: 500, y: 500 },
    columns: 2,
    rows: 2,
    deadlineMs: 15,
    recoveryMs: 100,
    crop: (image, region) => {
      assert.equal(image, "same-frame");
      return JSON.stringify(region);
    },
    ask: async ({ total, reference }) => {
      seen.push(total);
      assert.equal(reference, "same-frame");
      if (total === 1) return '{"found":true,"x":500,"y":500,"confidence":0.9}';
      return new Promise(() => {});
    },
  });
  assert(verifiedPoint(result));
  assert.equal(result.recovery, true);
  assert.equal(seen.length, 5);
  assert.equal(result.x, 500);
});

test("a stalled or missing zoom never converts the planner fallback into verified evidence", async () => {
  const {
    groundWithRecovery,
    verifiedPoint,
  } = require("../app/pilot/grounding");
  const result = await groundWithRecovery({
    image: "frame",
    goal: "click save",
    commands: "click 500,500",
    fallback: { x: 500, y: 500 },
    columns: 1,
    rows: 1,
    deadlineMs: 10,
    recoveryMs: 20,
    crop: () => "crop",
    ask: () => new Promise(() => {}),
  });
  assert.equal(verifiedPoint(result), false);
  assert.equal(result.source, "planner");
});

test("cancelled grounding cannot return a late recovery coordinate", async () => {
  const { groundWithRecovery } = require("../app/pilot/grounding");
  const controller = new AbortController();
  const request = groundWithRecovery({
    image: "frame",
    fallback: { x: 500, y: 500 },
    deadlineMs: 100,
    recoveryMs: 100,
    crop: () => "crop",
    signal: controller.signal,
    ask: () => new Promise(() => {}),
  });
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
});

test("overlapping crops cannot outvote an independently confirmed near-planner target", async () => {
  const {
    groundWithRecovery,
    verifiedPoint,
  } = require("../app/pilot/grounding");
  // Synthetic replay of the Profile miss: two right-hand crops agreed on an
  // unrelated centre-page control while the left crop and zoom agreed below.
  const result = await groundWithRecovery({
    image: "frame",
    fallback: { x: 185, y: 917 },
    columns: 2,
    rows: 2,
    crop: () => "crop",
    ask: async ({ total, index }) => {
      if (total === 1)
        return JSON.stringify({
          found: true,
          x: 440,
          y: 870,
          confidence: 0.82,
        });
      return JSON.stringify(
        [
          { found: false },
          { found: true, x: 449, y: 817, confidence: 0.82 },
          { found: true, x: 320, y: 912, confidence: 0.86 },
          { found: true, x: 450, y: 35, confidence: 0.72 },
        ][index - 1],
      );
    },
  });
  assert(verifiedPoint(result));
  assert.equal(result.recovery, true);
  assert.deepEqual([result.x, result.y], [176, 948]);
});

test("a far crop consensus without zoom corroboration cannot commit a click", async () => {
  const {
    groundWithRecovery,
    verifiedPoint,
  } = require("../app/pilot/grounding");
  const result = await groundWithRecovery({
    image: "frame",
    fallback: { x: 185, y: 917 },
    columns: 2,
    rows: 2,
    crop: () => "crop",
    ask: async ({ total, index }) => {
      if (total === 1 || index === 1 || index === 3) return '{"found":false}';
      return JSON.stringify(
        index === 2
          ? { found: true, x: 449, y: 817, confidence: 0.9 }
          : { found: true, x: 450, y: 35, confidence: 0.9 },
      );
    },
  });
  assert.equal(verifiedPoint(result), false);
  assert.equal(result.rejection, "conflicting-lanes");
});

test("valid small target boxes use an interior centre; malformed boxes cannot move the point", () => {
  const { parsePoint, fuse } = require("../app/pilot/grounding");
  const p = parsePoint(
    JSON.stringify({
      found: true,
      x: 100,
      y: 200,
      confidence: 0.95,
      box: [100, 190, 140, 210],
      label: "Profile",
      role: "navigation",
    }),
  );
  assert.deepEqual(p.box, [100, 190, 140, 210]);
  const result = fuse([{ ...p, state: "point", crop: 1 }], { x: 100, y: 200 });
  assert.deepEqual([result.x, result.y], [120, 200]);
  assert.equal(result.label, "Profile");
  assert.equal(
    parsePoint(JSON.stringify({ ...p, box: [300, 300, 400, 400] })).box,
    undefined,
  );
});

test("corrective target votes require independent matching labels, roles and overlapping interiors", () => {
  const point = {
    state: "point",
    crop: 1,
    x: 500,
    y: 500,
    box: [500, 485, 540, 515],
    label: "Profile",
    role: "navigation",
    confidence: 0.95,
  };
  const second = { ...point, crop: 2, label: "PROFILE" };
  const agreed = fuse([point, second], { x: 500, y: 500 });
  assert.equal(agreed.votes, 2);
  assert.equal(agreed.targetVotes, 2);
  assert.deepEqual([agreed.x, agreed.y], [520, 500]);
  for (const unsupported of [
    { ...second, label: undefined, role: undefined, box: undefined },
    { ...second, role: "action" },
    { ...second, confidence: 0.8 },
    { ...second, box: [480, 485, 510, 515] },
    { ...second, crop: 1 },
  ]) {
    const result = fuse([point, unsupported], { x: 500, y: 500 });
    assert.equal(result.votes, 2);
    assert.equal(result.targetVotes, 1);
  }
});

test("parallel zoom counts as target evidence only when it confirms the same navigation control", async () => {
  const { groundWithRecovery } = require("../app/pilot/grounding");
  for (const role of ["navigation", "action"]) {
    const result = await groundWithRecovery({
      image: "frame",
      fallback: { x: 500, y: 500 },
      columns: 1,
      rows: 1,
      crop: () => "crop",
      ask: async ({ region }) => {
        const zoom = region.w === 400;
        return JSON.stringify({
          found: true,
          x: zoom ? 575 : 530,
          y: 500,
          box: zoom ? [550, 463, 600, 537] : [520, 485, 540, 515],
          confidence: 0.95,
          label: "Profile",
          role: zoom ? role : "navigation",
        });
      },
    });
    assert.deepEqual([result.x, result.y], [530, 500]);
    assert.equal(result.votes, 2);
    assert.equal(result.targetVotes, role === "navigation" ? 2 : 1);
  }
});

test("a far lone zoom cannot override planner/grid disagreement as recovery", async () => {
  const {
    groundWithRecovery,
    verifiedPoint,
  } = require("../app/pilot/grounding");
  const result = await groundWithRecovery({
    image: "frame",
    fallback: { x: 217, y: 782 },
    crop: () => "crop",
    columns: 2,
    rows: 2,
    ask: async ({ total }) =>
      total === 1
        ? '{"found":true,"x":250,"y":190,"confidence":0.96,"box":[180,155,320,225],"label":"目标新闻","role":"navigation"}'
        : '{"found":false}',
  });
  assert.equal(verifiedPoint(result), false);
  assert.equal(result.rejection, "uncorroborated-zoom-shift");
});
test("padded canonical crop coordinates are unpadded once, then mapped to the full screen", async () => {
  const { groundRefine } = require("../app/pilot/grounding");
  const { cropPoint } = require("../app/pilot/grounding-crop");
  assert.equal(
    cropPoint({ found: true, x: 500, y: 50 }, [0, 176, 1000, 648]),
    null,
  );
  const result = await groundRefine({
    image: "frame",
    fallback: { x: 217, y: 782 },
    crop: () => ({ image: "canonical", viewport: [0, 176, 1000, 648] }),
    ask: async ({ crop, viewport }) => {
      assert.equal(crop, "canonical");
      assert.deepEqual(viewport, [0, 176, 1000, 648]);
      return '{"found":true,"x":500,"y":500,"confidence":0.98}';
    },
  });
  assert.deepEqual([result.x, result.y], [217, 782]);
});

test("independent points inside one large logo fuse at the shared interior, not the point-distance threshold", () => {
  const a = {
    state: "point",
    crop: 1,
    x: 305,
    y: 270,
    box: [300, 250, 650, 520],
    label: "AnyDive",
    role: "navigation",
    confidence: 0.97,
  };
  const b = { ...a, crop: 2, x: 640, y: 495, box: [310, 245, 660, 515] };
  const result = fuse([a, b], { x: 320, y: 280 });
  assert(["refined", "consensus"].includes(result.source));
  assert.deepEqual([result.x, result.y], [480, 383]);
  assert.equal(result.targetVotes, 2);
  for (const other of [
    { ...b, box: [660, 250, 980, 520], x: 900 },
    { ...b, role: "action" },
    { ...b, label: "Other logo" },
    { ...b, confidence: 0.7 },
  ]) {
    const rejected = fuse([a, other], { x: 100, y: 100 });
    assert.notEqual(rejected.source, "consensus");
  }
  const container = { ...a, box: [0, 0, 1000, 1000] };
  assert.notEqual(
    fuse([container, { ...container, crop: 2, x: 900, y: 900 }], { x: 0, y: 0 })
      .source,
    "consensus",
  );
});

test("cold no-answer lanes keep the same in-flight frame past the soft target instead of cancelling and reposting", async () => {
  const {
    groundWithRecovery,
    verifiedPoint,
  } = require("../app/pilot/grounding");
  let requests = 0;
  const result = await groundWithRecovery({
    image: "same-frame",
    fallback: { x: 500, y: 500 },
    columns: 1,
    rows: 1,
    deadlineMs: 10,
    emptyGraceMs: 160,
    recoveryMs: 170,
    crop: () => "crop",
    ask: async ({ reference, signal }) => {
      requests++;
      assert.equal(reference, "same-frame");
      await new Promise((resolve) => setTimeout(resolve, 45));
      signal.throwIfAborted();
      return '{"found":true,"x":500,"y":500,"confidence":0.96}';
    },
  });
  assert(verifiedPoint(result));
  assert.equal(requests, 2);
  assert.notEqual(result.budgetReason, "deadline");
});

test("two strong box votes finish before unrelated stalled crops; no winner retains timeout diagnostics", async () => {
  let dispatched = 0;
  const result = await groundScreenshot({
    image: "frame",
    fallback: { x: 500, y: 300 },
    columns: 2,
    rows: 2,
    crop: () => "crop",
    deadlineMs: 200,
    emptyGraceMs: 0,
    ask: async ({ index, region }) => {
      dispatched++;
      if (index > 2) return new Promise(() => {});
      const local = (n, start, size) => ((n - start) * 1000) / size;
      return JSON.stringify({
        found: true,
        x: local(500, region.x, region.w),
        y: local(300, region.y, region.h),
        box: [
          local(475, region.x, region.w),
          local(285, region.y, region.h),
          local(525, region.x, region.w),
          local(315, region.y, region.h),
        ],
        confidence: 0.98,
        label: "Profile",
        role: "navigation",
      });
    },
  });
  assert.equal(dispatched, 4);
  assert.equal(result.targetVotes, 2);
  assert.equal(result.budgetReason, "quorum");
  const missing = await groundScreenshot({
    image: "frame",
    fallback: { x: 500, y: 500 },
    crop: () => "crop",
    deadlineMs: 10,
    emptyGraceMs: 5,
    ask: () => new Promise(() => {}),
  });
  assert.equal(missing.budgetReason, "deadline");
  assert.equal(missing.rejection, "grounding-timeout");
});

test("safe focus fallback communicates its purpose without leaking proposed coordinates", () => {
  const context = commandContext("focusclick 420,510\npress tab\ninspect");
  assert.equal(context.nextAction, "focusclick");
  assert.doesNotMatch(JSON.stringify(context), /420|510/);
});

test("selection/edit commands identify the editable field, not a send/delete button", () => {
  for (const tail of [
    'type "PRIVATE"',
    'paste "PRIVATE"',
    "hotkey cmd+a",
    "hotkey cmd+v",
    "press meta+v",
    "press backspace",
    "press shift+left",
    "keydown shift",
  ]) {
    const context = commandContext("click 800,965\n" + tail);
    assert.equal(context.clickPurpose, "edit-field");
    assert.doesNotMatch(JSON.stringify(context), /PRIVATE|800|965/);
  }
  for (const tail of ["inspect", "press enter"]) {
    assert.equal(
      commandContext("click 800,965\n" + tail).clickPurpose,
      undefined,
    );
  }
});

test("click before a navigation key carries its immediate purpose without guessing a goal landmark", () => {
  for (const key of [
    "pageup",
    "pagedown",
    "home",
    "end",
    "up",
    "down",
    "tab",
    "shift+tab",
  ]) {
    const context = commandContext(`click 968,414\npress ${key}`);
    assert.equal(context.clickPurpose, "keyboard-navigation");
    assert.equal(context.target, undefined);
    assert.doesNotMatch(JSON.stringify(context), /968|414/);
  }
  const named = commandContext(
    'target "Safe blank area of the conversation history pane"\nclick 968,414\npress pagedown',
  );
  assert.equal(
    named.target,
    "Safe blank area of the conversation history pane",
  );
  // Browser focusclick retains its existing stricter execution contract.
  assert.equal(
    commandContext("focusclick 968,414\npress tab").clickPurpose,
    undefined,
  );
});

test("anticipatory overview corroborates a sidebar target even when only one crop contains it", async () => {
  const seen = [];
  const result = await groundScreenshot({
    image: "same-frame",
    goal: "打开右侧新闻",
    commands: "click",
    includeOverview: true,
    deadlineMs: 200,
    emptyGraceMs: 0,
    crop: () => "crop",
    ask: async ({ index, region }) => {
      seen.push(index);
      const bounds = [780, 230, 840, 270];
      if (
        bounds[0] < region.x ||
        bounds[1] < region.y ||
        bounds[2] > region.x + region.w ||
        bounds[3] > region.y + region.h
      )
        return '{"found":false}';
      const local = (n, start, size) => ((n - start) * 1000) / size;
      return JSON.stringify({
        found: true,
        x: local(810, region.x, region.w),
        y: local(250, region.y, region.h),
        confidence: 0.98,
        box: bounds.map((n, i) =>
          local(n, i % 2 ? region.y : region.x, i % 2 ? region.h : region.w),
        ),
        label: "右侧新闻",
        role: "navigation",
      });
    },
  });
  assert.equal(seen.length, 5);
  assert.equal(result.cropCount, 5);
  assert(result.targetVotes >= 2);
  assert.equal(result.x, 810);
  assert.equal(result.y, 250);
});

test("preflight crop requests ask only for the next navigation target without tools or proposed coordinates", async () => {
  const ask = createCropAsk(
    { host: "ollama", base: "http://localhost:11434/v1", model: "fixture" },
    {
      navigationOnly: true,
      scheduling: { priority: "P2" },
      request: async (_, options) => {
        const body = JSON.parse(options.body);
        const context = JSON.parse(body.messages[1].content[0].text);
        assert.match(context.find, /Read-only precheck/);
        assert.match(context.find, /send\/pay\/delete\/toggle/);
        assert.equal(context.context.nextAction, "click");
        assert.equal(body.tools, undefined);
        return Response.json({
          choices: [{ message: { content: '{"found":false}' } }],
        });
      },
    },
  );
  assert.equal(
    await ask({
      crop: "crop",
      reference: "frame",
      index: 1,
      total: 5,
      goal: "打开新闻",
      commands: "click",
    }),
    '{"found":false}',
  );
});
