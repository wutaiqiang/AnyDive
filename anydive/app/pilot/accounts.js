const routes = require("./routes");
const { gatewayVoices, customVoiceRoute } = require("../speech-models");
const { openAIBase } = require("../gateway-url");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const legacySecretNames = [
  "deepseek",
  "vision",
  "deepseekSpeech",
  "gateway",
  "customVoice",
];
function legacySecrets(config) {
  const value = config.pilotSecrets;
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

function vision(r) {
  return {
    role: "vision",
    host: r.host,
    base: r.base,
    model: r.model,
    effort: r.effort,
  };
}
function voice(host, line, custom, model) {
  if (host === "compatible")
    return {
      role: "voice",
      host,
      ...customVoiceRoute(custom.base, custom.model),
    };
  if (host === "gateway")
    return { role: "voice", host, base: routes.gatewayLine(line), model };
  if (host === "official")
    return { role: "voice", host, base: openAIBase, model };
  return null;
}
function currentVoice(c) {
  if (!c.deepseekRealtime || c.appleSpeech) return null;
  const host = c.customPilotVoice
    ? "compatible"
    : gatewayVoices.includes(c.deepseekSpeechModel)
      ? "gateway"
      : "official";
  return voice(
    host,
    c.gatewayLine || "cdn",
    c.customPilotVoice,
    c.deepseekSpeechModel,
  );
}
const id = (t) => (t ? JSON.stringify([t.role, t.host, t.base]) : "");
function list(c) {
  return Array.isArray(c.pilotAccounts) ? c.pilotAccounts : [];
}
function metadata(c) {
  return list(c).map(
    ({ role, host, base, model, effort, encrypted, remember }) => ({
      role,
      host,
      base,
      model,
      effort,
      saved: !!encrypted,
      remember: remember !== false,
    }),
  );
}
function get(c, target, storage) {
  if (!target) return "";
  const entry = list(c).find((r) => id(r) === id(target));
  if (!entry?.encrypted) return "";
  try {
    const data = JSON.parse(
      storage.decryptString(Buffer.from(entry.encrypted, "base64")),
    );
    if (data.scope === id(target) && typeof data.key === "string" && data.key)
      return data.key;
  } catch {}
  throw Error(
    "Cannot unlock this saved key. Unlock Keychain or replace the key in Settings.",
  );
}
// Change only the selected account. Reuse an existing ciphertext if possible.
function put(c, target, key, remember, storage) {
  if (!target || target.host === "ollama") return;
  const entries = list(c),
    scope = id(target),
    old = entries.find((r) => id(r) === scope);
  const record = { ...target, remember: remember ?? old?.remember ?? true };
  let sameKey = false;
  if (record.remember && key) {
    if (typeof key !== "string" || key.length > 4096 || /[\r\n\0]/.test(key))
      throw Error("Invalid API key.");
    if (!storage.isEncryptionAvailable())
      throw Error("Unlock Keychain or turn off Remember key.");
    if (old?.encrypted) {
      try {
        if (get(c, target, storage) === key) {
          record.encrypted = old.encrypted;
          sameKey = true;
        }
      } catch {}
    }
    if (!record.encrypted)
      record.encrypted = storage
        .encryptString(JSON.stringify({ scope, key }))
        .toString("base64");
  }
  // Other key import paths (not only Settings) must invalidate capabilities
  // too. The caller can restore a freshly probed, credential-bound record.
  if (
    target.role === "vision" &&
    !sameKey &&
    Array.isArray(c.modelReasoningCapabilities)
  )
    c.modelReasoningCapabilities = c.modelReasoningCapabilities.filter(
      (r) => r?.host !== target.host || r?.base !== target.base,
    );
  c.pilotAccounts = [record, ...entries.filter((r) => id(r) !== scope)];
}
function forget(c, scope) {
  const account = list(c).find((r) => id(r) === scope);
  if (!account) throw Error("Saved connection not found.");
  if (account.role === "vision" && Array.isArray(c.modelReasoningCapabilities))
    c.modelReasoningCapabilities = c.modelReasoningCapabilities.filter(
      (r) => r?.host !== account.host || r?.base !== account.base,
    );
  c.pilotAccounts = list(c).map((r) => {
    if (r !== account) return r;
    const { encrypted, ...rest } = r;
    return { ...rest, remember: false };
  });
}
function write(path, config) {
  const tmp = path + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify(config), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, path);
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
// Work on a copy so an unsuccessful write cannot change the live profile.
function withoutKeys(config) {
  const next = { ...config, autoListen: false, autoVisionProvider: null };
  // Older versions kept extra encrypted copies outside pilotAccounts. Keeping
  // those would restore a supposedly forgotten key on the following launch.
  delete next.pilotSecrets;
  delete next.modelReasoningCapabilities;
  for (const slot of require("../providers").credentialSlots) delete next[slot];
  next.pilotAccounts = list(config).map(
    ({ encrypted, ...metadata }) => metadata,
  );
  return next;
}
function hasLegacyKeys(config, storage) {
  if (!storage.needsMigration) return false;
  return [
    ...require("../providers").credentialSlots.map((slot) => config[slot]),
    ...list(config).map((entry) => entry.encrypted),
    ...legacySecretNames.map((slot) => legacySecrets(config)[slot]),
  ].some(
    (value) =>
      typeof value === "string" &&
      value &&
      storage.needsMigration(Buffer.from(value, "base64")),
  );
}
function migrate(config, storage) {
  if (!storage.needsMigration) return config;
  const { credentialSlots, credentialStorage } = require("../providers");
  let changed = false;
  function convert(value, store) {
    if (!value) return value;
    const bytes = Buffer.from(value, "base64");
    if (!store.needsMigration(bytes)) return value;
    const data = store.decryptString(bytes);
    const fresh = store.encryptString(data);
    if (store.decryptString(fresh) !== data)
      throw Error("Could not migrate local storage");
    changed = true;
    return fresh.toString("base64");
  }
  const next = { ...config };
  next.pilotAccounts = list(config).map((entry) =>
    entry.encrypted
      ? {
          ...entry,
          encrypted: convert(entry.encrypted, storage),
        }
      : entry,
  );
  for (const slot of credentialSlots)
    if (config[slot])
      next[slot] = convert(config[slot], credentialStorage(storage, slot));
  // These copies use the default Pilot scope (unsealSecret), not a provider
  // slot scope. Leaving them behind reopened legacy Keychain every launch.
  const secrets = legacySecrets(config);
  if (legacySecretNames.some((slot) => secrets[slot])) {
    next.pilotSecrets = { ...secrets };
    for (const slot of legacySecretNames)
      if (secrets[slot])
        next.pilotSecrets[slot] = convert(secrets[slot], storage);
  }
  return changed ? next : config;
}
module.exports = {
  withoutKeys,
  migrate,
  hasLegacyKeys,
  vision,
  voice,
  currentVoice,
  id,
  metadata,
  get,
  put,
  forget,
  write,
};
