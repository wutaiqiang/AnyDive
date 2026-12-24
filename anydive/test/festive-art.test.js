const test = require("node:test");
const assert = require("node:assert/strict");
const festiveArt = require("../app/festive-art");

test("festive art exposes whitelisted tree and heart artwork", () => {
  assert.deepEqual(festiveArt.shapes, ["tree", "heart", "text"]);
  assert.equal(festiveArt.normalize("Christmas Tree"), "tree");
  assert.equal(festiveArt.normalize("love"), "heart");
  assert.equal(festiveArt.normalize("rocket"), null);
  assert.match(festiveArt.markup("tree"), /class="treeStar"/);
  assert.match(festiveArt.markup("tree"), /class="ornament/);
  assert.match(festiveArt.markup("heart"), /class="heartOutline"/);
  assert.match(festiveArt.markup("heart"), /class="heartFill"/);
  assert.match(festiveArt.markup("text", "张伟"), /class="nameChar"/);
  assert.match(festiveArt.markup("text", "张伟"), /张/);
  assert.match(festiveArt.markup("text", "张伟"), /伟/);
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
  const nameNode = {
    className: "",
    dataset: {},
    attributes: {},
    innerHTML: "",
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  };
  const nameDocument = { createElement: () => nameNode };
  const name = festiveArt.createElement("text", {
    text: "<img src=x>&张伟",
    document: nameDocument,
  });
  assert.equal(name, nameNode);
  assert.equal(nameNode.className, "festiveArt text");
  assert.match(nameNode.innerHTML, /class="nameChar"/);
  assert.ok(nameNode.innerHTML.includes("&lt;"));
  assert.ok(nameNode.innerHTML.includes("&gt;"));
  assert.ok(nameNode.innerHTML.includes("&amp;"));
  assert.ok(nameNode.innerHTML.includes("张"));
  assert.ok(nameNode.innerHTML.includes("伟"));
  assert.ok(!nameNode.innerHTML.includes("<img"));
  assert.ok(!nameNode.innerHTML.includes("src=x>"));
  assert.equal(
    festiveArt.createElement("text", { document: nameDocument }),
    null,
  );
  assert.equal(festiveArt.normalizeText("一".repeat(17)), "");
});
