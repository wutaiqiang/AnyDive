const { execFile } = require("node:child_process");

// Only a category leaves this module: never certificate names, paths, hashes
// or raw codesign output. This describes signing, not notarization/validation.
function signatureKind(output) {
  if (/^Signature=adhoc\s*$/m.test(output)) return "adhoc";
  if (/^Authority=.+$/m.test(output)) return "signed";
  if (/code object is not signed at all/i.test(output)) return "unsigned";
  return "unknown";
}

function inspectSigning(app, run = execFile) {
  if (!app.isPackaged) return Promise.resolve("development");
  return new Promise((resolve) => {
    try {
      run(
        "/usr/bin/codesign",
        ["--display", "--verbose=4", process.execPath],
        { timeout: 1500, maxBuffer: 32768, encoding: "utf8" },
        (error, stdout, stderr) =>
          resolve(error && !stderr ? "unknown" : signatureKind(stderr || "")),
      );
    } catch {
      resolve("unknown");
    }
  });
}

function assertSigningContinuity(previous, selected) {
  if (!selected && signatureKind(previous) === "signed")
    throw Error("Refusing to replace an identity-signed bundle with ad hoc.");
  // An unreadable predecessor is not evidence that it was ad hoc.
  if (!selected && signatureKind(previous) === "unknown")
    throw Error("Could not determine the previous bundle's signing identity.");
}

module.exports = { signatureKind, inspectSigning, assertSigningContinuity };
