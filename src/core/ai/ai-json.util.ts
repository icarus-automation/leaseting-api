export function unwrapJson(text: string): string | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();

  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  const sliced = candidate.slice(start, end + 1);
  return sliced === text ? null : sliced;
}
