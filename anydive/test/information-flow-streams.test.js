const test = require("node:test");
const assert = require("node:assert/strict");
const {
  lane,
  rows,
  snapshot,
  requestIntervals,
  concurrencyPeak,
  replayDelay,
  visibleResponses,
  motion,
  evidenceNotes,
  formatTime,
  elapsed,
  evidencePosition,
  bottlenecks,
} = require("../docs/information-flow/review-streams");

test("review displays exact milliseconds in Beijing time and measures same-clock intervals", () => {
  assert.equal(
    formatTime("2026-12-29T10:11:47.375Z"),
    "2026-12-29 18:11:47.375",
  );
  assert.equal(
    formatTime("2026-12-29T16:00:00.001Z"),
    "2026-12-30 00:00:00.001",
  );
  assert.equal(formatTime("invalid"), "未知时间");
  const start = {
    session: "one",
    clockSession: "process",
    monotonicMs: 1234,
    time: "2026-12-29T10:11:47.375Z",
  };
  const end = { ...start, monotonicMs: 1251, time: "2026-12-29T10:11:40.000Z" };
  assert.deepEqual(elapsed(start, end), { ms: 17, basis: "单调时钟" });
  assert.equal(elapsed(start, { ...end, monotonicMs: 1000 }).ms, null);
  assert.equal(elapsed(start, { ...end, clockSession: "other" }).ms, null);
  assert.equal(elapsed(start, { ...end, session: "other" }).ms, null);
  const legacy = { time: "2026-12-29T10:11:47.390Z" };
  assert.equal(elapsed(start, legacy).ms, 15);
  assert.match(elapsed(start, legacy).basis, /墙钟/);
});

test("replay uses recorded order, bounded idle compression and no future response bodies", () => {
  const request = row("model-payload", 100, {
    traceId: 1,
    state: "request",
    recordSequence: 1,
  });
  const response = row("model-payload", 12000, {
    traceId: 1,
    state: "completed",
    recordSequence: 3,
  });
  const intermediate = row("voice-partial", 12000, { recordSequence: 2 });
  const pair = { request, responses: [response] };
  const timeline = rows({
    requests: [pair],
    events: [{ record: intermediate }],
  });
  assert.equal(replayDelay(timeline, 0, 1), 2000);
  assert.equal(replayDelay(timeline, 1, 8), 80);
  assert.equal(replayDelay(timeline, 2), null);
  assert.deepEqual(visibleResponses(pair, timeline, 0), []);
  assert.deepEqual(visibleResponses(pair, timeline, 1), []);
  assert.deepEqual(visibleResponses(pair, timeline, 2), [response]);
  assert.equal(motion(timeline[0]).phase, "request");
  assert.equal(motion(timeline[2]).phase, "receipt");
});

const row = (event, ms, fields = {}) => ({
  event,
  session: "fixture",
  time: new Date(ms).toISOString(),
  ...fields,
});
test("bottleneck anchors require exact sessions and unique retained evidence", () => {
  const timeline = rows({
    requests: [],
    events: [
      { record: row("step-feedback", 100, { recordSequence: 1 }) },
      { record: row("step-feedback", 200, { recordSequence: 2 }) },
      { record: row("task-feedback", 500, { recordSequence: 3 }) },
      { record: row("task", 600, { recordSequence: 1, session: "other" }) },
    ],
  });
  const ref = (recordSequence) => ({ session: "fixture", recordSequence });
  const data = {
    bottlenecks: [{ title: "synthetic", start: ref(2), end: ref(3) }],
  };
  assert.equal(evidencePosition(timeline, ref(1)), 0);
  assert.equal(evidencePosition(timeline, { recordSequence: 1 }), -1);
  assert.equal(
    evidencePosition(timeline, { ...ref(1), session: "absent" }),
    -1,
  );
  assert.equal(evidencePosition([...timeline, timeline[0]], ref(1)), -1);
  assert.equal(bottlenecks(data, timeline, 0)[0].state, "future");
  assert.equal(bottlenecks(data, timeline, 1)[0].state, "active");
  assert.equal(bottlenecks(data, timeline, 2)[0].state, "past");
  assert.equal(bottlenecks(data, timeline, 2)[0].duration.ms, 300);
  for (const end of [
    ref(99),
    ref(1),
    { session: "other", recordSequence: 1 },
  ]) {
    const note = bottlenecks(
      { bottlenecks: [{ start: ref(2), end }] },
      timeline,
      3,
    )[0];
    assert.equal(note.state, "unknown");
    assert.equal(note.duration.ms, null);
  }
  assert.deepEqual(bottlenecks({}, timeline, 0), []);
});

