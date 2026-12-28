const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SpeakerGate } = require("../app/speaker-gate");
const { withBudget } = require("../app/harness/budget");
const { classifyMic } = require("../app/audio-gate");

function loud(seconds, rate = 24000) {
  const samples = new Float32Array(Math.round(seconds * rate));
  for (let i = 0; i < samples.length; i++) samples[i] = 0.1 * Math.sin(i / 7);
  return samples;
}

test("opt-in tolerance is bounded and does not stack with short-clip matching", async () => {
  const vector = new Float32Array([0.32, Math.sqrt(1 - 0.32 ** 2)]);
  const gate = new SpeakerGate({
    template: [1, 0],
    model: { embedWindowed: async () => vector },
  });
  gate.push(loud(2));
  assert.equal((await gate.verdict()).owner, false);
  gate.setAdmission("relaxed");
  assert.equal(gate.sync().known, false);
  gate.push(loud(2));
  const verdict = await gate.verdict();
  assert.equal(verdict.owner, true);
  assert.equal(verdict.threshold, 0.3);
  assert.equal(verdict.admission, "relaxed");
  assert.equal(classifyMic({ owner: verdict, purpose: "duck" }).accept, true);
  assert.equal(
    classifyMic({ owner: verdict, echo: true }).accept,
    false,
    "relaxation cannot bypass echo",
  );
  assert.equal(
    classifyMic({
      owner: verdict,
      media: { playing: true, bleed: true, mic: 0.1, system: 0.2 },
    }).reason,
    "bleed",
  );
  gate.clear();
  gate.push(loud(0.6));
  assert.equal(
    (await gate.verdict()).owner,
    false,
    "subsecond threshold is unchanged",
  );
  gate.clear();
  gate.push(loud(1));
  assert.equal(
    (await gate.verdict()).threshold,
    0.19,
    "no additional short discount",
  );
  assert.throws(() => gate.setAdmission("off"));
});
test("relaxed matching cannot promote a stronger guest or failed/quiet evaluation", async () => {
  const gate = new SpeakerGate({
    admission: "relaxed",
    template: [1, 0],
    profiles: [{ id: "guest-a", embedding: [0, 1] }],
    model: { embedWindowed: async () => [0.32, Math.sqrt(1 - 0.32 ** 2)] },
  });
  gate.push(loud(2));
  const verdict = await gate.verdict();
  assert.equal(verdict.owner, false);
  assert.equal(verdict.speakerId, "guest-a");
  assert.equal(
    classifyMic({ owner: verdict, purpose: "interrupt", othersAllowed: true })
      .accept,
    false,
  );
  gate.clear();
  gate.push(new Float32Array(48000));
  assert.equal((await gate.verdict()).reason, "quiet");
  gate.clear();
  gate.push(loud(2));
  gate.model.embedWindowed = async () => {
    throw Error("unavailable");
  };
  const failed = await gate.verdict();
  assert.equal(failed.known, false);
  assert.equal(classifyMic({ owner: failed }).accept, false);
});
test("switching admission while an embedding is in flight invalidates that utterance", async () => {
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const gate = new SpeakerGate({
    template: [1, 0],
    model: {
      embedWindowed: async () => {
        entered.resolve();
        return finish.promise;
      },
    },
  });
  gate.push(loud(2));
  const old = gate.verdict();
  await entered.promise;
  gate.setAdmission("relaxed");
  finish.resolve(new Float32Array([1, 0]));
  assert.equal((await old).reason, "stale");
  assert.equal(gate.sync().known, false);
});
test("relaxed admission keeps competing noisy guest evidence below the standard threshold", async () => {
  const gate = new SpeakerGate({
    admission: "relaxed",
    template: [0.32, Math.sqrt(1 - 0.32 ** 2)],
    profiles: [
      { id: "close-guest", embedding: [0.31, Math.sqrt(1 - 0.31 ** 2)] },
    ],
    model: { embedWindowed: async () => [1, 0] },
  });
  gate.push(loud(2));
  const verdict = await gate.verdict();
  assert.equal(
    verdict.owner,
    false,
    "an owner match needs separation from an enrolled guest",
  );
  assert.equal(verdict.speakerId, "close-guest");
});

