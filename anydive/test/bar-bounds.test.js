const test = require("node:test");
const { geometry: orb } = require("../app/orb-composer");
const assert = require("node:assert/strict");
const { compact, BarBounds } = require("../app/bar-bounds");

const area = { x: -1440, y: 30, width: 1440, height: 850 };

test("the command bar is compact, settings expand around the same center", () => {
  const bar = new BarBounds();
  const initial = bar.place(area, null, 0);
  assert.deepEqual(initial, { x: -900, y: 42, width: 360, height: 62 });
  const settings = bar.place(area, initial, 622, true);
  assert.deepEqual(settings, { x: -960, y: 42, width: 480, height: 622 });
  assert.deepEqual(bar.place(area, settings, 61.5), initial);
});

test("a reply or settings near a display edge never loses the dragged position", () => {
  const bar = new BarBounds();
  const dragged = { x: -360, y: 818, ...compact };
  const answer = bar.place(area, dragged, 211);
  assert.equal(answer.y, 669);
  const settings = bar.place(area, answer, 622, true);
  assert.deepEqual(settings, { x: -480, y: 258, width: 480, height: 622 });
  assert.deepEqual(bar.place(area, settings, compact.height), dragged);
});

test("dragging Settings to another screen updates the anchor", () => {
  const bar = new BarBounds();
  const settings = bar.place(area, null, 590, true);
  const other = { x: 0, y: -900, width: 1600, height: 900 };
  const moved = { ...settings, x: 300, y: -777 };
  assert.deepEqual(bar.place(other, moved, 62), {
    x: 360,
    y: -777,
    ...compact,
  });
});

test("clamp to usable space on a small display", () => {
  const small = { x: 0, y: 22, width: 350, height: 514 };
  assert.deepEqual(new BarBounds().place(small, null, 800, true), small);
});

test("measured content and the user width widen the compact bar", () => {
  const bar = new BarBounds();
  const initial = bar.place(area, null, 0);
  const content = bar.place(area, initial, 0, false, "mac", undefined, {
    min: 470,
  });
  assert.equal(content.width, 470);
  const preferred = bar.place(area, content, 0, false, "mac", undefined, {
    min: 470,
    preferred: 620,
  });
  assert.equal(preferred.width, 620);
  assert.equal(bar.place(area, preferred, 600, true).width, 480);
  assert.equal(bar.place(area, preferred, 64, false, "orb").width, orb.width);
  assert.equal(
    bar.place(area, preferred, 0, false, "mac", 478, {
      min: 0,
      preferred: 620,
    }).width,
    478,
  );
  assert.equal(
    bar.place(area, preferred, 0, false, "mac", undefined, {
      min: 0,
      preferred: 5000,
    }).width,
    area.width,
  );
});

test("window width may use the work area and shrink below the default without changing height", () => {
  const bar = new BarBounds();
  let b;
  for (const width of [478, 1200, 360, 1000, 400]) {
    b = bar.place(area, b, 210, false, "replies", undefined, {
      min: 360,
      preferred: width,
    });
    assert.equal(b.width, width);
    assert.equal(b.height, 210);
  }
  assert.equal(bar.place(area, b, 210, false, "mac", 1200).width, 1200);
});

test("repeated expansion and contraction do not ratchet the minimum or lose the anchor", () => {
  const bar = new BarBounds();
  let b = bar.place(area, null, 0);
  const center = b.x + b.width / 2;
  for (const width of [700, 900, 620, 470, 700, 470]) {
    b = bar.place(area, b, 180, false, "mac", undefined, {
      min: 470,
      preferred: width,
    });
    assert.equal(b.width, width);
    assert.equal(b.x + b.width / 2, center);
  }
});
test("settings can resize independently and video heights can grow and shrink", () => {
  const bar = new BarBounds();
  let b = bar.place(area, null, 500, true, "mac", undefined, {
    preferred: 700,
  });
  assert.equal(b.width, 700);
  b = bar.place(area, b, 300, true, "mac", undefined, { preferred: 420 });
  assert.equal(b.width, 420);
  assert.equal(b.height, 300);
  b = bar.place(area, b, 260, false, "mac", 398);
  assert.equal(b.width, 398);
  assert.equal(b.height, 260);
  b = bar.place(area, b, 600, false, "mac", 700);
  assert.equal(b.width, 700);
  assert.equal(b.height, 600);
});

test("manual height exceeds the automatic 670 cap, clamps to work area and can shrink again", () => {
  const bar = new BarBounds();
  const screen = { x: -1920, y: 30, width: 1920, height: 1050 };
  for (const settings of [false, true]) {
    let b;
    for (const height of [800, 1000, 2000, 300]) {
      b = bar.place(screen, b, height, settings, "mac", undefined, {
        preferred: 700,
        manualHeight: true,
      });
      assert.equal(b.height, Math.min(height, screen.height));
      assert.equal(b.width, 700);
      assert(b.y >= screen.y && b.y + b.height <= screen.y + screen.height);
    }
    assert.equal(bar.place(screen, b, 1400, settings).height, 670);
  }
  assert.equal(
    bar.place(screen, null, 1400, false, "orb", undefined, {
      manualHeight: true,
    }).height,
    124,
  );
});
