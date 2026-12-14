export const DEFAULT_JIRA_KEY_PATTERN = "\\b[A-Z][A-Z0-9_]+-\\d+\\b";
const LEGACY_JIRA_KEY_PATTERN = "(?:IND|IND2)-\\d+";

export function createJiraKeyPattern(configured: string): RegExp {
  const pattern = configured === LEGACY_JIRA_KEY_PATTERN ? DEFAULT_JIRA_KEY_PATTERN : configured;
  return new RegExp(pattern, "g");
}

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