test("speaker gate is permissive before enrollment", async () => {
  const gate = new SpeakerGate({
    model: { embedWindowed: async () => new Float32Array([1, 0]) },
    template: () => null,
  });
  gate.push(loud(1.2));
  assert.deepEqual(await gate.verdict(), {
    known: false,
    owner: true,
    score: 0,
    reason: "unenrolled",
  });
});

test("speaker gate matches the owner and rejects a different voice", async () => {
  let vector = [1, 0, 0];
  const gate = new SpeakerGate({
    model: {
      embedWindowed: async () => new Float32Array(vector),
    },
    template: () => [1, 0, 0],
  });
  gate.push(loud(1.2));
  const owner = await gate.verdict();
  assert.equal(owner.known, true);
  assert.equal(owner.owner, true);
  assert(owner.score > 0.9);

  gate.clear();
  vector = [-1, 0, 0];
  gate.push(loud(1.2));
  const other = await gate.verdict();
  assert.equal(other.known, true);
  assert.equal(other.owner, false);
  assert(other.score < 0);
});

test("unenrolled multi-person calls form temporary guest clusters rather than labelling every voice owner", async () => {
  const { SpeakerDirectory } = require("../app/speaker-directory");
  const directory = new SpeakerDirectory();
  let vector = [1, 0, 0];
  const gate = new SpeakerGate({
    diarize: () => true,
    template: () => null,
    profiles: () => [],
    model: { embedWindowed: async () => vector },
  });
  const identify = async () => {
    gate.beginUtterance(0);
    gate.push(loud(1.6));
    gate.endUtterance();
    const verdict = await gate.verdict();
    assert.equal(verdict.reason, "unregistered");
    assert.equal(verdict.owner, false);
    assert.equal(
      classifyMic({ owner: verdict, othersAllowed: true }).accept,
      true,
    );
    assert.equal(
      classifyMic({ owner: verdict, othersAllowed: true, purpose: "interrupt" })
        .accept,
      false,
    );
    assert.equal(
      classifyMic({ owner: verdict, othersAllowed: true, echo: true }).accept,
      false,
    );
    return directory.identify(verdict);
  };
  const first = await identify();
  vector = [0, 1, 0];
  const second = await identify();
  vector = [0.99, 0, 0.1];
  const returning = await identify();
  assert.notEqual(first.id, second.id);
  assert.equal(returning.id, first.id);
  assert.equal(first.role, "guest");
  assert.equal(second.role, "guest");
  assert.equal(directory.guests.length, 2);
  directory.reset();
  assert.equal(directory.guests.length, 0);
});

test("diarization without an owner profile fails closed on short or unavailable evidence", async () => {
  const gate = new SpeakerGate({ diarize: true });
  gate.push(loud(0.2));
  assert.equal((await gate.verdict()).reason, "short");
  gate.clear();
  gate.push(loud(1.5));
  const result = await gate.verdict();
  assert.equal(result.reason, "unavailable");
  assert.equal(result.known, false);
  assert.equal(
    classifyMic({ owner: result, othersAllowed: true, purpose: "interrupt" })
      .accept,
    false,
  );
});

test("speaker gate matches enrolled guest profiles and returns their identity", async () => {
  const gate = new SpeakerGate({
    model: { embedWindowed: async () => new Float32Array([0.2, 0.98, 0]) },
    template: () => [1, 0, 0],
    profiles: () => [
      { id: "li", name: "小李", role: "guest", embedding: [0, 1, 0] },
    ],
  });
  gate.push(loud(2));
  const guest = await gate.verdict();
  assert.equal(guest.known, true);
  assert.equal(guest.owner, false);
  assert.equal(guest.speakerId, "li");
  assert.equal(guest.speakerName, "小李");
  assert.ok(guest.speakerScore > 0.95);
  assert.equal(guest.embedding.length, 3);
  gate.clear();
});

