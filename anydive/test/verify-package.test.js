const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const asar = require("@electron/asar");
const { Arch } = require("builder-util");
const verifyPackage = require("../scripts/verify-package");

async function fixture(
  t,
  { platform = "darwin", cpu = "arm64", omit, legacy } = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-package-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = path.join(root, "source");
  const appOutDir = path.join(root, "output");
  const resources = path.join(
    appOutDir,
    platform === "darwin" ? "AnyDive.app/Contents/Resources" : "resources",
  );
  fs.mkdirSync(resources, { recursive: true });
  fs.cpSync(path.join(__dirname, "../app"), path.join(source, "app"), {
    recursive: true,
  });
  const build = require("../scripts/build-info").buildInfo({}, () =>
    "a".repeat(40),
  );
  t.mock.method(require("../scripts/build-info"), "buildInfo", () => build);
  fs.writeFileSync(
    path.join(source, "app/build-info.json"),
    JSON.stringify(build),
  );
  fs.writeFileSync(
    path.join(source, "package.json"),
    JSON.stringify({ name: "anydive", version: "0.1.0" }),
  );
  // Exercise the real ASAR reader and afterPack hook with current app sources.
  // Asset payloads and native compilation are outside this manifest regression.
  for (const file of [
    "assets/icon.png",
    "assets/tray.png",
    "assets/trayTemplate.png",
    "assets/trayTemplate@2x.png",
    "assets/silero_vad.onnx",
    "assets/silero-license.txt",
    "assets/campplus_zh_en_fp16.onnx",
    "assets/campplus-license.txt",
    "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
    "node_modules/tesseract-wasm/dist/tesseract-core.wasm",
    "node_modules/tesseract-wasm/dist/tesseract-core-fallback.wasm",
    "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
    "node_modules/undici/package.json",
  ]) {
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "");
  }
  if (omit) fs.rmSync(path.join(source, omit));
  if (legacy) fs.writeFileSync(path.join(source, "app/controls/worker.js"), "");
  if (platform === "darwin") {
    t.mock.method(require("node:child_process"), "execFileSync", () =>
      Buffer.alloc(0),
    );
    const native = path.join(
      resources,
      "app.asar.unpacked/node_modules/@koromix",
      `koffi-darwin-${cpu}/darwin_${cpu}/koffi.node`,
    );
    fs.mkdirSync(path.dirname(native), { recursive: true });
    fs.writeFileSync(native, "");
  }
  const archive = path.join(resources, "app.asar");
  await asar.createPackage(source, archive);
  return {
    archive,
    verify: () =>
      verifyPackage({
        appOutDir,
        electronPlatformName: platform,
        arch: Arch[cpu],
        packager: { appInfo: { productFilename: "AnyDive" } },
      }),
  };
}

for (const [platform, cpu] of [
  ["darwin", "arm64"],
  ["darwin", "x64"],
  ["linux", "x64"],
])
  test(`package verification accepts current AX process entries without the retired worker (${platform}/${cpu})`, async (t) => {
    const f = await fixture(t, { platform, cpu });
    const entries = asar.listPackage(f.archive);
    assert(entries.includes("/app/controls/helper.js"));
    assert(entries.includes("/app/controls/mac-process.js"));
    assert(!entries.includes("/app/controls/worker.js"));
    await f.verify();
  });

for (const file of ["helper.js", "mac-process.js"])
  test(`package verification rejects a missing AX ${file}`, async (t) => {
    const f = await fixture(t, { omit: "app/controls/" + file });
    await assert.rejects(f.verify, {
      message: "Missing application file: /app/controls/" + file,
    });
  });

test("a retired worker cannot substitute for the AX utility-process helper", async (t) => {
  const f = await fixture(t, { omit: "app/controls/helper.js", legacy: true });
  await assert.rejects(f.verify, {
    message: "Missing application file: /app/controls/helper.js",
  });
});
