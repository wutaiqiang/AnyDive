const test = require("node:test");
const assert = require("node:assert/strict");
const {
  saveConfig,
  readKey,
  credentials,
  visionKeys,
} = require("../app/providers");
const storage = {
  isEncryptionAvailable: () => true,
  encryptString: (value) => Buffer.from(value).reverse(),
  decryptString: (value) => Buffer.from(value).reverse().toString(),
  decryptStringAsync: async (value) => ({
    result: storage.decryptString(value),
  }),
};
const form = { provider: "api", model: "gpt-realtime", preferences: "" };
const save = (config, changes = {}, env = {}) =>
  saveConfig(config, { ...form, ...changes }, storage, env);
const active = (config, id = "api") => credentials(config, {})[id].active;
const key = (config, id = "api") => readKey(id, config, storage, {});

test("two named keys for one model survive restart and switching without exposing secrets", () => {
  const a = save({}, { key: "first-secret", keyName: "Personal", keyId: "" });
  const first = active(a);
  const b = save(a, { key: "second-secret", keyName: "Work", keyId: "" });
  const restarted = JSON.parse(JSON.stringify(b));
  const second = active(b);
  assert.notEqual(first, second);
  assert.equal(key(restarted), "second-secret");
  assert.equal(key(save(restarted, { keyId: first })), "first-secret");
  assert.equal(key(save(restarted, { keyId: second })), "second-secret");
  assert.deepEqual(
    credentials(b, {}).api.profiles.map((p) => p.name),
    ["Personal", "Work"],
  );
  assert.equal(JSON.stringify(b).includes("first-secret"), false);
  assert.equal(JSON.stringify(credentials(b, {})).includes("secret"), false);
  assert.equal(b.models.api, a.models.api);
});

test("delete only the selected key and never silently activate another saved key", () => {
  const a = save({}, { key: "first" });
  const first = active(a);
  const b = save(a, { key: "second", keyId: "" });
  const second = active(b);
  const inactiveRemoved = save(b, { keyId: first, remove: true });
  assert.equal(key(inactiveRemoved), "second");
  const activeRemoved = save(b, { keyId: second, remove: true });
  assert.equal(key(activeRemoved), "");
  assert.deepEqual(
    credentials(activeRemoved, {}).api.profiles.map((p) => p.id),
    [first],
  );
  assert.equal(activeRemoved.autoListen, false);
  assert.equal(key(save(activeRemoved, { keyId: first })), "first");
  assert.throws(
    () => save(b, { keyId: "missing", remove: true }),
    /unavailable/,
  );
  assert.equal(key(b), "second");
});

test("legacy ciphertext migrates without keychain access and router modes share profiles", () => {
  const legacy = {
    routerSecret: storage.encryptString("sk-or-old").toString("base64"),
  };
  assert.equal(key(legacy, "routerlive"), "sk-or-old");
  const migrated = saveConfig(
    legacy,
    { ...form, provider: "routerlive", model: "google/gemini-3.8-live" },
    {},
    {},
  );
  assert.equal(migrated.routerSecret, undefined);
  assert.equal(key(migrated, "openrouter"), "sk-or-old");
  const next = save(migrated, {
    provider: "openrouter",
    model: "vision",
    keyId: "",
    key: "sk-or-new",
  });
  assert.equal(credentials(next, {}).routerlive.profiles.length, 2);
  assert.equal(key(next, "routerlive"), "sk-or-new");
  assert.equal(legacy.routerSecret, migrated.keyProfiles.openrouter[0].secret);
});

test("custom keys remain bound to an endpoint and can be selected again after returning", () => {
  const opts = {
    provider: "custom",
    model: "vision",
    baseUrl: "https://one.example/v1",
  };
  const a = save({}, { ...opts, key: "one" });
  const first = active(a, "custom");
  const b = save(a, {
    ...opts,
    baseUrl: "https://two.example/v1",
    key: "two",
    keyId: "",
  });
  assert.equal(key(b, "custom"), "two");
  assert.throws(
    () => save(b, { ...opts, baseUrl: "https://two.example/v1", keyId: first }),
    /unavailable/,
  );
  const returned = save(b, { ...opts, keyId: first });
  assert.equal(key(returned, "custom"), "one");
  assert.equal(credentials(returned, {}).custom.profiles.length, 2);
  assert.equal(returned.autoListen, false);
});

test("environment override is explicit and DeepSeek keys now persist securely", () => {
  const a = save(
    {},
    { provider: "deepseek", model: "deepseek-flash", key: "deepseek-saved" },
  );
  assert.equal(
    key(JSON.parse(JSON.stringify(a)), "deepseek"),
    "deepseek-saved",
  );
  assert.equal(
    readKey("deepseek", a, storage, { DEEPSEEK_API_KEY: "env" }),
    "env",
  );
  assert.equal(
    credentials(a, { DEEPSEEK_API_KEY: "env" }).deepseek.env,
    "DEEPSEEK_API_KEY",
  );
  assert.equal(key(save(a, { key: "other" }), "deepseek"), "deepseek-saved");
  assert.throws(
    () =>
      saveConfig(
        {},
        { ...form, provider: "deepseek", model: "deepseek-flash", key: "x" },
        { isEncryptionAvailable: () => false },
        {},
      ),
    /key store/,
  );
});

test("vision key cache follows profile switches and fails closed after removal", async () => {
  const opts = {
    provider: "custom",
    model: "vision",
    baseUrl: "https://api.openai.com/v1",
  };
  const a = save({}, { ...opts, key: "one" });
  const b = save(a, { ...opts, key: "two", keyId: "" });
  const cache = visionKeys(storage, {});
  try {
    assert.equal(await cache.read(a), "one");
    assert.equal(await cache.read(b), "two");
    assert.equal(await cache.read(save(b, { ...opts, remove: true })), "");
  } finally {
    cache.clear();
  }
});
