const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");

class DiagnosticFailure extends Error {
  constructor(code) {
    super("Diagnostic upload: " + code);
    this.code = code;
  }
}

function helperEnvironment(directory, source = process.env) {
  const env = { ...source };
  for (const name of Object.keys(env))
    if (
      /^(GH_|GITHUB_|GIT_)/i.test(name) ||
      ["BROWSER", "CLICOLOR_FORCE"].includes(name)
    )
      delete env[name];
  return {
    ...env,
    GH_CONFIG_DIR: directory,
    GH_HOST: "github.com",
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    GH_TELEMETRY: "disabled",
    NO_COLOR: "1",
    TERM: "dumb",
  };
}

function deviceCode(output) {
  const plain = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  return (
    plain.match(
      /First copy your one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})\b/,
    )?.[1] ||
    plain.match(
      /One-time code \(([A-Z0-9]{4}-[A-Z0-9]{4})\) copied to clipboard/,
    )?.[1] ||
    ""
  );
}

function loginFailure(stderr, codeShown, exitCode) {
  if (/Authentication credentials saved in plain text/.test(stderr))
    return "secure-storage";
  if (/(expired_token|device code.*expired)/i.test(stderr))
    return "auth-expired";
  if (/(access_denied|authorization.*declined)/i.test(stderr))
    return "auth-denied";
  if (/(deadline exceeded|timed? out|timeout)/i.test(stderr)) return "timeout";
  if (
    /(dial tcp|no such host|network is unreachable|connection (?:refused|reset)|proxyconnect|proxy error|unexpected EOF|TLS|x509|certificate|HTTP [45]\d\d|Bad Gateway|Service Unavailable)/i.test(
      stderr,
    )
  )
    return "network";
  if (
    exitCode === null ||
    /(dyld|bad CPU type|permission denied|exec format)/i.test(stderr)
  )
    return "helper-start";
  return codeShown ? "auth-incomplete" : "auth-start";
}

async function helperProxyEnvironment(directory, source, resolveProxy, url) {
  const env = helperEnvironment(directory, source);
  if (!resolveProxy || env.HTTPS_PROXY || env.https_proxy) return env;
  let route;
  let timer;
  try {
    route = (
      await Promise.race([
        Promise.resolve().then(() => resolveProxy(url)),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new DiagnosticFailure("timeout")),
            10000,
          );
        }),
      ])
    )
      .split(";")[0]
      .trim();
  } catch (error) {
    throw error instanceof DiagnosticFailure
      ? error
      : new DiagnosticFailure("network");
  } finally {
    clearTimeout(timer);
  }
  if (!route || route === "DIRECT") return env;
  const match = route.match(
    /^(PROXY|HTTPS|SOCKS5) ([a-zA-Z0-9.\-\[\]:]+:\d+)$/,
  );
  if (!match) throw new DiagnosticFailure("proxy-unsupported");
  const protocol = { PROXY: "http", HTTPS: "https", SOCKS5: "socks5" }[
    match[1]
  ];
  env.HTTPS_PROXY = `${protocol}://${match[2]}`;
  return env;
}

function apiResponse(stdout, stderr, exitCode) {
  const match = stdout.match(/^HTTP\/[\d.]+ (\d{3})[^\n]*\r?\n/);
  const status =
    Number(match?.[1] || stderr.match(/\(HTTP (\d{3})\)/)?.[1]) || 0;
  if (!status)
    throw new DiagnosticFailure(exitCode === 0 ? "response" : "network");
  const separator = stdout.match(/\r?\n\r?\n/);
  let data;
  try {
    data = JSON.parse(
      match && separator
        ? stdout.slice(separator.index + separator[0].length)
        : stdout,
    );
  } catch {}
  return { status, data };
}

