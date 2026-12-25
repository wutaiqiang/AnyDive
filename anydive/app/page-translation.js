const { abortable } = require("./visual-lanes");

// A one-shot, read-only request. It must not replace/resume the desktop Goal
// just to translate a page, nor publish after its owning intent/source ends.
class PageTranslation {
  constructor({ harness, snapshot, frame, translatePage, translateImage }) {
    Object.assign(this, {
      harness,
      snapshot,
      frame,
      translatePage,
      translateImage,
    });
    this.active = null;
    this.revision = 0;
  }
  cancel() {
    this.revision++;
    this.active?.abort(
      new DOMException("Page translation cancelled.", "AbortError"),
    );
    this.active = null;
  }
  async run(
    route,
    { signal, token = null, target, valid = () => true, validate, source } = {},
  ) {
    signal?.throwIfAborted();
    this.cancel();
    const controller = (this.active = new AbortController());
    let work;
    try {
      work = this.harness.beginWork({
        kind: "observer",
        token,
        sources: ["screen"],
        signal: AbortSignal.any([controller.signal, signal].filter(Boolean)),
      });
    } catch (error) {
      if (this.active === controller) this.active = null;
      throw error;
    }
    const current = work.signal;
    const check = () => {
      work.check();
      if (this.active !== controller || !valid())
        throw new DOMException(
          "Page translation context changed.",
          "AbortError",
        );
    };
    const read = async (operation) => {
      check();
      const result = await abortable(
        Promise.resolve().then(() => {
          check();
          return operation(current);
        }),
        current,
      );
      check();
      return result;
    };
    try {
      const page = await read((signal) => this.snapshot(signal, source));
      let result;
      if (page) {
        const reply = await read((signal) =>
          this.translatePage(route, page, { target, signal }),
        );
        result = {
          source: reply.source || page.title || "",
          translation: reply.translation,
        };
      }
      if (!result?.translation) {
        const image = await read((signal) => this.frame(signal, source));
        if (!image) throw Error("No page text to translate.");
        result = await read((signal) =>
          this.translateImage(route, image, { target, signal }),
        );
      }
      if (!result?.translation) throw Error("No page text to translate.");
      if (validate && !(await read((signal) => validate(signal, source))))
        throw new DOMException(
          "Page translation context changed.",
          "AbortError",
        );
      check();
      return { source: result.source || "", translation: result.translation };
    } finally {
      work.close();
      if (this.active === controller) this.active = null;
    }
  }
}

module.exports = { PageTranslation };