test("trace anchors resolve only requests, never future responses", () => {
  const timeline = rows({
    requests: [
      {
        request: row("model-payload", 100, { state: "request", traceId: 8 }),
        responses: [
          row("model-payload", 500, { state: "completed", traceId: 8 }),
        ],
      },
    ],
    events: [],
  });
  assert.equal(
    evidencePosition(timeline, { session: "fixture", traceId: 8 }),
    0,
  );
  assert.equal(
    evidencePosition(timeline, { session: "other", traceId: 8 }),
    -1,
  );
});
test("explicit locator and semantic-router prompts identify lanes independently of image source", () => {
  for (const [prompt, expected] of [
    ["Locate exactly one requested visible object in the image", "verify"],
    ["Classify the FULL latest turn. Return JSON", "bus"],
    [
      "Independently interpret the FULL latest owner request for the screen overlay",
      "bus",
    ],
    [
      "Decide whether the latest owner message actually requests the proposed SCREEN DRAWING effect",
      "bus",
    ],
    ["You are in the screen drawing skill, not desktop control", "brain"],
  ]) {
    const request = row("model-payload", 0, {
      interactionSource: "camera",
      requestProfile: "fast",
      requestBody: {
        body: { messages: [{ role: "system", content: prompt }] },
      },
    });
    assert.equal(lane(request), expected);
    assert.equal(
      lane(row("model-request", 1, { state: "completed" }), request),
      expected,
    );
  }
  assert.equal(lane(row("location-hint", 0, { state: "shown" })), "hand");
  assert.equal(
    lane(row("ink", 0, { state: "prepared", stage: "intent" })),
    "bus",
  );
  assert.equal(
    lane(row("ink", 0, { state: "started", stage: "renderer" })),
    "hand",
  );
  assert.equal(
    lane(
      row("location-hint", 0, { state: "failed", reason: "render-timeout" }),
    ),
    "hand",
  );
});
test("review distinguishes passive eyes, independent verifier, foreground brain and mouth", () => {
  assert.equal(
    lane(
      row("model-payload", 0, {
        interactionSource: "screen",
        requestProfile: "fast",
      }),
    ),
    "screen",
  );
  assert.equal(
    lane(row("model-payload", 0, { interactionSource: "camera" })),
    "camera",
  );
  assert.equal(
    lane(
      row("model-payload", 0, {
        interactionSource: "voice",
        requestProfile: "task",
      }),
    ),
    "brain",
  );
  const verifier = row("model-payload", 0, {
    requestBody: {
      body: {
        messages: [{ role: "system", content: "Read-only arrival check." }],
      },
    },
  });
  assert.equal(lane(verifier), "verify");
  assert.equal(
    lane(row("model-payload", 5, { state: "completed" }), verifier),
    "verify",
  );
  assert.equal(lane(row("voice-playback", 0)), "mouth");
  assert.equal(lane(row("voice-admission", 0, { state: "rejected" })), "ear");
  assert.equal(
    lane(row("model-payload", 0, { requestProfile: "fast" })),
    "unknown",
  );
});
test("historical cursor never borrows future results or treats concurrent POST as one request", () => {
  const request = row("model-payload", 10, {
    state: "request",
    traceId: 1,
    requestProfile: "task",
  });
  const request2 = row("model-payload", 12, {
    state: "request",
    traceId: 2,
    requestProfile: "task",
  });
  const response = row("model-payload", 30, { state: "cancelled", traceId: 1 });
  const data = {
    requests: [
      { request, responses: [response] },
      { request: request2, responses: [] },
    ],
    events: [{ record: row("voice-admission", 5, { state: "valid" }) }],
  };
  const timeline = rows(data);
  const state = (n, id) => snapshot(timeline, n).find((s) => s.id === id);
  assert.equal(state(0, "brain").latest, undefined);
  assert.equal(state(2, "brain").pending.length, 2);
  assert.equal(state(3, "brain").pending.length, 1);
  assert.equal(state(3, "brain").latest.record.state, "cancelled");
  assert.equal(state(3, "camera").latest, undefined);
});
test("no-model cases preserve rejection evidence and an empty brain lane", () => {
  const data = {
    requests: [],
    events: [
      {
        record: row("voice-admission", 5, {
          state: "rejected",
          reason: "voiceprint",
        }),
      },
    ],
  };
  const states = snapshot(rows(data), 0);
  assert.equal(
    states.find((s) => s.id === "ear").latest.record.reason,
    "voiceprint",
  );
  assert.equal(states.find((s) => s.id === "brain").latest, undefined);
});

