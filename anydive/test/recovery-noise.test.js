const test = require("node:test");
const assert = require("node:assert/strict");
const { runCase, scenarios } = require("../scripts/eval-recovery-noise");

for (const name of Object.keys(scenarios))
  test("noisy recovery: " + name, async () => {
    for (let seed = 1; seed <= 32; seed++) {
      const result = await runCase(name, seed);
      assert.equal(result.status, "passed", JSON.stringify(result));
    }
  });
