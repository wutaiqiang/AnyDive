const test = require("node:test");
const assert = require("node:assert/strict");
const festiveArt = require("../app/festive-art");

test("festive art exposes whitelisted tree and heart artwork", () => {
  assert.deepEqual(festiveArt.shapes, ["tree", "heart"]);
  assert.equal(festiveArt.normalize("Christmas Tree"), "tree");
  assert.equal(festiveArt.normalize("love"), "heart");
  assert.equal(festiveArt.normalize("rocket"), null);
  assert.match(festiveArt.markup("tree"), /class="treeStar"/);
  assert.match(festiveArt.markup("tree"), /class="ornament/);
  assert.match(festiveArt.markup("heart"), /class="heartOutline"/);
  assert.match(festiveArt.markup("heart"), /class="heartFill"/);
  assert.equal(festiveArt.markup("rocket"), "");
});

test("festive art creates compact call artwork without accepting arbitrary markup", () => {
  const node = {
    className: "",
    dataset: {},
    attributes: {},
    innerHTML: "",
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  };
  const document = { createElement: () => node };
  const created = festiveArt.createElement("heart", {
    compact: true,
    document,
  });
  assert.equal(created, node);
  assert.equal(node.className, "festiveArt heart compact");
  assert.equal(node.dataset.shape, "heart");
  assert.equal(node.attributes.role, "img");
  assert.equal(node.attributes["aria-label"], "Heart");
  assert.match(node.innerHTML, /class="heartOutline"/);
  assert.equal(
    festiveArt.createElement("<svg onload=alert(1)>", { document }),
    null,
  );
});