function createGitHubClient({
  executable,
  directory,
  spawnProcess = spawn,
  resolveProxy,
  environment = process.env,
}) {
  const hosts = path.join(directory, "hosts.yml");
  function prepare() {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    fs.chmodSync(directory, 0o700);
    // Do not inherit aliases, alternate API hosts, shell commands or telemetry
    // from an unrelated gh installation. The system keychain is managed by gh.
    fs.writeFileSync(
      path.join(directory, "config.yml"),
      "prompt: disabled\ntelemetry: disabled\ngit_protocol: https\n",
      { mode: 0o600 },
    );
  }
  function ready() {
    try {
      const stat = fs.lstatSync(hosts);
      if (!stat.isFile() || stat.size > 16384) return false;
      const content = fs.readFileSync(hosts, "utf8");
      if (/^\s*(?:\w*token\w*|api_host|http_unix_socket):/im.test(content)) {
        // gh can fall back to plaintext when Keychain is unavailable. Refuse
        // that fallback, including leftover files after an interrupted login.
        fs.rmSync(hosts, { force: true });
        return false;
      }
      if (
        !/^github\.com:\s*$/m.test(content) ||
        !/^\s+user: [a-zA-Z0-9-]+\s*$/m.test(content)
      )
        return false;
      fs.chmodSync(hosts, 0o600);
      return true;
    } catch {
      return false;
    }
  }
  function forget() {
    // Removing our configuration disconnects AnyDive. Do not log out of the
    // shared GitHub CLI keychain or revoke a user's other CLI sessions.
    fs.rmSync(directory, { recursive: true, force: true });
  }
  async function run(
    args,
    {
      input = "",
      signal,
      onOutput,
      initialTimeout = 0,
      timeout = 120000,
      proxyURL = "https://github.com",
    } = {},
  ) {
    prepare();
    const env = await helperProxyEnvironment(
      directory,
      environment,
      resolveProxy,
      proxyURL,
    );
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DiagnosticFailure("cancelled"));
      let child,
        stdout = "",
        stderr = "",
        failure;
      try {
        child = spawnProcess(executable, args, {
          cwd: directory,
          env,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
      } catch {
        return reject(new DiagnosticFailure("helper-missing"));
      }
      let killTimer;
      const cancel = (reason = "cancelled") => {
        failure = reason;
        child.kill();
        killTimer = setTimeout(() => child.kill("SIGKILL"), 5000);
        killTimer.unref?.();
      };
      const abort = () => cancel();
      const timer = setTimeout(() => cancel("timeout"), timeout);
      timer.unref?.();
      const initialTimer = initialTimeout
        ? setTimeout(() => cancel("auth-code-timeout"), initialTimeout)
        : undefined;
      initialTimer?.unref?.();
      signal?.addEventListener("abort", abort, { once: true });
      const output = (kind, chunk) => {
        if (kind === "stdout") stdout += chunk;
        else stderr += chunk;
        if (stdout.length + stderr.length > 2 * 1024 * 1024)
          return cancel("response");
        try {
          if (onOutput?.(stderr.slice(-16384) + "\n" + stdout.slice(-16384)))
            clearTimeout(initialTimer);
        } catch {
          cancel("response");
        }
      };
      child.stdout.on("data", (chunk) => output("stdout", chunk));
      child.stderr.on("data", (chunk) => output("stderr", chunk));
      child.stdin.on("error", () => {});
      child.on("error", () => {
        failure = "helper-missing";
      });
      child.on("close", (exitCode) => {
        clearTimeout(timer);
        clearTimeout(initialTimer);
        clearTimeout(killTimer);
        signal?.removeEventListener("abort", abort);
        if (failure) reject(new DiagnosticFailure(failure));
        else resolve({ stdout, stderr, exitCode });
      });
      child.stdin.end(input);
    });
  }
  // Also clean an interrupted plaintext fallback before consent is re-enabled.
  ready();
  return {
    ready,
    forget,
    async login({ onCode, signal, codeTimeout = 45000 }) {
      let shown = "";
      try {
        const result = await run(
          [
            "auth",
            "login",
            "--hostname",
            "github.com",
            "--web",
            "--git-protocol",
            "https",
          ],
          {
            signal,
            timeout: 10 * 60 * 1000,
            initialTimeout: codeTimeout,
            onOutput(output) {
              const code = deviceCode(output);
              if (code && !shown) {
                shown = code;
                onCode(code);
              }
              return !!shown;
            },
          },
        );
        if (
          result.exitCode !== 0 &&
          !/Authentication credentials saved in plain text/.test(result.stderr)
        )
          throw new DiagnosticFailure(
            loginFailure(result.stderr, !!shown, result.exitCode),
          );
        if (
          /Authentication credentials saved in plain text/.test(
            result.stderr,
          ) ||
          !ready()
        )
          throw new DiagnosticFailure("secure-storage");
        if (result.exitCode !== 0) throw new DiagnosticFailure("auth-required");
      } catch (error) {
        forget();
        throw error instanceof DiagnosticFailure
          ? error
          : new DiagnosticFailure("auth-start");
      }
    },
    async request(method, endpoint, body, signal) {
      if (!ready()) throw new DiagnosticFailure("auth-required");
      if (
        !["GET", "PUT"].includes(method) ||
        !/^repos\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+(?:\/contents\/diagnostics\/[a-f0-9-]{36}\/[a-f0-9]{64}\.json\.gz(?:\?ref=main)?)?$/.test(
          endpoint,
        )
      )
        throw new DiagnosticFailure("target");
      const args = [
        "api",
        "--hostname",
        "github.com",
        "--method",
        method,
        "--include",
        "-H",
        "Accept: application/vnd.github+json",
        "-H",
        "X-GitHub-Api-Version: 2022-11-28",
        endpoint,
      ];
      if (body) args.push("--input", "-");
      const result = await run(args, {
        input: body ? JSON.stringify(body) : "",
        signal,
        proxyURL: "https://api.github.com",
      });
      if (!ready()) throw new DiagnosticFailure("secure-storage");
      return apiResponse(result.stdout, result.stderr, result.exitCode);
    },
  };
}

module.exports = {
  createGitHubClient,
  DiagnosticFailure,
  helperEnvironment,
  helperProxyEnvironment,
  loginFailure,
  deviceCode,
  apiResponse,
};
