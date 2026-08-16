/**
 * Digs the JSON object out of a reply that wrapped it in something.
 *
 * Providers disagree about what "reply with JSON" means. DeepSeek returns a
 * bare object; Anthropic through OpenRouter fences it in ```json, and several
 * models add a sentence of preamble first. All three are the model complying —
 * only the packaging differs — so recovering the object is far better than
 * failing the turn and paying for a second completion.
 *
 * Without this, swapping KIT_MODEL_* to anything but DeepSeek fails on almost
 * every call, which would make the provider abstraction a setting nobody could
 * safely use.
 *
 * Returns null when there is nothing to recover, leaving the SDK's own error
 * intact rather than replacing it with a more confusing one.
 */
export function unwrapJson(text: string): string | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  const sliced = candidate.slice(start, end + 1);
  // Unchanged text means there was nothing wrong with the packaging, so the
  // parse failed on the content — repairing it again would only loop.
  return sliced === text ? null : sliced;
}
