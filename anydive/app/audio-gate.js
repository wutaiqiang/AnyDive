// Microphone admission policy for media playback.
//
// Envelope bleed and the system-audio recognizer describe what this computer
// is playing; the voiceprint describes who is speaking. Keep these signals
// separate and combine them here instead of disabling the voiceprint whenever
// a video is playing.

const clampScore = (value) =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

function classifyMic({
  text = "",
  owner = null,
  media = null,
  mediaSpeech = false,
  echo = false,
  othersAllowed = false,
  purpose = "command",
  threshold = 0.34,
} = {}) {
  const playing = !!media?.playing;
  const bleed = !!media?.bleed;
  const mic = Number(media?.mic) || 0;
  const system = Number(media?.system) || 0;
  const micLouder =
    media?.nearEnd === true || (system > 0 && mic > system * 1.25);
  const strongOwner = !!(
    owner?.known &&
    owner.owner &&
    clampScore(owner.score) >= threshold
  );
  const verifiedOwner = !!(
    owner?.known &&
    owner.owner &&
    clampScore(owner.score) >= (owner.threshold ?? threshold)
  );
  const accept = (reason) => ({ accept: true, reason });
  const drop = (reason) => ({ accept: false, reason });

  // Admitting a participant to a call is not permission to interrupt speech.
  // Unknown/failed identity is not an owner match. Explicitly unenrolled
  // devices retain the compatibility path, still subject to echo/bleed gates.
  // Ducking is temporary output etiquette, never desktop/turn authority.
  // Only the owner or an enrolled, allowed participant may dim narration.
  if (
    purpose === "duck" &&
    !(
      verifiedOwner ||
      (othersAllowed &&
        owner?.known &&
        owner.owner === false &&
        owner.speakerId)
    )
  )
    return drop("identity-pending");
  if (purpose === "interrupt") {
    if (owner?.known && !owner.owner) return drop("voiceprint");
    if (!owner?.known && owner?.reason !== "unenrolled")
      return drop("identity-pending");
  }

  // A match with what system-audio ASR just heard is echo unless the owner's
  // voice clearly dominates the microphone over the playback.
  if (echo && !(strongOwner && micLouder)) return drop("echo");

  // Loudness says where sound comes from, not who spoke. In particular a
  // confident guest match must not be reinterpreted as an owner over media.
  if (owner?.known && owner.owner === false && !othersAllowed)
    return drop("voiceprint");
  if (!owner?.known && owner?.reason !== "unenrolled" && !othersAllowed)
    return drop("identity-pending");

  if (!playing) return accept(strongOwner ? "owner" : "pass");

  // Envelope bleed proves the microphone is hearing the speakers. Only a
  // clearly louder owner voice may pass while that correlation is high.
  if (bleed && !micLouder) return drop("bleed");

  if (mediaSpeech && strongOwner) return accept("owner");
  if (bleed && micLouder) return accept("owner-over-media");

  // With headphones the microphone does not hear the playback even though
  // system-audio ASR is active; allow a different, non-echo utterance through.
  return accept(mediaSpeech ? "pass-through" : strongOwner ? "owner" : "pass");
}

// Duck speaker output only when the microphone is known to be receiving the
// playback. A recent bleed observation counts because the correlation itself
// drops as soon as the owner starts talking over the video.
function audibleForDuck(
  state,
  { recentBleedAt = 0, now = performance.now(), windowMs = 4000 } = {},
) {
  if (!state?.playing) return false;
  // nearEnd is calibrated against recent, fresh speaker leakage, not an
  // unverified VAD guess. The owner's onset may have destroyed correlation.
  if (state.nearEnd === true) return true;
  if (state.bleed) return true;
  if (clampScore(state.score) >= 0.55) return true;
  return recentBleedAt > 0 && now - recentBleedAt <= windowMs;
}

module.exports = { classifyMic, audibleForDuck };
