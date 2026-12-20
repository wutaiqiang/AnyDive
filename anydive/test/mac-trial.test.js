const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const asar = require("@electron/asar");
const { prepareArchive } = require(
  process.env.ANYDIVE_TRIAL_MODULE || "../scripts/mac-trial",
);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("trial archive preserves assets and unpacked native libraries without modifying the installed app", async (t) => {
  if (process.platform === "win32")
    return t.skip(
      "The macOS trial updater is only supported on macOS; ASAR unpack globs differ on Windows.",
    );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-trial-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  const payload = path.join(root, "payload");
  function write(name, data) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  }
  const dependencies = { koffi: "^3.5.0" };
  write(
    "source/package.json",
    JSON.stringify({ name: "anydive", dependencies }),
  );
  write("source/app/main.js", "old app");
  write("source/assets/icon.png", "original icon");
  write(
    "source/node_modules/@koromix/koffi-darwin-arm64/koffi.node",
    "original native library",
  );
  write("source/node_modules/another/library.so", "another native library");
  const original = path.join(root, "original.asar");
  await asar.createPackageWithOptions(source, original, {
    unpack: "*.{node,so}",
  });
  const originalHash = hash(fs.readFileSync(original));
  write("payload/app/main.js", "updated app");
  write("payload/app/voice-input.js", "new component");
  const manifest = {
    dependencies,
    files: ["app/main.js", "app/voice-input.js"].map((file) => ({
      path: file,
      sha256: hash(fs.readFileSync(path.join(payload, file))),
    })),
  };
  write("payload/manifest.json", JSON.stringify(manifest));
  const output = path.join(root, "trial.asar");
  const digest = await prepareArchive(original, payload, output);
  assert.equal(hash(fs.readFileSync(original)), originalHash);
  assert.equal(
    asar.extractFile(output, "app/main.js").toString(),
    "updated app",
  );
  assert.equal(
    asar.extractFile(output, "app/voice-input.js").toString(),
    "new component",
  );
  assert.equal(
    asar.extractFile(output, "assets/icon.png").toString(),
    "original icon",
  );
  for (const file of [
    "node_modules/@koromix/koffi-darwin-arm64/koffi.node",
    "node_modules/another/library.so",
  ]) {
    assert.equal(asar.statFile(output, file).unpacked, true);
    assert.deepEqual(
      asar.extractFile(output, file),
      asar.extractFile(original, file),
    );
  }
  assert.equal(digest, hash(asar.getRawHeader(output).headerString));
  write("payload/app/main.js", "corrupt update");
  await assert.rejects(
    prepareArchive(original, payload, path.join(root, "invalid.asar")),
    /checksum/,
  );
  assert.equal(fs.existsSync(path.join(root, "invalid.asar")), false);
});
