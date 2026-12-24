// Reply audio belongs to one producer turn, not whichever request is currently
// speaking. Revoked tokens cannot reopen playback when a late model delta arrives.
class ReplyStreamGate {
  constructor() {
    this.current = null;
    this.revoked = new WeakSet();
  }
  admit(token) {
    if (
      !token ||
      typeof token !== "object" ||
      token.signal?.aborted ||
      this.revoked.has(token)
    )
      return false;
    if (this.current && this.current !== token) {
      if (!this.current.signal?.aborted) return false;
      this.revoke(this.current);
    }
    this.current = token;
    return true;
  }
  revoke(token = this.current) {
    if (!token || typeof token !== "object") return false;
    this.revoked.add(token);
    if (token !== this.current) return false;
    this.current = null;
    return true;
  }
}
module.exports = { ReplyStreamGate };
