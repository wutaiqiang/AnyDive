// Speaker identity for one-to-many calls.
//
// The owner keeps the enrolled owner voiceprint. Other participants are either
// matched to an enrolled speaker profile (when SpeakerGate provides one) or
// clustered by voiceprint similarity for the duration of the call so the same
// voice keeps the same label across turns. No guest audio or embedding is
// persisted here.
const { cosine, l2normalize } = require("./voiceprint");

const DEFAULT_THRESHOLD = Number(process.env.ANYDIVE_GUEST_THRESHOLD) || 0.42;
const FOLLOW_MARGIN = 0.16;
const MIN_CREATE_SECONDS = Number(process.env.ANYDIVE_GUEST_MIN_SECONDS) || 0.8;
const MAX_GUESTS = 8;

class SpeakerDirectory {
  constructor({
    threshold = DEFAULT_THRESHOLD,
    followThreshold = Math.max(0.22, threshold - FOLLOW_MARGIN),
    minCreateSeconds = MIN_CREATE_SECONDS,
    limit = MAX_GUESTS,
    translate = (text) => text,
    clock = () => performance.now(),
  } = {}) {
    this.threshold = threshold;
    this.followThreshold = followThreshold;
    this.minCreateSeconds = minCreateSeconds;
    this.limit = limit;
    this.translate = translate;
    this.clock = clock;
    this.ownerName = translate("Owner");
    this.guests = [];
    this.serial = 0;
    this.active = "owner";
    this.lastAt = 0;
  }
  reset() {
    this.guests = [];
    this.serial = 0;
    this.active = "owner";
    this.lastAt = 0;
  }
  owner() {
    return {
      id: "owner",
      name: this.ownerName,
      role: "owner",
      known: true,
      score: 1,
    };
  }
  bestMatch(embedding) {
    if (!embedding?.length) return null;
    let best = null;
    for (const guest of this.guests) {
      const score = cosine(embedding, guest.embedding);
      if (!best || score > best.score) best = { guest, score };
    }
    return best;
  }
  match(embedding) {
    const best = this.bestMatch(embedding);
    return best && best.score >= this.threshold ? best : null;
  }
  touchGuest(guest, embedding) {
    if (!embedding?.length) return;
    if (!guest.embedding?.length) {
      guest.embedding = Array.from(embedding);
      guest.turns = 1;
      return;
    }
    const weight = Math.min(0.35, 1 / ((guest.turns || 1) + 1));
    const blended = new Float32Array(guest.embedding.length);
    for (let i = 0; i < blended.length; i++)
      blended[i] =
        guest.embedding[i] * (1 - weight) + (embedding[i] || 0) * weight;
    guest.embedding = Array.from(l2normalize(blended));
    guest.turns = (guest.turns || 1) + 1;
  }
  // Identify without creating a new guest cluster (safe during speculation).
  peek(verdict) {
    if (verdict?.known && verdict.owner) return this.owner();
    if (verdict?.reason === "unenrolled")
      return { ...this.owner(), known: false, score: 0 };
    const unidentified = () => ({
      id: "guest",
      name: this.translate("Unidentified speaker"),
      role: "guest",
      known: false,
      score: verdict?.score ?? 0,
    });
    // A failed/short evaluation is neither an owner nor a remembered guest.
    // Do not train clusters or inherit a preceding person's nickname from it.
    if (verdict?.known !== true) return unidentified();
    if (verdict.speakerId) {
      const existing = this.guests.find(
        (guest) => guest.id === String(verdict.speakerId),
      );
      return {
        id: String(verdict.speakerId),
        name: String(
          verdict.speakerName || existing?.name || this.translate("Guest"),
        ),
        role: "guest",
        known: true,
        score: verdict.score ?? 0,
      };
    }
    const best = this.bestMatch(verdict.embedding);
    if (best && best.score >= this.followThreshold)
      return {
        id: best.guest.id,
        name: best.guest.name,
        role: "guest",
        known: true,
        score: verdict.score ?? 0,
      };
    return unidentified();
  }
  identify(verdict) {
    const speaker = this.peek(verdict);
    if (speaker.id !== "guest") {
      this.active = speaker.id;
      this.lastAt = this.clock();
      let guest = this.guests.find((row) => row.id === speaker.id);
      if (!guest && speaker.role === "guest") {
        guest = {
          id: speaker.id,
          name: speaker.name || this.translate("Guest"),
          embedding: verdict?.embedding?.length
            ? Array.from(verdict.embedding)
            : [],
          createdAt: this.lastAt,
          lastAt: this.lastAt,
          turns: 1,
        };
        this.guests.push(guest);
        if (this.guests.length > this.limit) this.guests.shift();
      } else if (guest) {
        guest.lastAt = this.lastAt;
        if (speaker.name) guest.name = speaker.name;
        this.touchGuest(guest, verdict?.embedding);
      }
      return speaker;
    }
    if (
      verdict?.known === true &&
      verdict.owner === false &&
      verdict?.embedding?.length
    ) {
      const best = this.bestMatch(verdict.embedding);
      const seconds = Number.isFinite(verdict.seconds)
        ? verdict.seconds
        : undefined;
      const canCreate = seconds == null || seconds >= this.minCreateSeconds;
      if (best && best.score >= this.followThreshold) {
        this.touchGuest(best.guest, verdict.embedding);
        this.active = best.guest.id;
        this.lastAt = this.clock();
        best.guest.lastAt = this.lastAt;
        return {
          id: best.guest.id,
          name: best.guest.name,
          role: "guest",
          known: true,
          score: verdict.score ?? 0,
        };
      }
      if (!canCreate) {
        this.active = "guest";
        this.lastAt = this.clock();
        return speaker;
      }
      let serial = this.serial + 1;
      while (this.guests.some((guest) => guest.id === "guest-" + serial))
        serial++;
      this.serial = serial;
      const guest = {
        id: "guest-" + serial,
        name: this.translate("Guest {n}", { n: this.serial }),
        embedding: Array.from(verdict.embedding),
        createdAt: this.clock(),
        lastAt: this.clock(),
        turns: 1,
      };
      this.guests.push(guest);
      if (this.guests.length > this.limit) this.guests.shift();
      this.active = guest.id;
      this.lastAt = guest.lastAt;
      return {
        id: guest.id,
        name: guest.name,
        role: "guest",
        known: true,
        score: verdict.score ?? 0,
      };
    }
    this.active = "guest";
    this.lastAt = this.clock();
    return speaker;
  }
  adopt(profile) {
    if (!profile?.id) return null;
    const id = String(profile.id);
    let guest = this.guests.find((row) => row.id === id);
    if (!guest) {
      guest = {
        id,
        name: profile.name || this.translate("Guest"),
        embedding: profile.embedding?.length
          ? Array.from(profile.embedding)
          : [],
        createdAt: this.clock(),
        lastAt: this.clock(),
        turns: 1,
      };
      this.guests.push(guest);
      if (this.guests.length > this.limit) this.guests.shift();
    } else {
      if (profile.name) guest.name = profile.name;
      if (profile.embedding?.length)
        guest.embedding = Array.from(profile.embedding);
      guest.lastAt = this.clock();
    }
    this.active = guest.id;
    this.lastAt = guest.lastAt;
    return {
      id: guest.id,
      name: guest.name,
      role: "guest",
      known: true,
      score: 1,
    };
  }
  remove(id) {
    const before = this.guests.length;
    this.guests = this.guests.filter((guest) => guest.id !== id);
    if (this.active === id) this.active = "owner";
    return this.guests.length !== before;
  }
  list() {
    return [
      { id: "owner", name: this.ownerName, role: "owner" },
      ...this.guests.map(({ id, name }) => ({ id, name, role: "guest" })),
    ];
  }
  rename(id, name) {
    const value = String(name || "")
      .trim()
      .slice(0, 40);
    if (!value || !id) return false;
    if (id === "owner") {
      this.ownerName = value;
      return true;
    }
    const guest = this.guests.find((row) => row.id === id);
    if (!guest) return false;
    guest.name = value;
    return true;
  }
}

module.exports = { SpeakerDirectory, DEFAULT_THRESHOLD, MAX_GUESTS };
