// Central safety net: some "reasoning" models (Qwen, DeepSeek-style) leak
// their internal <think>...</think> scratchpad into the actual reply.
// Stripped here once, centrally, so it never reaches a caller or breaks
// JSON parsing downstream.
//
// If nothing real is left after stripping (the whole response was just
// reasoning), that counts as a failure -- the caller should treat it the
// same as any other model-level failure and keep rotating.

function stripThinkTags(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return { text: '', wasStripped: false, isEmpty: true };
  }

  const stripped = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const wasStripped = stripped.length !== rawText.trim().length;

  return {
    text: stripped,
    wasStripped,
    isEmpty: stripped.length === 0,
  };
}

module.exports = stripThinkTags;
