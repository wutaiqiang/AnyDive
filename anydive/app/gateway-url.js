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

// An explicit JD Cloud provider may use the user's trusted internal HTTP
// gateway. This is NOT an exception for arbitrary Custom URL endpoints.
// Public/internal roots remain different credential scopes; no auto-fallback.
function normalizeInklingBase(value) {
  const input = typeof value === "string" ? value.trim() : "";
  const url = URL.parse(input);
  const internal = "inference-jdaip-inner-cn-north-1.jdcloud.com";
  const external = "inference-jdaip-cn-north-1.jdcloud.com";
  if (
    !url ||
    /[\s\\?#%]/.test(input) ||
    url.username ||
    url.password ||
    url.port ||
    ![internal, external].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) ||
    (url.protocol === "http:" && url.hostname !== internal) ||
    !/^\/queue-[0-9a-f]{32}\/api\/predict\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}(?:\/v1)?(?:\/chat\/completions)?\/?$/.test(
      url.pathname,
    )
  )
    throw Error(
      "Enter the JD Cloud Inkling deployment URL. HTTP is allowed only for its trusted internal gateway; public URLs require HTTPS.",
    );
  const path = url.pathname
    .replace(/\/$/, "")
    .replace(/\/chat\/completions$/, "")
    .replace(/\/v1$/, "");
  return url.origin + path + "/v1";
}

// The former Inkling picker is now a general self-hosted Chat Completions
// connection. Keep the old JD normalization (and credential scope) intact;
// ordinary endpoints use the same HTTPS/loopback policy as Custom URL.
function normalizeSelfHostedBase(value) {
  const input = typeof value === "string" ? value.trim() : "";
  const url = URL.parse(input);
  if (
    url &&
    [
      "inference-jdaip-inner-cn-north-1.jdcloud.com",
      "inference-jdaip-cn-north-1.jdcloud.com",
    ].includes(url.hostname)
  )
    return normalizeInklingBase(input);
  // Preserve explicit API paths exactly, including servers without /v1.
  // Guessing a prefix here would also change a normalized account on restart.
  return normalizeBaseUrl(input);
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
    normalizeInklingBase,
    normalizeSelfHostedBase,
    openAIBase,
    realtimeCredential,
  };
