const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  permissions,
  requestMacDesktop,
  requestCamera,
} = require("../app/permissions");

function device(input = false, screen = "not-determined") {
  const events = [];
  const system = {
    isTrustedAccessibilityClient(prompt) {
      if (prompt) events.push("input");
      return input;
    },
    getMediaAccessStatus(type) {
      assert.equal(type, "screen");
      return screen;
    },
  };
  const ask = (action) =>
    requestMacDesktop(
      action,
      system,
      () => events.push("screen"),
      async (url) => events.push(url.split("?").pop()),
    );
  return { ask, events };
}
test("macOS desktop consent requests both native grants without touching microphone or capture streams", async () => {
  const { ask, events } = device();
  await ask("desktop");
  assert.deepEqual(events, ["input", "screen", "Privacy_Accessibility"]);
});
test("macOS desktop permission buttons are independent and open their own pane", async () => {
  for (const [action, pane] of [
    ["input", "Privacy_Accessibility"],
    ["screen", "Privacy_ScreenCapture"],
  ]) {
    const { ask, events } = device(false, "denied");
    await ask(action);
    assert.deepEqual(events, [action, pane]);
  }
});
test("ready grants and restricted screen capture are skipped", async () => {
  for (const state of ["granted", "restricted"]) {
    const { ask, events } = device(true, state);
    await ask("desktop");
    await ask("input");
    await ask("screen");
    await assert.rejects(ask("mic"), /Unknown/);
    assert.deepEqual(events, []);
  }
  const { ask, events } = device(true, "denied");
  await ask("desktop");
  assert.deepEqual(events, ["screen", "Privacy_ScreenCapture"]);
});
test("permission checks reflect revocation without requesting consent", () => {
  let trusted = true,
    screen = "granted";
  const read = () =>
    permissions("darwin", {
      isTrustedAccessibilityClient(prompt) {
        assert.equal(prompt, false);
        return trusted;
      },
      getMediaAccessStatus(name) {
        return name === "screen" ? screen : "not-determined";
      },
    });
  assert.equal(read().input, "ready");
  assert.equal(read().screen, "ready");
  trusted = false;
  screen = "denied";
  assert.equal(read().input, "allow");
  assert.equal(read().screen, "settings");
  screen = "restricted";
  assert.equal(read().screen, "restricted");
});

test("mac camera permission maps TCC states and requests consent once", async () => {
  const camera = (state) =>
    permissions("darwin", {
      isTrustedAccessibilityClient: () => true,
      getMediaAccessStatus: (name) => (name === "camera" ? state : "granted"),
    }).camera;
  assert.equal(camera("granted"), "ready");
  assert.equal(camera("denied"), "settings");
  assert.equal(camera("restricted"), "restricted");
  assert.equal(camera("not-determined"), "allow");

  let status = "not-determined",
    asked = 0;
  const system = {
    getMediaAccessStatus: () => status,
    askForMediaAccess: async (type) => {
      assert.equal(type, "camera");
      asked++;
      status = "granted";
      return true;
    },
  };
  await requestCamera(system, assert.fail);
  assert.equal(asked, 1);
  await requestCamera(system, assert.fail);
  assert.equal(asked, 1);
});