test("voiceprint, webpage prewarm and memory requests have explicit owners", () => {
  assert.equal(lane(row("voiceprint", 0, { state: "valid" })), "ear");
  assert.equal(lane(row("web", 0, { state: "ready" })), "screen");
  assert.equal(
    lane(row("model-request", 0, { requestProfile: "summary" })),
    "brain",
  );
  assert.equal(
    lane(
      row("model-payload", 0, {
        requestProfile: "task",
        interactionSource: "camera",
      }),
    ),
    "brain",
  );
  assert.equal(lane(row("never-recorded-role", 0)), "unknown");
  assert.equal(
    lane(
      row("model-request", 0, {
        requestProfile: "fast",
        requestBody: {
          body: {
            messages: [
              {
                content:
                  "Images include same-frame detail. Independently verify ONE dispatched desktop step.",
              },
            ],
          },
        },
      }),
    ),
    "verify",
  );
  assert.equal(
    lane(row("model-request", 0, { requestProfile: "deliberate" })),
    "slow",
  );
  assert.equal(
    lane(
      row("task-feedback", 0, { taskPhase: "loop", loopLane: "supervision" }),
    ),
    "slow",
  );
  assert.equal(
    lane(
      row("task-feedback", 0, { taskPhase: "loop", attentionMode: "detail" }),
    ),
    "verify",
  );
  assert.equal(
    lane(row("step-feedback", 0, { stepPhase: "reviewing" })),
    "verify",
  );
});

test("system speech, translation and ASR events do not masquerade as microphone commands", () => {
  for (const record of [
    row("caption", 0, { source: "system-audio" }),
    row("voice-segment", 0, { interactionSource: "system" }),
    row("local-speech", 0, {
      localSpeechMode: "asr",
      interactionSource: "system",
    }),
    row("model-request", 0, {
      requestProfile: "fast",
      interactionSource: "system",
    }),
  ])
    assert.equal(lane(record), "system");
  assert.equal(
    lane(
      row("local-speech", 0, {
        localSpeechMode: "tts",
        interactionSource: "system",
      }),
    ),
    "mouth",
  );
});

test("audio audit distinguishes segment starts, capture starts and empty final receipts", () => {
  const note = evidenceNotes({
    events: [
      {
        record: row("system-audio", 0, {
          stage: "system-audio",
          state: "started",
        }),
      },
      {
        record: row("system-audio", 1, {
          stage: "recognizer",
          state: "started",
        }),
      },
      {
        record: row("system-audio", 2, {
          state: "waiting",
          reason: "no-transcript",
        }),
      },
      {
        record: row("system-audio", 3, {
          state: "skipped",
          reason: "no-transcript",
          durationMs: 90,
        }),
      },
      {
        record: row("system-audio", 4, {
          stage: "recognizer",
          state: "completed",
          captionChars: 8,
        }),
      },
      {
        record: row("system-audio", 5, {
          stage: "model",
          state: "completed",
          reason: "media-context-read",
          captionChars: 8,
        }),
      },
    ],
  })[0];
  assert.match(note.text, /1 次系统音分段开始、1 个空段、1 个非空识别完成回执/);
  assert.match(note.text, /另有 1 次显式媒体上下文读取/);
  assert.match(note.text, /中位数 90 ms/);
  assert.match(note.text, /不等于引擎重启/);
  assert.match(evidenceNotes({ events: [] })[0].text, /不能据此判断.*已关闭/);
});

test("same observation context is reported as repetition candidate, not identical screenshots", () => {
  const requests = [1, 2].map((id) => ({
    request: row("model-payload", id, {
      traceId: id,
      state: "request",
      interactionSource: "screen",
      requestBody: {
        body: {
          messages: [
            {
              role: "system",
              content: "Observe the single labeled visual source.",
            },
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    key: "same-context",
                    frame: { sequence: id },
                  }),
                },
              ],
            },
          ],
        },
      },
    }),
    responses: [],
  }));
  const note = evidenceNotes({ requests })[1];
  assert.match(note.text, /2 次桌面后台观察 POST/);
  assert.match(note.text, /同一上下文最多出现 2 次/);
  assert.match(note.text, /不能直接算成重复请求/);
});

const pair = (traceId, start, end, fields = {}, state = "completed") => ({
  request: row("model-payload", start, {
    state: "request",
    traceId,
    ...fields,
  }),
  responses:
    end === null
      ? []
      : [
          row("model-payload", end, {
            state,
            traceId,
            ...(fields.session ? { session: fields.session } : {}),
          }),
        ],
});

