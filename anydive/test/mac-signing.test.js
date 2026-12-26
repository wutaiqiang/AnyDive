const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {
  signatureKind,
  inspectSigning,
  assertSigningContinuity,
} = require("../app/mac-signing");

test("classify signatures without exposing certificate subject, team, digest or path", () => {
  assert.equal(
    signatureKind(
      "Executable=/PRIVATE/App\nSignature=adhoc\nTeamIdentifier=not set\n",
    ),
    "adhoc",
  );
  assert.equal(
    signatureKind(
      "Authority=Developer ID Application: PRIVATE (TEAM)\nCDHash=PRIVATE\n",
    ),
    "signed",
  );
  assert.equal(
    signatureKind("PRIVATE: code object is not signed at all"),
    "unsigned",
  );
  assert.equal(signatureKind("unexpected PRIVATE"), "unknown");
});

test("startup signature observation is bounded, local and does not read Keychain", async () => {
  assert.equal(
    await inspectSigning({ isPackaged: false }, () =>
      assert.fail("development must not spawn"),
    ),
    "development",
  );
  let count = 0;
  const result = await inspectSigning(
    { isPackaged: true },
    (file, args, opts, done) => {
      count++;
      assert.equal(file, "/usr/bin/codesign");
      assert.deepEqual(args, ["--display", "--verbose=4", process.execPath]);
      assert.equal(opts.timeout, 1500);
      assert.equal(opts.maxBuffer, 32768);
      done(null, "", "Authority=PRIVATE");
    },
  );
  assert.equal(count, 1);
  assert.equal(result, "signed");
  assert.equal(
    await inspectSigning({ isPackaged: true }, () => {
      throw Error("PRIVATE");
    }),
    "unknown",
  );
});

test("updates cannot silently downgrade either the actual live output or legacy signed output", () => {
  for (const selected of [null, undefined]) {
    assert.throws(
      () => assertSigningContinuity("Authority=Prior", selected),
      /identity-signed/,
    );
    assert.throws(
      () => assertSigningContinuity("Unreadable", selected),
      /determine/,
    );
    assert.doesNotThrow(() =>
      assertSigningContinuity("Signature=adhoc", selected),
    );
    assert.doesNotThrow(() =>
      assertSigningContinuity("code object is not signed at all", selected),
    );
  }
  assert.doesNotThrow(() =>
    assertSigningContinuity("Authority=Prior", { name: "Selected" }),
  );
  const pack = fs.readFileSync(require.resolve("../scripts/pack-mac"), "utf8");
  assert.match(
    pack,
    /\[bundle, path\.resolve\("dist", outputName, "AnyDive.app"\)\]/,
  );
});
