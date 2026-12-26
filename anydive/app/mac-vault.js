// Main process only. The login keychain guards one local installation key.
// The renderer never receives this key, ciphertext, or provider credentials.
const {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  createSecretKey,
} = require("node:crypto");
const path = require("node:path");
const fs = require("node:fs");
const magic = Buffer.from("ADVault1");
const current = (bytes) => bytes.subarray(0, magic.length).equals(magic);
function loadKey() {
  const lib = require("koffi").load(
    path.join(process.resourcesPath, "Vault.dylib"),
  );
  const open = lib.func("int32_t anydive_local_vault(_Out_ void *, int32_t)");
  const bytes = Buffer.alloc(32);
  try {
    const nativeCode = open(bytes, bytes.length);
    if (nativeCode !== 0)
      throw Object.assign(Error("Local storage unavailable"), { nativeCode });
    return createSecretKey(bytes);
  } finally {
    bytes.fill(0);
  }
}

function createVault(legacy, open = loadKey, { report = () => {} } = {}) {
  let key,
    attempted = false,
    denied = false,
    storageState = "unopened",
    nativeCode;
  function record(storageBackend, state, started, error) {
    try {
      report({
        storageBackend,
        state,
        ...(started !== undefined && {
          durationMs: Math.round(performance.now() - started),
        }),
        ...(Number.isSafeInteger(error?.nativeCode) && {
          nativeCode: error.nativeCode,
        }),
      });
    } catch {
      /* Diagnostics must not affect access to local data. */
    }
  }
  function available() {
    if (!attempted) {
      attempted = true;
      const started = performance.now();
      record("local-vault", "started");
      try {
        key = open();
        storageState = key ? "ready" : "unavailable";
        record("local-vault", storageState, started);
      } catch (error) {
        storageState = "unavailable";
        if (Number.isSafeInteger(error?.nativeCode))
          nativeCode = error.nativeCode;
        record("local-vault", "unavailable", started, error);
        /* No retry loop or plaintext fallback. */
      }
    }
    return !!key;
  }
  function requireKey() {
    if (!available()) throw Error("Unlock local storage and reopen AnyDive.");
    return key;
  }
  function scoped(purpose) {
    const aad = Buffer.from("ADVault1/" + purpose);
    function encryptString(value) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", requireKey(), nonce);
      cipher.setAAD(aad);
      const body = Buffer.concat([
        cipher.update(value, "utf8"),
        cipher.final(),
      ]);
      return Buffer.concat([magic, nonce, cipher.getAuthTag(), body]);
    }
    function unlock(bytes) {
      const offset = magic.length;
      if (!current(bytes) || bytes.length < offset + 28)
        throw Error("Invalid local data");
      const cipher = createDecipheriv(
        "aes-256-gcm",
        requireKey(),
        bytes.subarray(offset, offset + 12),
      );
      cipher.setAAD(aad);
      cipher.setAuthTag(bytes.subarray(offset + 12, offset + 28));
      return Buffer.concat([
        cipher.update(bytes.subarray(offset + 28)),
        cipher.final(),
      ]).toString("utf8");
    }
    function checkLegacy(bytes) {
      requireKey();
      if (denied || !bytes.length || bytes.subarray(0, 2).toString() === "AD")
        throw Error("Previous storage unavailable");
    }
    function decryptString(bytes) {
      if (current(bytes)) return unlock(bytes);
      checkLegacy(bytes);
      const started = performance.now();
      record("legacy-electron", "started");
      try {
        const result = legacy.decryptString(bytes);
        record("legacy-electron", "ready", started);
        return result;
      } catch (e) {
        denied = true;
        record("legacy-electron", "unavailable", started);
        throw e;
      }
    }
    async function decryptStringAsync(bytes) {
      if (current(bytes)) return { result: unlock(bytes) };
      checkLegacy(bytes);
      const started = performance.now();
      record("legacy-electron", "started");
      try {
        const old = await legacy.decryptStringAsync(bytes);
        if (typeof old?.result !== "string" || old.isTemporarilyUnavailable)
          throw Error("Previous storage unavailable");
        record("legacy-electron", "ready", started);
        return { result: old.result, shouldReEncrypt: true };
      } catch (e) {
        denied = true;
        record("legacy-electron", "unavailable", started);
        throw e;
      }
    }
    return {
      scoped,
      status: () => ({
        state: storageState,
        ...(nativeCode !== undefined && { nativeCode }),
      }),
      endMigration() {
        denied = true;
      },
      isEncryptionAvailable: available,
      isAsyncEncryptionAvailable: async () => available(),
      encryptString,
      decryptString,
      decryptStringAsync,
      encryptStringAsync: async (value) => encryptString(value),
      needsMigration: (bytes) => !current(bytes),
    };
  }
  return scoped("pilot");
}
// Move an opted-in older snapshot before the first command. Preserve the
// exact encrypted payload's scope and expiry. Never touch a new-format file.
async function migrateSnapshot(file, storage) {
  if (!storage.needsMigration || !fs.existsSync(file)) return;
  const bytes = fs.readFileSync(file);
  if (!storage.needsMigration(bytes)) return;
  const { result } = await storage.decryptStringAsync(bytes);
  const encrypted = storage.encryptString(result);
  if (storage.decryptString(encrypted) !== result)
    throw Error("Could not migrate snapshot");
  const tmp = file + ".migration-" + require("node:crypto").randomUUID();
  try {
    fs.writeFileSync(tmp, encrypted, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
module.exports = { createVault, migrateSnapshot };