test("insufficient or quiet audio stays unknown rather than asserting owner identity", async () => {
  const gate = new SpeakerGate({
    model: { embedWindowed: async () => new Float32Array([1, 0]) },
    template: () => [1, 0],
  });
  gate.push(loud(0.2));
  assert.equal((await gate.verdict()).reason, "short");
  gate.clear();
  gate.push(new Float32Array(24000 * 1.2));
  assert.equal((await gate.verdict()).reason, "quiet");
});

test("onset retains current pre-roll but drops old identity and admits a verified short command", async () => {
  const gate = new SpeakerGate({
    model: { embedWindowed: async () => new Float32Array([1, 0]) },
    template: [1, 0],
  });
  gate.push(loud(2));
  assert.equal((await gate.verdict()).owner, true);
  gate.beginUtterance(300);
  assert.equal(gate.sync().known, false);
  assert.equal(gate.durationSec(), 0.3);
  gate.push(loud(0.25));
  const verdict = await gate.verdict();
  assert.equal(verdict.known, true);
  assert.equal(verdict.owner, true);
});

test("new subsecond admission does not loosen the owner similarity threshold", async () => {
  const gate = new SpeakerGate({
    model: { embedWindowed: async () => new Float32Array([0.3, 0.9539]) },
    template: [1, 0],
  });
  gate.push(loud(0.6));
  assert.equal((await gate.verdict()).owner, false);
});

test("an enrolled guest's stronger match beats a weak short-clip owner match", async () => {
  const gate = new SpeakerGate({
    model: { embedWindowed: async () => new Float32Array([0.3, 0.9539]) },
    template: [1, 0],
    profiles: [{ id: "guest", name: "Guest", embedding: [0, 1] }],
  });
  gate.push(loud(1));
  const verdict = await gate.verdict();
  assert.equal(verdict.owner, false);
  assert.equal(verdict.speakerId, "guest");
});

test("a cached quiet/short result is retried once actual speech arrives", async () => {
  const gate = new SpeakerGate({
    model: { embedWindowed: async () => new Float32Array([1, 0]) },
    template: [1, 0],
  });
  gate.push(new Float32Array(24000));
  assert.equal((await gate.verdict()).reason, "quiet");
  gate.push(loud(0.6));
  assert.equal((await gate.verdict()).owner, true);
});

test("the voiceprint cache refreshes after the ring reaches capacity", async () => {
  let calls = 0;
  const gate = new SpeakerGate({
    model: {
      embedWindowed: async () => {
        calls++;
        return new Float32Array([1, 0]);
      },
    },
    template: [1, 0],
  });
  gate.push(loud(3));
  await gate.verdict();
  gate.push(loud(0.6));
  await gate.verdict();
  await gate.pending;
  assert.equal(calls, 2);
});

test("a verdict completing after a new onset cannot overwrite its identity", async () => {
  const entered = Promise.withResolvers();
  const delayed = Promise.withResolvers();
  const gate = new SpeakerGate({
    model: {
      embedWindowed: async () => {
        entered.resolve();
        return delayed.promise;
      },
    },
    template: [1, 0],
  });
  gate.push(loud(1));
  const pending = gate.verdict();
  await entered.promise;
  gate.beginUtterance(0);
  delayed.resolve(new Float32Array([1, 0]));
  assert.equal((await pending).reason, "stale");
  assert.equal(gate.sync().known, false);
});

