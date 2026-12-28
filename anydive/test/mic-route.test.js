const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { watch } = require("../app/mic-route");
const tick = () => new Promise(setImmediate);

function fixture() {
  const devices = new EventTarget(),
    track = new EventTarget(),
    context = new EventTarget();
  let groups = { input: "PRIVATE_A", output: "PRIVATE_A" };
  let settings = {
    groupId: "PRIVATE_A",
    deviceId: "PRIVATE_DEVICE",
    echoCancellation: true,
    noiseSuppression: true,
    sampleRate: 24000,
    channelCount: 1,
  };
  devices.enumerateDevices = async () =>
    ["input", "output"].map((type) => ({
      kind: "audio" + type,
      deviceId: "default",
      groupId: groups[type],
      label: "PRIVATE_NAME",
    }));
  track.getSettings = () => settings;
  track.readyState = "live";
  track.muted = false;
  track.enabled = true;
  context.state = "running";
  const rows = [];
  const stop = watch({ devices, track, context, report: (r) => rows.push(r) });
  return {
    devices,
    track,
    context,
    rows,
    stop,
    groups: (g) => {
      groups = g;
    },
    settings: (s) => {
      settings = s;
    },
  };
}

test("microphone route diagnostics distinguish default output changes from actual input, without hardware identity", async () => {
  const f = fixture();
  await tick();
  assert.equal(f.rows.at(-1).inputMatchesDefault, true);
  f.groups({ input: "PRIVATE_A", output: "PRIVATE_HEADPHONES" });
  f.devices.dispatchEvent(new Event("devicechange"));
  await tick();
  assert.equal(f.rows.at(-1).inputChanged, false);
  assert.equal(f.rows.at(-1).outputChanged, true);
  assert.equal(f.rows.at(-1).inputMatchesDefault, true);
  f.groups({ input: "PRIVATE_HEADPHONES", output: "PRIVATE_HEADPHONES" });
  f.devices.dispatchEvent(new Event("devicechange"));
  await tick();
  assert.equal(f.rows.at(-1).inputChanged, true);
  assert.equal(f.rows.at(-1).inputMatchesDefault, false);
  assert.doesNotMatch(JSON.stringify(f.rows), /PRIVATE|deviceId|groupId|label/);
  f.stop();
});

test("muted/ended/context state is observable, while stop retires listeners and delayed enumeration", async () => {
  const f = fixture();
  await tick();
  f.track.muted = true;
  f.track.dispatchEvent(new Event("mute"));
  assert.equal(f.rows.at(-1).trackMuted, true);
  f.context.state = "suspended";
  f.context.dispatchEvent(new Event("statechange"));
  assert.equal(f.rows.at(-1).audioContextState, "suspended");
  f.track.readyState = "ended";
  f.track.dispatchEvent(new Event("ended"));
  assert.equal(f.rows.at(-1).inputReadyState, "ended");
  const late = Promise.withResolvers();
  f.devices.enumerateDevices = () => late.promise;
  f.devices.dispatchEvent(new Event("devicechange"));
  f.stop();
  const count = f.rows.length;
  late.resolve([]);
  f.track.dispatchEvent(new Event("unmute"));
  f.context.dispatchEvent(new Event("statechange"));
  f.devices.dispatchEvent(new Event("devicechange"));
  await tick();
  assert.equal(f.rows.length, count);
});

test("actual route IPC validates sender, strips identifiers, and records the independent system lane", () => {
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf('ipcMain.on("microphoneRoute",');
  const end = source.indexOf('ipcMain.on("audio",', start);
  let handler;
  const rows = [];
  const c = vm.createContext({
    ipcMain: {
      on: (_event, callback) => {
        handler = callback;
      },
    },
    checkBarSender: (event) => {
      if (event !== "bar") throw Error("wrong sender");
    },
    voice: true,
    require: () => require("../app/diagnostics"),
    diagnose: (event, data) => rows.push({ event, ...data }),
    systemAudio: { running: true },
    systemAudioProbe: { frames: 42 },
  });
  vm.runInContext(source.slice(start, end), c);
  const value = {
    audioRouteEvent: "devices-changed",
    inputMatchesDefault: false,
    sampleRate: 24000,
    label: "PRIVATE",
    deviceId: "PRIVATE",
  };
  assert.throws(() => handler("other", value), /wrong sender/);
  handler("bar", value);
  assert.equal(rows[0].systemAudioRunning, true);
  assert.equal(rows[0].audioFrames, 42);
  assert.equal(rows[0].inputMatchesDefault, false);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|deviceId|label/);
  c.voice = false;
  handler("bar", value);
  assert.equal(rows.length, 1);
});
