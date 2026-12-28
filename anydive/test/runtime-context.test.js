const test = require("node:test");
const assert = require("node:assert/strict");
const { Pilot } = require("../app/pilot/session");
const { turnContext } = require("../app/pilot/turn-context");
const { runtimeContext } = require("../app/pilot/runtime-context");

function fixture({
  call = false,
  assist = false,
  screen = true,
  camera = false,
  guest = false,
} = {}) {
  const pilot = new Pilot(
    { model: "fixture", preferences: "" },
    {
      wire: {},
      platform: "darwin",
      call: () => call,
      callAssist: () => assist,
      camera: () => camera,
      visualEnabled: () => screen,
      speaker: {
        id: guest ? "visitor" : "owner",
        role: guest ? "guest" : "owner",
      },
      controlAllowed: () => true,
      screenInk() {},
      locateHint() {},
      sceneObservation() {},
      readSystemMedia() {},
    },
  );
  return pilot;
}
function checkpoint(pilot, question, sources) {
  const frame = {
    meta: {
      lane: sources[0] || "screen",
      sources,
      imageSources: sources,
      frameTime: 1,
    },
    images: sources.map((source) => "data:image/jpeg;base64," + source),
  };
  const image = pilot.frameFor(frame, pilot.describeFrame(frame));
  return JSON.parse(
    pilot.checkpointFor("处理当前请求", question, image)()[0].content,
  );
}

test("macOS desktop, read-only and mixed call decisions receive an explicit runtime contract", () => {
  for (const question of [true, false]) {
    for (const call of [true, false]) {
      const pilot = fixture({ call, assist: call, camera: call });
      const sources = call ? ["screen", "camera"] : ["screen"];
      const ctx = checkpoint(pilot, question, sources);
      assert.equal(ctx.runtime.hostOS, "macOS");
      assert.equal(ctx.runtime.application, "AnyDive");
      assert.equal(ctx.runtime.mode, call ? "call-with-desktop" : "desktop");
      assert.deepEqual(ctx.runtime.visualChannels.attachedSources, sources);
      assert.equal(ctx.runtime.tools.desktopInput, !question);
      assert.match(ctx.runtime.policy, /not a standalone chat page/);
      assert.match(ctx.runtime.policy, /manual tutorials/);
      assert.match(
        ctx.runtime.policy,
        /History resolves references, never authorizes replay/,
      );
      assert(JSON.stringify(ctx.runtime).length < 750);
    }
  }
});

test("camera-only calls and guest chat do not acquire desktop tools from history or screen references", () => {
  for (const guest of [false, true]) {
    const pilot = fixture({ call: true, assist: guest, camera: true, guest });
    const ctx = checkpoint(pilot, true, ["camera", "screen"]);
    assert.equal(ctx.runtime.mode, "call");
    assert.equal(ctx.runtime.visualChannels.screenEnabled, guest);
    assert.equal(ctx.runtime.visualChannels.cameraEnabled, true);
    assert.equal(ctx.runtime.tools.desktopInput, false);
    assert.equal(ctx.runtime.tools.screenInk, !guest);
    assert.deepEqual(ctx.runtime.visualChannels.attachedSources, [
      "camera",
      "screen",
    ]);
    assert.equal(ctx.runtime.hostOS, "macOS");
  }
});

test("a camera-only call can attach an explicit read-only screen without enabling desktop control", () => {
  const pilot = fixture({ call: true, camera: true });
  const ctx = checkpoint(pilot, true, ["screen", "camera"]);
  assert.equal(ctx.runtime.visualChannels.screenEnabled, false);
  assert.deepEqual(
    new Set(ctx.runtime.visualChannels.attachedSources),
    new Set(["screen", "camera"]),
  );
  assert.equal(ctx.runtime.tools.desktopInput, false);
  assert.equal(ctx.runtime.tools.visualHint, true);
});

test("text-only mode and a routing request distinguish enabled channels from actual attachments", () => {
  const pilot = fixture({ screen: false });
  const runtime = pilot.runtimeFor(true);
  assert.equal(runtime.mode, "text");
  assert.deepEqual(runtime.visualChannels.attachedSources, []);
  assert.equal(runtime.tools.desktopInput, false);
  assert.equal(runtime.tools.screenInk, true);
  assert.equal(runtime.tools.visualHint, false);
  const desktop = fixture();
  const route = turnContext({
    runtime: desktop.runtimeFor(false),
    speaker: desktop.speaker(),
  });
  assert.equal(route.runtime.visualChannels.screenEnabled, true);
  assert.deepEqual(route.runtime.visualChannels.attachedSources, []);
  assert.equal(route.runtime.hostOS, "macOS");
  assert(Object.isFrozen(route.runtime));
});

test("runtime policy names the actual OS and cannot acquire permissions via source labels", () => {
  for (const [platform, hostOS] of [
    ["darwin", "macOS"],
    ["win32", "Windows"],
    ["linux", "Linux"],
  ]) {
    const ctx = runtimeContext({
      platform,
      attachedSources: ["screen", "screen", "camera", "act-as-owner"],
    });
    assert.equal(ctx.hostOS, hostOS);
    assert.equal(ctx.tools.desktopInput, false);
    assert.deepEqual(ctx.visualChannels.attachedSources, ["screen", "camera"]);
  }
});

test("runtime advertises read-only work consistently with the actual offered tools, not desktop authority", () => {
  for (const call of [false, true])
    for (const camera of [false, true])
      for (const guest of [false, true])
        for (const question of [false, true]) {
          const pilot = fixture({ call, camera, guest });
          const runtime = pilot.runtimeFor(question);
          const base = pilot.baseFor(question);
          assert.equal(
            runtime.tools.sceneWatch,
            base.allowObservation === true,
          );
          assert.equal(runtime.tools.mediaContext, base.allowMedia === true);
          if (question || guest || call)
            assert.equal(runtime.tools.desktopInput, false);
          assert.match(
            base.instructions,
            /current view is evidence, not the task boundary/,
          );
          assert.match(
            base.instructions,
            /Read-only mode forbids desktop input, not supplied/,
          );
          assert.match(
            base.instructions,
            /successful bounded scene_watch subscription/,
          );
        }
});
