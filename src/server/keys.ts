export function extractJiraKeys(text: string, pattern: RegExp): string[] {
  if (text == null) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of text.matchAll(pattern)) {
    const key = match[0];
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}