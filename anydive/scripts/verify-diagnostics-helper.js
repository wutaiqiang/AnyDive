// Run the actual bundled CLI against a local proxy that rejects CONNECT.
// Then request a real device code from GitHub and immediately cancel. No user
// signs in, no token is obtained, and the one-time code is never printed.
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createGitHubClient } = require("../app/diagnostics-github");

async function verify(executable) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "anydive-helper-check-"),
  );
  const destinations = [];
  const server = http.createServer((request, response) =>
    response.writeHead(502).end(),
  );
  server.on("connect", (request, socket) => {
    destinations.push(request.url);
    socket.end(
      "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = createGitHubClient({
    executable,
    directory,
    environment: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: os.tmpdir(),
    },
    resolveProxy: async () => `PROXY 127.0.0.1:${server.address().port}`,
  });
  try {
    await assert.rejects(
      client.login({ onCode: assert.fail, signal: AbortSignal.timeout(15000) }),
      (error) => error.code === "network",
    );
    assert.ok(destinations.includes("github.com:443"));
    assert.equal(client.ready(), false);
    let received = false;
    if (process.env.ANYDIVE_HELPER_SKIP_LIVE !== "1") {
      const live = createGitHubClient({
        executable,
        directory: path.join(directory, "device-code"),
      });
      const controller = new AbortController();
      try {
        await assert.rejects(
          live.login({
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(60000),
            ]),
            onCode(code) {
              assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
              received = true;
              controller.abort();
            },
          }),
          (error) => error.code === "cancelled" && received,
        );
        assert.equal(received, true);
        assert.equal(live.ready(), false);
      } catch (error) {
        // A slow or blocked GitHub connection must not fail packaging; the
        // live device-code round trip is a convenience check, not a build
        // requirement. Set ANYDIVE_HELPER_REQUIRE_LIVE=1 to enforce it.
        if (process.env.ANYDIVE_HELPER_REQUIRE_LIVE === "1") throw error;
        console.warn(
          "Diagnostic helper live check skipped: " +
            (error.code || error.message || error),
        );
      }
    }
    console.log(
      JSON.stringify({
        result: "passed",
        diagnosticHelper: true,
        noninteractiveStartup: true,
        systemProxy: true,
        networkFailureClassified: true,
        realDeviceCodeReceived: received,
        cancelledBeforeAuthorization: received,
      }),
    );
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
verify(process.argv[2]).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
