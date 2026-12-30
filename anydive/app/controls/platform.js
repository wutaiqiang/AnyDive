class Access {
  constructor(adapter, limit) {
    this.adapter = adapter;
    this.limit = limit;
  }
  close() {
    this.pending?.abort();
    this.adapter?.close?.();
  }
  async run(method, target = {}) {
    if (!this.adapter || (this.pending && method !== "snapshot")) return null;
    this.pending?.abort();
    const controller = (this.pending = new AbortController());
    const signal = target.signal
      ? AbortSignal.any([controller.signal, target.signal])
      : controller.signal;
    const timer = setTimeout(
      () => controller.abort(),
      this.limit ??
        this.adapter.budget?.(method) ??
        (method === "snapshot" ? 310 : 520),
    );
    try {
      signal.throwIfAborted();
      const result = await this.adapter[method]({ ...target, signal });
      return signal.aborted ? null : result;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      if (this.pending === controller) this.pending = null;
    }
  }
}

function platformAccess() {
  switch (process.platform) {
    case "darwin":
      return new Access(require("./mac-process").macAdapter());
    case "win32":
      return new Access(null);
    case "linux":
      return new Access(require("./linux"), 900);
    default:
      return new Access(null);
  }
}
module.exports = { Access, platformAccess };
