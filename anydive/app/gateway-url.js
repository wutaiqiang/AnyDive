function normalizeBaseUrl(value) {
  const input = typeof value === "string" ? value.trim() : "";
  const url = URL.parse(input);
  if (
    !url ||
    !/^https?:\/\/[^/]/i.test(input) ||
    /[\s\\?#]/.test(input) ||
    url.username ||
    url.password
  )
    throw Error(
      "Enter a base URL like https://gateway.example.com/v1 without credentials, a query or a fragment.",
    );
  if (
    url.protocol === "http:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  )
    throw Error(
      "Use HTTPS for remote gateways. HTTP is only allowed on this computer.",
    );

  const path = url.pathname
    .replace(/\/+$/, "")
    .replace(/\/+chat\/completions$/, "");
  if (path.endsWith("/chat/completions"))
    throw Error("Enter the base URL without repeated /chat/completions paths.");
  return url.origin + path;
}

// Qwen's named provider is official-only. Custom gateways remain a separate
// provider/account, so editing an address cannot send a saved Qwen key there.
function normalizeQwenBase(value) {
  const root = normalizeBaseUrl(value);
  const url = new URL(root);
  const official =
    /^dashscope(?:-intl|-us)?\.aliyuncs\.com$/.test(url.hostname) ||
    url.hostname === "maas.qwencloudapi.com" ||
    /^(?:[a-z0-9-]+\.)?(?:cn-beijing|ap-southeast-1|us-east-1)\.maas\.aliyuncs\.com$/.test(
      url.hostname,
    );
  if (
    url.protocol !== "https:" ||
    url.port ||
    !official ||
    url.pathname !== "/compatible-mode/v1"
  )
    throw Error(
      "Use the official Qwen API URL for your key's region. Choose Custom URL for third-party gateways.",
    );
  return root;
}

const openAIBase = "https://api.openai.com/v1";
// The main process and Settings must agree on which connection owns speech.
// Only the official Responses connection may reuse its vision key for voice.
function realtimeCredential(platform, root, api) {
  if (!root || !["darwin", "win32"].includes(platform)) return null;
  if (root === openAIBase) return "custom";
  return platform === "win32" && (api?.saved || api?.env) ? "api" : null;
}
if (typeof module !== "undefined")
  module.exports = {
    normalizeBaseUrl,
    normalizeQwenBase,
    openAIBase,
    realtimeCredential,
  };