test("warm evaluation during partial captions avoids extra final latency", async () => {
  let calls = 0;
  let now = 1000;
  const gate = new SpeakerGate({
    model: {
      embedWindowed: async () => {
        calls++;
        return new Float32Array([1, 0]);
      },
    },
    template: () => [1, 0],
    clock: () => now,
  });
  gate.push(loud(1.2));
  gate.start();
  const warm = await gate.pending;
  assert.equal(warm.owner, true);
  assert.equal(calls, 1);
  now += 100;
  gate.start();
  assert.equal(calls, 1); // cooldown prevents a second evaluation
  const verdict = await gate.verdict();
  assert.equal(verdict.owner, true);
  assert.equal(calls, 1);
});

test("withBudget returns the fallback when a check is too slow", async () => {
  const slow = new Promise((resolve) => setTimeout(() => resolve("late"), 80));
  const started = performance.now();
  const value = await withBudget(slow, 15, "fallback");
  assert.equal(value, "fallback");
  assert(performance.now() - started < 60);
  assert.equal(await withBudget(Promise.resolve("ok"), 50, "fallback"), "ok");
});

test("short clips need a clearly different voice before rejecting the owner", async () => {
  const gate = new SpeakerGate({
    model: { embedWindowed: async () => new Float32Array([0.3, 0.9539]) },
    template: () => [1, 0],
  });
  gate.push(loud(1));
  const short = await gate.verdict();
  assert.equal(short.known, true);
  assert.equal(short.owner, true);
  assert.ok(short.score < 0.42);
  gate.clear();
  gate.push(loud(2));
  const longer = await gate.verdict();
  assert.equal(longer.owner, false);
});

test("short commands are embedded from their voiced region, not the silence around them", async () => {
  const seen = [];
  const gate = new SpeakerGate({
    model: {
      embedWindowed: async (samples) => {
        seen.push(samples.length);
        return new Float32Array([1, 0]);
      },
    },
    template: () => [1, 0],
  });
  gate.push(new Float32Array(24000 * 1.6));
  gate.push(loud(0.8));
  const verdict = await gate.verdict();
  assert.equal(verdict.owner, true);
  assert.equal(seen.length, 1);
  assert.ok(seen[0] >= 24000 * 0.8);
  assert.ok(seen[0] < 24000 * 1.5, `embedded ${seen[0]} samples`);
});

test("final admission refreshes an onset mismatch when the full utterance is available", async () => {
  let calls = 0;
  const gate = new SpeakerGate({
    template: [1, 0],
    model: {
      embedWindowed: async () =>
        new Float32Array(++calls === 1 ? [0, 1] : [1, 0]),
    },
    clock: () => 1000,
  });
  gate.push(loud(0.6));
  gate.start();
  await gate.pending;
  assert.equal(gate.sync().owner, false);
  gate.push(loud(0.8));
  assert.equal((await gate.verdict()).owner, true);
  assert.equal(calls, 2, "final refresh bypasses warm-up cooldown");
});

test("final refresh can revoke an early short-clip match, not just promote one", async () => {
  const gate = new SpeakerGate({
    template: [1, 0],
    model: { embedWindowed: async () => new Float32Array([0.3, 0.9539]) },
  });
  gate.push(loud(1));
  gate.start();
  await gate.pending;
  assert.equal(gate.sync().owner, true);
  gate.push(loud(1));
  const final = await gate.verdict();
  assert.equal(final.owner, false);
  assert.equal(final.seconds, 2);
});

test("PCM and sample count belong to the same snapshot even across async template loading", async () => {
  const template = Promise.withResolvers();
  const lengths = [];
  const gate = new SpeakerGate({
    template: () => template.promise,
    model: {
      embedWindowed: async (pcm) => {
        lengths.push(pcm.length);
        return new Float32Array([1, 0]);
      },
    },
  });
  gate.push(loud(0.6));
  gate.start();
  gate.push(loud(0.8));
  template.resolve([1, 0]);
  await gate.pending;
  assert.equal(lengths[0], 0.6 * 24000);
  await gate.verdict();
  assert.equal(lengths[1], 1.4 * 24000);
});
