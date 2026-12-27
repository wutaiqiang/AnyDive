const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { SpeakerDirectory } = require("../app/speaker-directory");
function fixture() {
  const source = fs.readFileSync(
    path.join(__dirname, "../app/main.js"),
    "utf8",
  );
  const code = source.slice(
    source.indexOf("function publishSpeakers()"),
    source.indexOf('ipcMain.handle("testScreen"'),
  );
  const handlers = new Map(),
    changes = [],
    writes = [],
    resets = [],
    directory = new SpeakerDirectory();
  const guests = [{ id: "profile-one", name: "来宾一" }];
  const context = vm.createContext({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    config: { ownerName: "旧昵称" },
    configPath: "fixture",
    mac: true,
    callMode: true,
    voiceprintBusy: false,
    voiceprintRecording: null,
    busy: false,
    speechTurn: { speaking: false },
    questions: { pending: false },
    ownerControls: () => true,
    allowOthers: false,
    callState: () => ({ active: true }),
    accounts: {
      write: (_, prefs) => {
        writes.push(prefs);
      },
    },
    speakerDirectory: directory,
    ui: (...args) => changes.push(args),
    checkBarSender: (event) => {
      if (!event?.trusted) throw Error("Invalid sender");
    },
    voiceprintStatus: () => ({ supported: true, enrolled: true }),
    voiceprintStore: () => ({
      guests: () => guests.map((g) => ({ ...g })),
      renameGuest: (id, name) => {
        guests.find((g) => g.id === id).name = name;
      },
      removeGuest: (id) => {
        guests.splice(
          guests.findIndex((g) => g.id === id),
          1,
        );
      },
    }),
    ownerGateInstance: {
      reset: () => resets.push("gate"),
      setAdmission: (mode) => resets.push(mode),
    },
    dictation: { invalidate: () => resets.push("asr-token") },
    interruptCurrentTurn: () => resets.push("turn"),
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(code, context);
  return {
    context,
    directory,
    changes,
    writes,
    resets,
    invoke: (name, value) => handlers.get(name)({ trusted: true }, value),
    handlers,
  };
}
test("voice tolerance persists only through trusted settings, without granting guest control or restarting the call", () => {
  const f = fixture();
  assert.equal(f.invoke("speakerProfiles", {}).voiceAdmission, "standard");
  const result = f.invoke("speakerProfiles", {
    action: "admission",
    mode: "relaxed",
  });
  assert.equal(result.voiceAdmission, "relaxed");
  assert.equal(f.writes[0].voiceAdmission, "relaxed");
  assert.equal(result.allowGuests, true, "calls admit chat guests by default");
  assert.deepEqual(f.resets, ["relaxed"]);
  assert(f.context.callMode);
  assert.throws(
    () => f.invoke("speakerProfiles", { action: "admission", mode: "off" }),
    /Unsupported/,
  );
  f.context.accounts.write = () => {
    throw Error("Disk failed");
  };
  assert.throws(
    () =>
      f.invoke("speakerProfiles", { action: "admission", mode: "standard" }),
    /Disk failed/,
  );
  assert.equal(f.invoke("speakerProfiles", {}).voiceAdmission, "relaxed");
  assert.equal(f.resets.length, 1);
  assert.throws(
    () =>
      f.handlers.get("speakerProfiles")(
        {},
        { action: "admission", mode: "standard" },
      ),
    /Invalid sender/,
  );
});
test("live nickname edits persist before publishing without restarting the call or listener", () => {
  const f = fixture();
  const state = f.invoke("speakerProfiles", {
    action: "owner",
    name: "  新昵称  ",
  });
  assert.equal(state.ownerName, "新昵称");
  assert.equal(f.writes[0].ownerName, "新昵称");
  assert.equal(f.directory.ownerName, "新昵称");
  assert(f.changes.some((c) => c[0] === "callSpeakers"));
  assert.deepEqual(f.resets, []);
  f.context.accounts.write = () => {
    throw Error("Disk failed");
  };
  assert.throws(
    () => f.invoke("speakerProfiles", { action: "owner", name: "未保存" }),
    /Disk failed/,
  );
  assert.equal(f.directory.ownerName, "新昵称");
});
test("guest rename/remove operate on enrolled IDs only and do not restart ASR", () => {
  const f = fixture();
  assert.throws(
    () =>
      f.invoke("speakerProfiles", {
        action: "rename",
        id: "owner",
        name: "冒名",
      }),
    /not found/,
  );
  let state = f.invoke("speakerProfiles", {
    action: "rename",
    id: "profile-one",
    name: "新来宾",
  });
  assert.equal(state.guests[0].name, "新来宾");
  state = f.invoke("speakerProfiles", { action: "remove", id: "profile-one" });
  assert.equal(state.guests.length, 0);
  assert(!f.resets.includes("asr-token"));
  assert(!f.resets.includes("turn"));
  assert.throws(
    () => f.handlers.get("speakerProfiles")({}, {}),
    /Invalid sender/,
  );
});
test("enrollment token cancels stale admissions, expires explicitly, and forbids overlapping edits", () => {
  const f = fixture();
  f.context.busy = true;
  const token = f.invoke("voiceprintRecording", {});
  assert.deepEqual(f.resets, ["turn", "asr-token"]);
  assert.throws(
    () => f.invoke("speakerProfiles", { action: "owner", name: "暂停" }),
    /recording first/,
  );
  assert.throws(() => f.invoke("voiceprintRecording", {}), /already running/);
  f.invoke("voiceprintRecording", { stop: true, token: token + 1 });
  assert.equal(f.context.voiceprintRecording, token);
  f.invoke("voiceprintRecording", { stop: true, token });
  assert.equal(f.context.voiceprintRecording, null);
  assert.equal(f.invoke("speakerProfiles", {}).ownerName, "旧昵称");
});
