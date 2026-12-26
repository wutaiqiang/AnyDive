const test = require("node:test");
const assert = require("node:assert/strict");
const { inkBox, safeArea, letteringRegion } = require("../app/ink-layout");
const { artwork, lettering, isLetteringText } = require("../app/ink-art");
const { intent, instructions } = require("../app/screen-ink-tool");
const { command, validScene } = require("../app/screen-ink");
const { resolveLetteringRequest } = require("../app/lettering-request");
const bounds = { x: -1200, y: 0, width: 1200, height: 800 };
test("Chinese is real offline stroke geometry, not romanization or a text glyph", () => {
  const text = "圣诞快乐！AnyDive";
  const parsed = command(`在屏幕上写“${text}”`);
  assert.equal(parsed.text, text);
  assert.equal(
    resolveLetteringRequest(parsed, () => {
      throw Error("must not romanize");
    }).text,
    text,
  );
  const req = intent({ requests: [{ action: "art", kind: "letters", text }] });
  assert.equal(req.text, text);
  assert.match(instructions, /NEVER romanize/);
  const strokes = artwork(req, bounds).map((s, i) => ({ ...s, id: i + 1 }));
  assert(strokes.length > 25);
  assert(strokes.every((s) => s.path && !s.text));
  assert(validScene({ ...bounds, revision: 1, strokes }));
  assert.equal(isLetteringText("𰻞"), false);
  assert.throws(() => lettering("👻"), /unavailable/);
});
test("Chinese stroke order uses library medians and retains explicit pinyin conversion", () => {
  assert.equal(lettering("一二三").strokes.length, 6);
  assert.equal(lettering("圣诞快乐").strokes.length, 25);
  assert.equal(
    resolveLetteringRequest(
      { action: "art", kind: "letters", text: "你好", pinyin: true },
      () => ["ni", "hao"],
    ).text,
    "ni hao",
  );
  assert.equal(command("写中文然后点击微信"), null);
});
test("auto lettering is below a centered tree and remains inside the display work area", () => {
  const area = safeArea({
    bounds,
    workArea: { x: -1200, y: 25, width: 1200, height: 735 },
  });
  const tree = artwork({ kind: "tree" }, bounds);
  const request = { kind: "letters", text: "ABC" };
  const region = letteringRegion(request, bounds, tree, area);
  const treeBox = inkBox(tree, bounds);
  assert(region.y >= treeBox.y + treeBox.height);
  const letters = artwork({ ...request, region }, bounds);
  const captionBox = inkBox(letters, bounds);
  assert(captionBox.y > treeBox.y + treeBox.height - 12);
  assert(captionBox.y + captionBox.height <= 760);
  assert.deepEqual(command("在圣诞树下面写 ABC"), {
    action: "art",
    kind: "letters",
    text: "ABC",
    position: "below-tree",
  });
});
test("occupied bottom chooses a side rather than overlapping another finished drawing", () => {
  const area = safeArea({ bounds });
  const tree = artwork({ kind: "tree" }, bounds).map((s) => ({
    ...s,
    group: 1,
  }));
  const block = { group: 2, shape: "box", points: [0, 750, 1000, 1000] };
  const region = letteringRegion(
    { kind: "letters", text: "ABC" },
    bounds,
    [...tree, block],
    area,
  );
  const b = inkBox(tree, bounds);
  assert(region.x >= b.x + b.width || region.x + region.width <= b.x);
  assert(region.y + region.height <= 600);
});
test("a crowded screen fails atomically instead of shrinking text to illegibility", () => {
  assert.throws(
    () =>
      letteringRegion(
        { kind: "letters", text: "Hello" },
        bounds,
        [{ shape: "box", points: [0, 0, 1000, 1000] }],
        safeArea({ bounds }),
      ),
    /Not enough clear space/,
  );
});

