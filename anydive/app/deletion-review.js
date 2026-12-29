const { Reobserve } = require("./input-guard");

// A single-use, in-flight authorization. Nothing here persists permission for
// another step, retries an unknown effect, or treats a yes as execution success.
async function reviewDeletion(
  detail,
  {
    signal,
    check = () => {},
    ask,
    restore,
    acknowledge,
    report = () => {},
    tr = (s) => s,
  } = {},
) {
  const current = () => {
    signal?.throwIfAborted();
    check();
  };
  current();
  const options = [tr("Cancel"), tr("Delete")];
  report("waiting");
  let answer;
  try {
    answer = await ask(
      {
        question: tr("Confirm deletion?") + "\n" + String(detail).slice(0, 500),
        options,
      },
      signal,
      { kind: "deletion" },
    );
    current();
  } catch (error) {
    report(error?.questionExpired ? "timeout" : "cancelled");
    if (error?.questionExpired && !signal?.aborted) return false;
    throw error;
  }
  if (answer !== options[1]) {
    report("cancelled");
    return false;
  }
  acknowledge?.();
  // Never inject a deletion into the confirmation UI, or a different external
  // app the owner brought forward while deciding.
  if (!(await restore(signal))) {
    current();
    report("rejected");
    throw new Reobserve(
      "Deletion target could not be restored; no deletion was sent",
      "focus-unavailable",
    );
  }
  current();
  report("answered"); // approval only; executor/eyes own dispatch/verification
  return true;
}
module.exports = { reviewDeletion };
