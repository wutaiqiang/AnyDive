// Speaker identity for one-to-many calls.
//
// The owner keeps the enrolled owner voiceprint. Other participants are either
// matched to an enrolled speaker profile (when SpeakerGate provides one) or
// clustered by voiceprint similarity for the duration of the call so the same
// voice keeps the same label across turns. No guest audio or embedding is
// persisted here.
const { cosine } = require("./voiceprint");

const DEFAULT_THRESHOLD = Number(process.env.ANYDIVE_GUEST_THRESHOLD) || 0.5;
const MAX_GUESTS = 8;

class SpeakerDirectory {
  constructor({
    threshold = DEFAULT_THRESHOLD,
    limit = MAX_GUESTS,
    translate = (text) => text,
    clock = () => performance.now(),
  } = {}) {
    this.threshold = threshold;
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
  match(embedding) {
    if (!embedding?.length) return null;
    let best = null;
    for (const guest of this.guests) {
      const score = cosine(embedding, guest.embedding);
      if (score >= this.threshold && (!best || score > best.score))
        best = { guest, score };
    }
    return best;
  }
  // Identify without creating a new guest cluster (safe during speculation).
  peek(verdict) {
    if (!verdict?.known || verdict.owner) return this.owner();
    if (verdict.speakerId)
      return {
        id: String(verdict.speakerId),
        name: String(verdict.speakerName || this.translate("Guest")),
        role: "guest",
        known: true,
        score: verdict.score ?? 0,
      };
    const best = this.match(verdict.embedding);
    if (best)
      return {
        id: best.guest.id,
        name: best.guest.name,
        role: "guest",
        known: true,
        score: verdict.score ?? 0,
      };
    return {
      id: "guest",
      name: this.translate("Guest"),
      role: "guest",
      known: true,
      score: verdict.score ?? 0,
    };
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
        };
        this.guests.push(guest);
        if (this.guests.length > this.limit) this.guests.shift();
      } else if (guest) {
        guest.lastAt = this.lastAt;
        if (speaker.name) guest.name = speaker.name;
      }
      return speaker;
    }
    if (verdict?.embedding?.length) {
      const guest = {
        id: "guest-" + ++this.serial,
        name: this.translate("Guest {n}", { n: this.serial }),
        embedding: Array.from(verdict.embedding),
        createdAt: this.clock(),
        lastAt: this.clock(),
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
