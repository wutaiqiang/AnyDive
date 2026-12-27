(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveLiveCameraHint = api;
})(globalThis, function () {
  // A short, read-only translation tracker. The semantic target still comes
  // from the VLM. No face identity, input events, scale/pose claims or new API
  // requests. Occlusion, ambiguous texture and large motion retire the hint.
  function template(pixels, width, height, box) {
    const [x, y, w, h] = box.map(
      (n, i) => (n * (i % 2 ? height : width)) / 1000,
    );
    if (w < 3 || h < 3) return null;
    const points = [];
    for (let row = 0; row < 12; row++)
      for (let col = 0; col < 12; col++) {
        const px = Math.max(
          0,
          Math.min(width - 1, Math.round(x + (w * (col + 0.5)) / 12)),
        );
        const py = Math.max(
          0,
          Math.min(height - 1, Math.round(y + (h * (row + 0.5)) / 12)),
        );
        points.push([px, py, pixels[py * width + px]]);
      }
    const mean = points.reduce((n, p) => n + p[2], 0) / points.length;
    const energy = points.reduce((n, p) => n + (p[2] - mean) ** 2, 0);
    if (energy / points.length < 25) return null;
    return { points, mean, energy, width, height, box: [...box] };
  }
  function follow(ref, pixels, previous) {
    if (!ref || pixels.length !== ref.width * ref.height) return null;
    const scale = ref.width / 160;
    const radius = Math.ceil((previous ? 10 : 24) * scale),
      ox = previous?.dx || 0,
      oy = previous?.dy || 0;
    let best = null;
    const candidates = [];
    for (let dy = oy - radius; dy <= oy + radius; dy++)
      for (let dx = ox - radius; dx <= ox + radius; dx++) {
        let sum = 0,
          energy = 0,
          cross = 0,
          valid = true;
        for (const [x, y, value] of ref.points) {
          const px = x + dx,
            py = y + dy;
          if (px < 0 || py < 0 || px >= ref.width || py >= ref.height) {
            valid = false;
            break;
          }
          const v = pixels[py * ref.width + px];
          sum += v;
          energy += v * v;
          cross += (value - ref.mean) * v;
        }
        if (!valid) continue;
        const mean = sum / ref.points.length;
        energy -= sum * mean;
        if (energy <= 0 || Math.abs(mean - ref.mean) > 45) continue;
        const score = cross / Math.sqrt(ref.energy * energy);
        const row = { dx, dy, score };
        candidates.push(row);
        if (!best || score > best.score) best = row;
      }
    if (!best || best.score < 0.84) return null;
    if (
      candidates.some(
        (p) =>
          Math.hypot(p.dx - best.dx, p.dy - best.dy) >= 5 * scale &&
          p.score > best.score - 0.035,
      )
    )
      return null;
    const box = [...ref.box];
    box[0] = Math.round(box[0] + (best.dx * 1000) / ref.width);
    box[1] = Math.round(box[1] + (best.dy * 1000) / ref.height);
    if (
      box[0] < 0 ||
      box[1] < 0 ||
      box[0] + box[2] > 1000 ||
      box[1] + box[3] > 1000
    )
      return null;
    return { ...best, box };
  }
  class Overlay {
    constructor({
      document,
      svg,
      label,
      source,
      marker,
      Image = globalThis.Image,
      clock = () => performance.now(),
      schedule = (fn, ms) => setTimeout(fn, ms),
      cancel = (id) => clearTimeout(id),
      report = () => {},
      visible = () => true,
    }) {
      Object.assign(this, {
        document,
        svg,
        label,
        source,
        marker,
        Image,
        clock,
        schedule,
        cancel,
        report,
        visible,
      });
      this.revision = -1;
      this.generation = 0;
      this.canvas = document.createElement("canvas");
      this.context = this.canvas.getContext("2d", { willReadFrequently: true });
    }
    visibility(hidden) {
      // SVGElement.hidden is not an HTMLElement reflected property. In the
      // PiP document an initial `hidden` attribute otherwise survives forever.
      this.svg.hidden = hidden;
      if (hidden) this.svg.setAttribute("hidden", "");
      else this.svg.removeAttribute?.("hidden");
      this.label.hidden = hidden;
    }
    receipt(state, reason) {
      if (!this.value) return;
      try {
        this.report({
          revision: this.value.revision,
          markerId: this.value.markerId,
          state,
          reason,
        });
      } catch {} // A diagnostic sink never owns the live camera.
    }
    clear(reason = "cancelled") {
      this.receipt("retired", reason);
      this.value = null;
      this.generation++;
      this.cancel(this.timer);
      this.cancel(this.expiry);
      if (this.loading) {
        this.loading.onload = this.loading.onerror = null;
        this.loading = null;
      }
      this.svg.replaceChildren();
      this.visibility(true);
      this.reference = null;
      this.previous = null;
    }
    show(value) {
      if (!value) return this.clear();
      const sequenced =
        Number.isSafeInteger(value.markerId) && value.markerId > 0;
      if (
        !Number.isSafeInteger(value.revision) ||
        value.revision < this.revision ||
        (sequenced
          ? value.markerId <= (this.markerId || 0)
          : value.revision <= this.revision) ||
        !this.marker.validBox(value.box) ||
        ![value.width, value.height].every(
          (n) => Number.isInteger(n) && n > 0 && n <= 32768,
        ) ||
        !["circle", "box"].includes(value.shape || "circle") ||
        typeof value.image !== "string" ||
        value.image.length > 8 * 1024 * 1024 ||
        !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(
          value.image,
        )
      )
        return;
      this.clear();
      this.revision = value.revision;
      if (sequenced) this.markerId = value.markerId;
      this.value = value;
      const generation = this.generation,
        expires = this.clock() + this.marker.cameraTTL(value.ttl);
      this.expiry = this.schedule(() => {
        if (generation === this.generation) this.clear("expired");
      }, this.marker.cameraTTL(value.ttl));
      // Small lettering shrank to only 6–8 pixels at 160px. Preserve enough
      // texture without turning every camera frame into an expensive scan.
      const size = Math.min(
        value.box[2],
        (value.box[3] * value.height) / value.width,
      );
      this.canvas.width = Math.max(
        160,
        Math.min(
          320,
          Math.floor((320 * value.width) / value.height),
          Math.ceil(12000 / size),
        ),
      );
      this.canvas.height = Math.max(
        1,
        Math.round((this.canvas.width * value.height) / value.width),
      );
      if (this.canvas.height > 320) return this.clear("frame-size");
      const image = (this.loading = new this.Image());
      image.onload = () => {
        if (generation !== this.generation || this.clock() >= expires) return;
        image.onload = image.onerror = null;
        this.loading = null;
        const pixels = this.read(image);
        if (!pixels) return this.clear("reference-unavailable");
        this.reference = template(
          pixels,
          this.canvas.width,
          this.canvas.height,
          value.box,
        );
        if (!this.reference) return this.clear("low-texture");
        this.svg.setAttribute("viewBox", `0 0 ${value.width} ${value.height}`);
        let misses = 0,
          rendered = false;
        const tick = () => {
          if (generation !== this.generation) return;
          if (this.clock() >= expires) return this.clear("expired");
          if (!this.visible()) return this.clear("renderer-not-visible");
          const live = this.read(this.source());
          const next = live && follow(this.reference, live, this.previous);
          if (!next) {
            // One missed/undecoded video frame must not silently kill the
            // whole hint. Hide immediately (never freeze a stale box), then
            // allow at most two fresh-frame retries inside the original TTL.
            this.visibility(true);
            if (++misses >= 3)
              return this.clear(live ? "tracking-lost" : "frame-unavailable");
            this.timer = this.schedule(tick, 100);
            return;
          }
          misses = 0;
          this.previous = next;
          const outline = this.marker.createMarker(
            this.document,
            next.box,
            value.width,
            value.height,
            value.shape || "circle",
          );
          if (!outline) return this.clear("invalid-box");
          // Animate only the first stroke, not each local position update.
          if (this.svg.firstChild) outline.style.animation = "none";
          this.svg.replaceChildren(outline);
          this.visibility(false);
          if (!rendered) {
            rendered = true;
            this.receipt("rendered");
          }
          this.timer = this.schedule(tick, 100);
        };
        tick();
      };
      image.onerror = () => {
        if (generation === this.generation) this.clear("reference-unavailable");
      };
      image.src = value.image;
    }
    read(source) {
      if (
        !source ||
        !this.context ||
        source.readyState === 0 ||
        source.readyState === 1
      )
        return null;
      try {
        const sw = source.videoWidth || source.naturalWidth,
          sh = source.videoHeight || source.naturalHeight;
        if (
          sw &&
          sh &&
          Math.abs(sw / sh - this.canvas.width / this.canvas.height) > 0.03
        )
          return null;
        const w = this.canvas.width,
          h = this.canvas.height;
        this.context.drawImage(source, 0, 0, w, h);
        const rgba = this.context.getImageData(0, 0, w, h).data;
        const out = new Uint8Array(w * h);
        for (let i = 0; i < out.length; i++)
          out[i] = Math.round(
            0.299 * rgba[i * 4] +
              0.587 * rgba[i * 4 + 1] +
              0.114 * rgba[i * 4 + 2],
          );
        return out;
      } catch {
        return null;
      }
    }
  }
  return { template, follow, Overlay };
});