test("Merry Christmas uses a single readable line instead of a forced two-line caption", () => {
  const { letteringForRegion } = require("../app/ink-art");
  const wide = letteringForRegion("Merry Christmas", {
    width: 1152,
    height: 150,
  });
  assert.equal(wide.height, 165);
  assert(wide.scale * 100 >= 60);
  const narrow = letteringForRegion("Merry Christmas", {
    width: 230,
    height: 350,
  });
  assert(narrow.height > 165);
  assert(narrow.scale * 100 >= 22);
});

test("mixed Chinese/numerals share visible cap height without stretching sparse characters or changing lowercase", () => {
  const { paths } = require("../app/hanzi-ink");
  const box = (strokes) => {
    const ps = strokes.flat().filter((c) => c.length >= 3);
    const xs = ps.map((c) => c[1]),
      ys = ps.map((c) => c[2]);
    return [
      Math.max(...xs) - Math.min(...xs),
      Math.max(...ys) - Math.min(...ys),
    ];
  };
  for (const char of "喜迎年") {
    const [w, h] = box(paths(char));
    assert(w >= 90 && w <= 100.01, char);
    assert(h >= 90 && h <= 100.01, char);
  }
  assert(box(paths("一"))[1] < 20, "a horizontal stroke stays horizontal");
  const drawing = lettering("喜迎2027年");
  assert.equal(drawing.width, 840);
  assert.equal(drawing.height, 165);
  assert.equal(lettering("Merry Christmas", 32).width, 1500);
});

test("relative lettering below ANY live path drawing uses its occupied bounds, not a Christmas special case", () => {
  const lion = [
    {
      pieceId: "4:0",
      group: 4,
      shape: "path",
      path: [
        ["M", 250, 150],
        ["L", 650, 550],
      ],
    },
  ];
  const request = {
    kind: "letters",
    text: "LION",
    position: "below-object",
    anchor: "4:0",
  };
  const region = letteringRegion(request, bounds, lion, safeArea({ bounds }));
  const occupied = inkBox(lion, bounds),
    written = inkBox(artwork({ ...request, region }, bounds), bounds);
  assert(region.y >= occupied.y + occupied.height);
  assert(written.y >= occupied.y + occupied.height - 12);
  assert.throws(
    () =>
      letteringRegion(
        { ...request, anchor: "3:0" },
        bounds,
        lion,
        safeArea({ bounds }),
      ),
    /no longer visible/,
  );
  const atBottom = [
    {
      ...lion[0],
      path: [
        ["M", 200, 100],
        ["L", 750, 970],
      ],
    },
  ];
  assert.throws(
    () => letteringRegion(request, bounds, atBottom, safeArea({ bounds })),
    /Not enough clear space/,
  );
});

test("absolute lettering also respects other objects; no overlap fallback when the requested corner is full", () => {
  const lion = [
    { pieceId: "4:0", group: 4, shape: "box", points: [0, 500, 600, 1000] },
  ];
  assert.throws(
    () =>
      letteringRegion(
        { kind: "letters", text: "LION", position: "bottom-left" },
        bounds,
        lion,
        safeArea({ bounds }),
      ),
    /Not enough clear space/,
  );
});

test("model tool exposes generic relative anchor ids and rejects missing or invented id syntax", () => {
  const request = {
    action: "art",
    kind: "letters",
    text: "LION",
    position: "below-object",
    anchor: "4:0",
    strokes: [],
  };
  assert.equal(intent({ requests: [request] }).anchor, "4:0");
  assert.match(instructions, /below the lion/);
  assert.throws(
    () => intent({ requests: [{ ...request, anchor: "" }] }),
    /Unsupported/,
  );
  assert.throws(
    () => intent({ requests: [{ ...request, anchor: "狮子" }] }),
    /Unsupported/,
  );
  assert.throws(
    () => intent({ requests: [{ ...request, position: "bottom-left" }] }),
    /Unsupported/,
  );
});
