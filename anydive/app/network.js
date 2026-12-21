const undici = require("undici");

const loopback =
  /^(?:localhost|localhost\..*|127(?:\..*)?|::1|0:0:0:0:0:0:0:1)$/i;
const connectionCodes = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_PRX_CONN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
]);

function isLoopback(hostname) {
  return loopback.test(String(hostname || "").replace(/^\[|\]$/g, ""));
}

function bypassProxy(hostname, port, value) {
  const host = String(hostname || "")
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host || isLoopback(host)) return true;
  for (let entry of String(value || "")
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)) {
    if (entry === "*") return true;
    let entryPort = "";
    if (entry.startsWith("[")) {
      const end = entry.indexOf("]");
      if (end > 0) {
        entryPort = entry.slice(end + 1).replace(/^:/, "");
        entry = entry.slice(1, end);
      }
    } else {
      const colon = entry.lastIndexOf(":");
      if (colon > 0 && entry.indexOf(":") === colon) {
        entryPort = entry.slice(colon + 1);
        entry = entry.slice(0, colon);
      }
    }
    if (entryPort && String(port) !== entryPort) continue;
    const suffix = entry.replace(/^\./, "");
    if (suffix && (host === suffix || host.endsWith("." + suffix))) return true;
  }
  return false;
}

function normalizeProxyUri(value) {
  let raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = "http://" + raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === "socks5h:" || url.protocol === "socks:")
    url.protocol = "socks5:";
  const protocol = url.protocol.toLowerCase();
  const kind =
    protocol === "socks5:"
      ? "socks5"
      : protocol === "https:"
        ? "https"
        : protocol === "http:"
          ? "http"
          : "";
  if (!kind || !url.hostname) return null;
  return { kind, uri: url.href, key: kind + "|" + url.host };
}

function parseProxyRoute(value) {
  if (typeof value !== "string") return null;
  for (const part of value.split(";")) {
    const token = part.trim();
    if (!token) continue;
    if (/^DIRECT$/i.test(token)) return null;
    const match = /^(PROXY|HTTPS|SOCKS5?)\s+(\S+)$/i.exec(token);
    if (!match) continue;
    const scheme = match[1].toUpperCase();
    const host = match[2].replace(/^https?:\/\//i, "");
    const uri =
      scheme === "HTTPS"
        ? "https://" + host
        : scheme.startsWith("SOCKS")
          ? "socks5://" + host
          : "http://" + host;
    return normalizeProxyUri(uri);
  }
  return null;
}

// undefined means no environment proxy is configured; null means the request
// is explicitly bypassed (loopback or NO_PROXY).
function proxyFromEnvironment(url, env = process.env) {
  const secure = url.protocol === "https:";
  const names = secure
    ? [
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "HTTP_PROXY",
        "http_proxy",
      ]
    : ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"];
  let raw = "";
  for (const name of names) {
    const candidate = env?.[name];
    if (typeof candidate === "string" && candidate.trim()) {
      raw = candidate.trim();
      break;
    }
  }
  if (!raw) return undefined;
  const port = url.port || (secure ? "443" : "80");
  if (bypassProxy(url.hostname, port, env?.NO_PROXY ?? env?.no_proxy))
    return null;
  return normalizeProxyUri(raw) ?? undefined;
}

function createProxyFetch({
  directFetch = globalThis.fetch,
  proxyFetch = undici.fetch,
  resolveProxy,
  env = process.env,
  now = Date.now,
  cacheMs = 5000,
  ProxyAgent = undici.ProxyAgent,
  Socks5ProxyAgent = undici.Socks5ProxyAgent,
} = {}) {
  if (typeof directFetch !== "function")
    throw Error("A direct fetch implementation is required.");
  const agents = new Map();
  const resolved = new Map();

  function targetUrl(input) {
    try {
      const value =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input?.url;
      return value ? new URL(value) : null;
    } catch {
      return null;
    }
  }

  async function routeFor(url) {
    if (!url || !["http:", "https:"].includes(url.protocol)) return null;
    if (isLoopback(url.hostname)) return null;
    const fromEnv = proxyFromEnvironment(url, env);
    if (fromEnv !== undefined) return fromEnv;
    if (typeof resolveProxy !== "function") return null;
    const cached = resolved.get(url.origin);
    if (cached && cached.expires > now()) return cached.route;
    let raw = "";
    try {
      raw = await resolveProxy(url.href);
    } catch {}
    const route = parseProxyRoute(raw);
    resolved.set(url.origin, { route, expires: now() + cacheMs });
    return route;
  }

  function dispatcherFor(route) {
    if (!route) return null;
    if (agents.has(route.key)) return agents.get(route.key);
    let dispatcher;
    try {
      dispatcher =
        route.kind === "socks5"
          ? new Socks5ProxyAgent(route.uri)
          : new ProxyAgent({ uri: route.uri });
    } catch {
      return null;
    }
    agents.set(route.key, dispatcher);
    return dispatcher;
  }

  async function fetchWithProxy(input, init = {}) {
    const route = await routeFor(targetUrl(input));
    if (!route) return directFetch(input, init);
    const dispatcher = dispatcherFor(route);
    if (!dispatcher) return directFetch(input, init);
    return proxyFetch(input, { ...init, dispatcher });
  }
  fetchWithProxy.close = () =>
    Promise.allSettled(
      [...agents.values()].map((agent) => agent?.close?.()),
    ).then(() => {
      agents.clear();
      resolved.clear();
    });
  return fetchWithProxy;
}

function describeNetworkError(url, error) {
  const code = String(error?.cause?.code || error?.code || "");
  if (!connectionCodes.has(code)) return error;
  let host = "";
  try {
    host = new URL(String(url)).host;
  } catch {}
  const wrapped = new Error(
    "Could not reach " +
      (host || "the server") +
      ". Check your network, VPN or proxy. (" +
      code +
      ")",
    { cause: error },
  );
  wrapped.code = code;
  return wrapped;
}

module.exports = {
  createProxyFetch,
  describeNetworkError,
  normalizeProxyUri,
  parseProxyRoute,
  proxyFromEnvironment,
  bypassProxy,
};
