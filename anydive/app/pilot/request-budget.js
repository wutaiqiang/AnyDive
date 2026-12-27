// Local admission allowance, NOT a provider tokenizer or billing guarantee.
// Match the transport's conservative text/image fallback and reserve room for
// generated output plus transport tool schemas. Only one brain round is in
// flight for a task. Tight budgets buffer side effects until actual usage.
function reserve(base, checkpoint) {
  let images = 0;
  const text = JSON.stringify({ base, checkpoint }, (key, value) => {
    if (key === "image_url") {
      images++;
      return undefined;
    }
    return value;
  });
  return (
    Buffer.byteLength(text) +
    images * 4096 +
    8192 +
    Math.max(2048, Number(base.max_output_tokens) || 0)
  );
}
module.exports = { reserve };
