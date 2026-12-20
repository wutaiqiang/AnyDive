// This script is bundled with @electron/asar for an offline trial updater. It
// runs with the installed app's Electron in Node mode, so npm is not required.
process.noAsar = true;
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync, spawnSync } = require("node:child_process");
const asar = require("@electron/asar");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function prepareArchive(original, payload, output) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(payload, "manifest.json")),
  );
  const pkg = JSON.parse(asar.extractFile(original, "package.json"));
  if (pkg.name !== "anydive")
    throw Error("This is not an AnyDive application.");
  for (const [name, version] of Object.entries(manifest.dependencies)) {
    if (pkg.dependencies?.[name] !== version)
      throw Error(
        "This trial needs the macOS Preview 2 runtime. Please update AnyDive first.",
      );
  }
  for (const file of manifest.files) {
    if (
      !/^app\/[A-Za-z0-9_./-]+$/.test(file.path) ||
      file.path.split("/").includes("..")
    )
      throw Error("Invalid trial file path.");
    const source = path.join(payload, file.path);
    if (
      !fs.lstatSync(source).isFile() ||
      hash(fs.readFileSync(source)) !== file.sha256
    )
      throw Error("Trial file checksum mismatch: " + file.path);
  }
  const unpacked = [];
  function collect(entry, prefix = "", inherited = false) {
    for (const [name, child] of Object.entries(entry.files || {})) {
      const relative = prefix + name;
      const outside = inherited || child.unpacked;
      if (child.files) collect(child, relative + "/", outside);
      else if (outside)
        unpacked.push("**/" + relative.replace(/[?*\[\]{}()!+@]/g, "\\$&"));
    }
  }
  collect(asar.getRawHeader(original).header);
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-archive-"));
  try {
    asar.extractAll(original, scratch);
    fs.rmSync(path.join(scratch, "app"), { recursive: true, force: true });
    for (const file of manifest.files) {
      const destination = path.join(scratch, file.path);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.copyFileSync(path.join(payload, file.path), destination);
    }
    await asar.createPackageWithOptions(scratch, output, {
      unpack:
        unpacked.length > 1 ? "{" + unpacked.join(",") + "}" : unpacked[0],
    });
    for (const file of manifest.files)
      if (hash(asar.extractFile(output, file.path)) !== file.sha256)
        throw Error("Trial archive verification failed: " + file.path);
    return hash(asar.getRawHeader(output).headerString);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

async function install(source, payload) {
  if (process.platform !== "darwin")
    throw Error("Run this installer on your Mac.");
  const original = fs.realpathSync(source);
  if (!original.endsWith(".app"))
    throw Error("Select the installed AnyDive.app.");
  execFileSync("/usr/bin/codesign", [
    "--verify",
    "--deep",
    "--strict",
    original,
  ]);
  const applications = path.join(os.homedir(), "Applications");
  fs.mkdirSync(applications, { recursive: true });
  const destination = path.join(
    applications,
    "AnyDive Trial " + Date.now() + ".app",
  );
  if (fs.existsSync(destination))
    throw Error("Trial destination already exists.");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-trial-"));
  let copied = false;
  try {
    const rebuilt = path.join(temporary, "app.asar");
    const digest = await prepareArchive(
      path.join(original, "Contents/Resources/app.asar"),
      payload,
      rebuilt,
    );
    execFileSync("/usr/bin/ditto", [original, destination]);
    copied = true;
    const resources = path.join(destination, "Contents/Resources");
    fs.copyFileSync(rebuilt, path.join(resources, "app.asar"));
    const unpacked = path.join(resources, "app.asar.unpacked");
    fs.rmSync(unpacked, { recursive: true, force: true });
    if (fs.existsSync(rebuilt + ".unpacked"))
      fs.cpSync(rebuilt + ".unpacked", unpacked, { recursive: true });
    const plist = path.join(destination, "Contents/Info.plist");
    const integrity = ":ElectronAsarIntegrity:Resources/app.asar";
    const existing = spawnSync("/usr/libexec/PlistBuddy", [
      "-c",
      "Print " + integrity,
      plist,
    ]);
    if (existing.status === 0) {
      execFileSync("/usr/libexec/PlistBuddy", [
        "-c",
        "Set " + integrity + ":algorithm SHA256",
        plist,
      ]);
      execFileSync("/usr/libexec/PlistBuddy", [
        "-c",
        "Set " + integrity + ":hash " + digest,
        plist,
      ]);
    }
    execFileSync("/usr/bin/codesign", [
      "--force",
      "--sign",
      "-",
      "--preserve-metadata=entitlements,flags",
      destination,
    ]);
    execFileSync("/usr/bin/codesign", [
      "--verify",
      "--deep",
      "--strict",
      destination,
    ]);
    return destination;
  } catch (error) {
    if (copied) fs.rmSync(destination, { recursive: true, force: true });
    throw error;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

if (require.main === module)
  install(
    process.argv[2] || "/Applications/AnyDive.app",
    path.dirname(process.argv[1]),
  )
    .then((destination) => {
      console.log("试用副本已生成 / Trial created:\n" + destination);
      console.log(
        "原应用保持原样。退出原应用后，再打开试用副本。\nQuit the original app before opening the trial.",
      );
      execFileSync("/usr/bin/open", ["-R", destination]);
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });

module.exports = { prepareArchive };
