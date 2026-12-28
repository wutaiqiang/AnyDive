const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyMic, audibleForDuck } = require("../app/audio-gate");

const owner = { known: true, owner: true, score: 0.8 };
const guest = { known: true, owner: false, score: 0.9, reason: "guest" };
const unknown = { known: false, owner: true, reason: "short" };
const unenrolled = { known: false, owner: true, reason: "unenrolled" };

test("identity and interruption authority are independent of playback loudness", () => {
  for (const purpose of ["command", "interrupt"]) {
    for (const media of [
      null,
      { playing: true, mic: 2, system: 1, bleed: true },
    ]) {
      assert.equal(classifyMic({ owner, purpose, media }).accept, true);
      assert.equal(classifyMic({ owner: guest, purpose, media }).accept, false);
      assert.equal(
        classifyMic({ owner: unknown, purpose, media }).accept,
        false,
      );
    }
  }
  assert.equal(classifyMic({ owner: guest, othersAllowed: true }).accept, true);
  assert.equal(
    classifyMic({ owner: guest, othersAllowed: true, purpose: "interrupt" })
      .accept,
    false,
  );
  assert.equal(
    classifyMic({ owner: unknown, othersAllowed: true, purpose: "interrupt" })
      .accept,
    false,
  );
});

test("echo/bleed gates protect speech, including the unenrolled compatibility path", () => {
  for (const identity of [owner, unenrolled]) {
    assert.equal(
      classifyMic({ owner: identity, purpose: "interrupt" }).accept,
      true,
    );
    assert.equal(classifyMic({ owner: identity, echo: true }).accept, false);
    assert.equal(
      classifyMic({
        owner: identity,
        media: { playing: true, bleed: true, mic: 0.5, system: 1 },
      }).accept,
      false,
    );
  }
  assert.equal(
    classifyMic({
      owner,
      echo: true,
      media: { playing: true, bleed: true, mic: 2, system: 1 },
    }).accept,
    true,
  );
  assert.equal(
    classifyMic({
      owner,
      mediaSpeech: true,
      media: { playing: true, bleed: false, mic: 0.1, system: 1 },
    }).accept,
    true,
    "headphones do not disable the owner",
  );
});

test("ducking requires audible playback, not just active system-audio ASR", () => {
  assert.equal(
    audibleForDuck({ playing: true, bleed: false, score: 0 }),
    false,
  );
  assert.equal(audibleForDuck({ playing: true, bleed: true }), true);
  assert.equal(
    audibleForDuck({ playing: true, nearEnd: true, bleed: false, score: 0.1 }),
    true,
    "fresh calibrated near-end evidence survives onset correlation loss",
  );
  assert.equal(
    audibleForDuck({ playing: true }, { recentBleedAt: 100, now: 200 }),
    true,
  );
  assert.equal(
    audibleForDuck({ playing: true }, { recentBleedAt: 100, now: 5000 }),
    false,
  );
  assert.equal(
    audibleForDuck({ playing: false }, { recentBleedAt: 100, now: 200 }),
    false,
  );
});

test("enrolled permitted guests may duck in a call but cannot interrupt or gain owner rights", () => {
  const { classifyMic } = require("../app/audio-gate");
  const guest = { known: true, owner: false, score: 0.1, speakerId: "guest-1" };
  assert.equal(
    classifyMic({ owner: guest, othersAllowed: true, purpose: "duck" }).accept,
    true,
  );
  assert.equal(
    classifyMic({ owner: guest, othersAllowed: true, purpose: "interrupt" })
      .accept,
    false,
  );
  assert.equal(
    classifyMic({ owner: guest, othersAllowed: false, purpose: "duck" }).accept,
    false,
  );
  assert.equal(
    classifyMic({
      owner: { known: false },
      othersAllowed: true,
      purpose: "duck",
    }).accept,
    false,
  );
  assert.equal(
    classifyMic({
      owner: guest,
      othersAllowed: true,
      purpose: "duck",
      echo: true,
    }).accept,
    false,
  );
  assert.equal(
    classifyMic({
      owner: guest,
      othersAllowed: true,
      purpose: "duck",
      media: { playing: true, bleed: true, mic: 0.1, system: 1 },
    }).accept,
    false,
  );
});

test("an acoustic near-end probe is not authority: unknown and guest voices still cannot control or interrupt", () => {
  const media = {
    playing: true,
    bleed: true,
    nearEnd: true,
    mic: 0.04,
    system: 0.3,
  };
  for (const purpose of ["command", "interrupt"]) {
    for (const identity of [unknown, guest])
      assert.equal(
        classifyMic({ owner: identity, media, purpose }).accept,
        false,
      );
    assert.equal(classifyMic({ owner, media, purpose }).accept, true);
  }
});
