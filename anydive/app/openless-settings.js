const defaultAddress = "https://127.0.0.1:8443";

function openlessAddress(value = defaultAddress) {
  let url;
  try {
    url = new URL(value || defaultAddress);
  } catch {}
  if (
    !url ||
    url.protocol !== "https:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw Error(
      "Use OpenLess on this computer, for example https://127.0.0.1:8443.",
    );
  return url.origin;
}

function openlessFingerprint(value = "") {
  const fingerprint = String(value).replace(/[\s:]/g, "").toLowerCase();
  if (fingerprint && !/^[a-f0-9]{64}$/.test(fingerprint))
    throw Error(
      "Copy the complete 64-character root certificate SHA-256 from OpenLess settings.",
    );
  return fingerprint;
}

function openlessSettings(config) {
  return {
    openlessAddress: config.openlessAddress || defaultAddress,
    openlessFingerprint: config.openlessFingerprint || "",
    openlessPaired: !!config.openlessSecret,
  };
}

function saveOpenless(config, prefs, storage) {
  const address = openlessAddress(
    prefs.openlessAddress ?? config.openlessAddress,
  );
  const fingerprint = openlessFingerprint(
    prefs.openlessFingerprint ?? config.openlessFingerprint,
  );
  const next = { openlessAddress: address, openlessFingerprint: fingerprint };
  const same =
    address === (config.openlessAddress || defaultAddress) &&
    fingerprint === (config.openlessFingerprint || "");
  next.openlessSecret =
    same && !prefs.openlessForget ? config.openlessSecret || "" : "";
  const pin = prefs.openlessPin?.trim();
  if (pin && !prefs.openlessForget) {
    if (!/^\d{6}$/.test(pin))
      throw Error("Enter the six-digit OpenLess pairing code.");
    if (!fingerprint)
      throw Error(
        "Copy the complete 64-character root certificate SHA-256 from OpenLess settings.",
      );
    if (
      !storage.isEncryptionAvailable() ||
      storage.getSelectedStorageBackend?.() === "basic_text"
    )
      throw Error(
        "Unlock the system key store before saving the OpenLess pairing code.",
      );
    next.openlessSecret = storage
      .encryptString(address + "\n" + fingerprint + "\n" + pin)
      .toString("base64");
  }
  return next;
}

function openlessCredentials(config, storage) {
  const address = openlessAddress(config.openlessAddress);
  const fingerprint = openlessFingerprint(config.openlessFingerprint);
  const missing = () =>
    Error(
      "Configure the OpenLess address, certificate fingerprint and pairing code in Settings first.",
    );
  if (!fingerprint || !config.openlessSecret) throw missing();
  const value = storage.decryptString(
    Buffer.from(config.openlessSecret, "base64"),
  );
  const prefix = address + "\n" + fingerprint + "\n";
  if (!value.startsWith(prefix) || !/^\d{6}$/.test(value.slice(prefix.length)))
    throw missing();
  return { address, fingerprint, pin: value.slice(prefix.length) };
}

module.exports = {
  openlessAddress,
  openlessFingerprint,
  openlessSettings,
  saveOpenless,
  openlessCredentials,
};
