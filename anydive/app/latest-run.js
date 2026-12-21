// Runs one streaming job at a time for the newest input.
//
// Submitting a new value cancels the job in progress and drops its late
// partials and result, so a slow provider never holds back fresher work.
// Shared by live caption translation and any other "latest wins" task.
class LatestRun {
  constructor({ run, onPartial, onResult, onError } = {}) {
    if (typeof run !== "function") throw Error("A job function is required.");
    this.run = run;
    this.onPartial = onPartial;
    this.onResult = onResult;
    this.onError = onError;
    this.current = null;
    this.sequence = 0;
  }
  // The input of the job in flight, or null when idle.
  get input() {
    return this.current?.input ?? null;
  }
  get running() {
    return !!this.current;
  }
  submit(input) {
    this.abort();
    const controller = new AbortController();
    const job = (this.current = {
      id: ++this.sequence,
      input,
      controller,
      started: performance.now(),
    });
    const active = () => this.current === job && !controller.signal.aborted;
    const call = (fn, ...args) => {
      try {
        fn?.(...args);
      } catch {}
    };
    void Promise.resolve()
      .then(() => {
        // abort() may run before this microtask starts.
        if (!active()) return;
        return this.run(input, {
          signal: controller.signal,
          partial: (value) => {
            if (active()) call(this.onPartial, input, value);
          },
        });
      })
      .then(
        (result) => {
          if (!active()) return;
          this.current = null;
          call(this.onResult, input, result, job);
        },
        (error) => {
          if (!active()) return;
          this.current = null;
          call(this.onError, error, input, job);
        },
      );
    return job.id;
  }
  abort() {
    const job = this.current;
    if (!job) return false;
    this.current = null;
    job.controller.abort();
    return true;
  }
}

module.exports = { LatestRun };
