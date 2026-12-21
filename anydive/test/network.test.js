const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const {
  bypassProxy,
  createProxyFetch,
  describeNetworkError,
  parseProxyRoute,
  proxyFromEnvironment,
} = require("../app/network");

test("proxy routes parse Chromium, HTTPS and SOCKS5 addresses", () => {
  assert.deepEqual(parseProxyRoute("PROXY 127.0.0.1:7890"), {
    kind: "http",
    uri: "http://127.0.0.1:7890/",
    key: "http|127.0.0.1:7890",
  });
  assert.deepEqual(parseProxyRoute("PROXY 127.0.0.1:7890; DIRECT"), {
    kind: "http",
    uri: "http://127.0.0.1:7890/",
    key: "http|127.0.0.1:7890",
  });
  assert.equal(parseProxyRoute("HTTPS proxy.local:443").kind, "https");
  assert.equal(parseProxyRoute("SOCKS5 127.0.0.1:1080").kind, "socks5");
  assert.equal(parseProxyRoute("DIRECT"), null);
  assert.equal(parseProxyRoute(""), null);
});

test("environment proxies honor HTTPS_PROXY, ALL_PROXY and NO_PROXY", () => {
  const secure = new URL("https://api.openai.com/v1/models");
  assert.equal(
    proxyFromEnvironment(secure, { HTTPS_PROXY: "http://127.0.0.1:7890" }).uri,
    "http://127.0.0.1:7890/",
  );
  assert.equal(
    proxyFromEnvironment(secure, { ALL_PROXY: "socks5://127.0.0.1:1080" }).kind,
    "socks5",
  );
  assert.equal(
    proxyFromEnvironment(secure, {
      HTTPS_PROXY: "http://127.0.0.1:7890",
      NO_PROXY: ".openai.com",
    }),
    null,
  );
  assert.equal(proxyFromEnvironment(secure, {}), undefined);
  assert.equal(
    proxyFromEnvironment(new URL("http://127.0.0.1:11434/api/tags"), {
      HTTPS_PROXY: "http://127.0.0.1:7890",
    }),
    undefined,
  );
  assert.equal(bypassProxy("api.openai.com", "443", ".openai.com"), true);
  assert.equal(bypassProxy("api.openai.com", "443", "example.com"), false);
});

test("system proxy routing is cached while local services stay direct", async () => {
  const calls = [];
  let resolved = 0;
  class ProxyAgent {
    constructor(options) {
      this.options = options;
      calls.push(["agent", options]);
    }
    close() {
      calls.push(["close"]);
    }
  }
  const directFetch = async (input) => {
    calls.push(["direct", String(input)]);
    return new Response("{}", { status: 200 });
  };
  const proxyFetch = async (input, init) => {
    calls.push(["proxy", String(input), init.dispatcher.options]);
    return new Response("{}", { status: 200 });
  };
  const fetch = createProxyFetch({
    directFetch,
    proxyFetch,
    resolveProxy: async (url) => {
      resolved++;
      return url.includes("api.openai.com") ? "PROXY 127.0.0.1:7890" : "DIRECT";
    },
    env: {},
    ProxyAgent,
    Socks5ProxyAgent: ProxyAgent,
  });
  await fetch("https://api.openai.com/v1/models");
  await fetch("https://api.openai.com/v1/chat/completions");
  await fetch("https://example.com/v1/models");
  await fetch("http://127.0.0.1:11434/api/tags");
  assert.equal(resolved, 2);
  assert.deepEqual(
    calls.filter(([kind]) => kind === "proxy"),
    [
      [
        "proxy",
        "https://api.openai.com/v1/models",
        { uri: "http://127.0.0.1:7890/" },
      ],
      [
        "proxy",
        "https://api.openai.com/v1/chat/completions",
        { uri: "http://127.0.0.1:7890/" },
      ],
    ],
  );
  assert.deepEqual(
    calls.filter(([kind]) => kind === "direct"),
    [
      ["direct", "https://example.com/v1/models"],
      ["direct", "http://127.0.0.1:11434/api/tags"],
    ],
  );
  await fetch.close();
  assert.equal(calls.filter(([kind]) => kind === "close").length, 1);
});

test("environment SOCKS5 proxies are selected before system proxy lookup", async () => {
  let kind = "";
  class FakeAgent {
    constructor(uri) {
      kind = uri;
    }
    close() {}
  }
  const fetch = createProxyFetch({
    directFetch: assert.fail,
    proxyFetch: async (_, init) => {
      assert.equal(init.dispatcher instanceof FakeAgent, true);
      return new Response("{}", { status: 200 });
    },
    resolveProxy: assert.fail,
    env: { ALL_PROXY: "socks5://127.0.0.1:1080" },
    ProxyAgent: FakeAgent,
    Socks5ProxyAgent: FakeAgent,
  });
  await fetch("https://api.openai.com/v1/models");
  assert.equal(kind, "socks5://127.0.0.1:1080");
});

test("connection failures include the host and recovery hint", () => {
  const error = Object.assign(TypeError("fetch failed"), {
    cause: Object.assign(Error("connect timed out"), {
      code: "UND_ERR_CONNECT_TIMEOUT",
    }),
  });
  const wrapped = describeNetworkError(
    "https://api.openai.com/v1/models",
    error,
  );
  assert.match(wrapped.message, /api\.openai\.com/);
  assert.match(wrapped.message, /network, VPN or proxy/);
  assert.match(wrapped.message, /UND_ERR_CONNECT_TIMEOUT/);
  assert.equal(wrapped.code, "UND_ERR_CONNECT_TIMEOUT");
  const aborted = Object.assign(Error("aborted"), { name: "AbortError" });
  assert.equal(
    describeNetworkError("https://api.openai.com/v1/models", aborted),
    aborted,
  );
});

test("real undici fetch tunnels through a local HTTP proxy", async (t) => {
  const target = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, path: req.url }));
  });
  await new Promise((resolve) => target.listen(0, "127.0.0.1", resolve));
  t.after(() => target.close());
  const targetPort = target.address().port;
  const proxy = http.createServer((_, res) => {
    res.writeHead(405);
    res.end();
  });
  proxy.on("connect", (_, clientSocket, head) => {
    const upstream = net.connect(targetPort, "127.0.0.1", () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on("error", () => clientSocket.destroy());
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  t.after(() => proxy.close());
  const fetch = createProxyFetch({
    resolveProxy: async () => "PROXY 127.0.0.1:" + proxy.address().port,
    env: {},
  });
  t.after(() => fetch.close());
  const response = await fetch("http://example.test/v1/models");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, path: "/v1/models" });
});