test("pending eyes and planner persist when another lane records an event", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, 100, { interactionSource: "screen" }),
      pair(2, 20, 80, { requestProfile: "task" }, "cancelled"),
      pair(3, 30, 90, { interactionSource: "camera" }, "failed"),
    ],
    events: [{ record: row("voice-partial", 40) }],
  });
  const peak = concurrencyPeak(timeline);
  assert.equal(peak.at, 30);
  assert.equal(peak.until, 80);
  assert.deepEqual(peak.lanes, ["screen", "brain", "camera"]);
  assert.equal(peak.requests.length, 3);
  const states = snapshot(timeline, peak.position + 1);
  assert.equal(timeline[peak.position + 1].lane, "ear");
  assert.equal(states.flatMap((s) => s.running).length, 3);
  assert.equal(states.filter((s) => s.running.length).length, 3);
  assert.equal(snapshot(timeline, 4).flatMap((s) => s.running).length, 2);
  assert.equal(snapshot(timeline, 5).flatMap((s) => s.running).length, 1);
  assert.equal(snapshot(timeline, 6).flatMap((s) => s.running).length, 0);
});

test("missing or non-terminal receipts never turn into evidence of parallel work", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, null, { interactionSource: "screen" }),
      pair(2, 20, 80, { requestProfile: "task" }),
    ],
    events: [
      { record: row("model-payload", 30, { traceId: 1, state: "headers" }) },
      { record: row("model-payload", 35, { state: "request" }) },
    ],
  });
  const states = snapshot(timeline, 3);
  assert.equal(states.flatMap((s) => s.running).length, 1);
  assert.equal(states.flatMap((s) => s.unpaired).length, 1);
  assert.equal(concurrencyPeak(timeline).requests.length, 1);
  assert.equal(requestIntervals(timeline).length, 2);
  assert.equal(
    states.find((s) => s.id === "screen").pending[0].record.traceId,
    1,
  );
});

test("same trace number in separate sessions cannot close or inflate another session", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, 100, { session: "A", interactionSource: "screen" }),
      pair(1, 20, 30, { session: "B", requestProfile: "task" }),
    ],
  });
  assert.equal(requestIntervals(timeline).length, 2);
  assert.equal(concurrencyPeak(timeline).requests.length, 1);
  const states = snapshot(timeline, 2);
  assert.equal(states.find((s) => s.id === "screen").running.length, 1);
  assert.equal(states.find((s) => s.id === "brain").running.length, 0);
});

test("sequential and zero-duration receipts do not show positive overlap", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, 20, { interactionSource: "screen" }),
      pair(2, 20, 30, { requestProfile: "task" }),
      pair(3, 20, 20, { interactionSource: "camera" }),
    ],
  });
  assert.equal(concurrencyPeak(timeline).requests.length, 1);
  assert.equal(concurrencyPeak([]), null);
});

test("same-lane fanout counts requests separately but not as extra lanes", () => {
  const timeline = rows({
    requests: [
      pair(1, 10, 80, { interactionSource: "screen" }),
      pair(2, 20, 100, { requestProfile: "task" }),
      pair(3, 20, 90, { requestProfile: "task" }),
    ],
  });
  const peak = concurrencyPeak(timeline);
  assert.equal(peak.requests.length, 3);
  assert.deepEqual(peak.lanes, ["screen", "brain"]);
  assert.equal(
    snapshot(timeline, peak.position).flatMap((s) => s.running).length,
    3,
  );
});

test("conflicting starts are shown as unpaired instead of manufactured intervals", () => {
  const timeline = rows({
    requests: [pair(1, 10, 80, { interactionSource: "screen" })],
    events: [
      {
        record: row("model-payload", 15, {
          traceId: 1,
          state: "request",
          interactionSource: "screen",
        }),
      },
    ],
  });
  assert.equal(requestIntervals(timeline)[0].ambiguous, true);
  assert.equal(concurrencyPeak(timeline), null);
  assert.equal(snapshot(timeline, 1).flatMap((s) => s.unpaired).length, 1);
});

test("completion evidence belongs to the eye, finalization and blockers belong to the bus", () => {
  assert.equal(
    lane(row("task-feedback", 0, { taskPhase: "evidence" })),
    "verify",
  );
  for (const taskPhase of ["intent", "completed", "blocked"])
    assert.equal(lane(row("task-feedback", 0, { taskPhase })), "bus");
});
