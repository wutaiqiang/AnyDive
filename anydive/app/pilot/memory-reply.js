// Both APIs may return a plain string or a sequence of text parts. Reject
// mixed tool/refusal payloads before they enter the conversation parser.
function memoryReply(message, usage) {
  if (
    !message ||
    message.tool_calls?.length ||
    message.function_call ||
    message.refusal
  )
    throw Error("Expected a text-only memory response");
  let text = message.content;
  if (Array.isArray(text)) {
    if (
      !text.every(
        (part) =>
          ["text", "output_text"].includes(part?.type) &&
          typeof part.text === "string",
      )
    )
      throw Error("Unexpected memory content");
    text = text.map((part) => part.text).join("");
  }
  return {
    text,
    tokens: usage?.total_tokens,
    ...(usage?.estimated && { estimated: true }),
  };
}

function memoryList(text, maxChars = 5000) {
  // Model replies stay at 5k by default. Encrypted local snapshots may contain
  // more structured provenance, but even those have a fixed upper bound.
  if (
    !Number.isSafeInteger(maxChars) ||
    maxChars < 1 ||
    maxChars > 65536 ||
    typeof text !== "string" ||
    text.length > maxChars
  )
    throw Error("Invalid memory text");
  const list = JSON.parse(
    text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, ""),
  );
  if (!Array.isArray(list)) throw Error("Expected a memory list");
  return list;
}
module.exports = { memoryReply, memoryList };
