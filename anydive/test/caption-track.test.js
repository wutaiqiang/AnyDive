const test = require("node:test");
const assert = require("node:assert/strict");
const { CaptionTrack, similarity } = require("../app/caption-track");

test("a subtitle is surfaced only after it holds for consecutive samples", () => {
  const track = new CaptionTrack({ stable: 2 });
  assert.equal(track.push("so the next thing", 0), null);
  assert.equal(track.push("so the next thing", 500), "so the next thing");
  assert.equal(track.push("so the next thing", 1000), null);
});

test("OCR jitter on the same line is not read twice", () => {
  const track = new CaptionTrack({ stable: 2 });
  assert.equal(track.push("welcome back to the channel", 0), null);
  assert.equal(
    track.push("welcome back to the channel", 500),
    "welcome back to the channel",
  );
  assert.equal(track.push("welcome back to the channel.", 1000), null);
  assert.equal(track.push("welcome back to the channel.", 1500), null);
});

test("a new line replaces the previous one only once it is stable", () => {
  const track = new CaptionTrack({ stable: 2 });
  track.push("first line of the video", 0);
  assert.equal(
    track.push("first line of the video", 500),
    "first line of the video",
  );
  assert.equal(track.push("and this is the second line", 1000), null);
  assert.equal(
    track.push("and this is the second line", 1500),
    "and this is the second line",
  );
});

test("blank frames reset the candidate and expire a repeated line", () => {
  const track = new CaptionTrack({ stable: 2, silence: 2, keep: 3000 });
  track.push("hello there", 0);
  assert.equal(track.push("hello there", 500), "hello there");
  track.push("", 1000);
  track.push("", 1500);
  // The same line is still suppressed right after a brief OCR miss.
  assert.equal(track.push("hello there", 2000), null);
  // After a long quiet gap the line may be spoken again.
  for (let now = 3000; now <= 5500; now += 500) track.push("", now);
  track.push("hello there", 6000);
  assert.equal(track.push("hello there", 6500), "hello there");
});

test("similarity compares normalized text", () => {
  assert.equal(similarity("hello world", "hello world"), 1);
  assert.ok(similarity("hello world", "hello worlds") > 0.9);
  assert.ok(similarity("hello world", "goodbye") < 0.5);
});

test("a single noisy read between matching frames does not restart stability", () => {
  const track = new CaptionTrack({ stable: 2, window: 1500 });
  assert.equal(track.push("hello world", 0, 0.9), null);
  assert.equal(track.push("xxx yyy zzz", 300, 0.4), null);
  assert.equal(track.push("hello world", 600, 0.9), "hello world");
});

test("the clearest read in a matching cluster is surfaced", () => {
  const track = new CaptionTrack({ stable: 2 });
  assert.equal(track.push("hello world", 0, 0.7), null);
  assert.equal(track.push("Hello, world!", 300, 0.97), "Hello, world!");
});
