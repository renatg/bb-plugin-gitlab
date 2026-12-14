export const DEFAULT_JIRA_KEY_PATTERN = "\\b[A-Z][A-Z0-9_]+-\\d+\\b";
const LEGACY_JIRA_KEY_PATTERN = "(?:IND|IND2)-\\d+";
const BRANCH_JIRA_REFERENCE = /(?<![\w./-])((?:[a-z][\w-]*\/)+)([a-z][a-z0-9_]+)(?:-|[ \t]+)(\d+)\b/gi;

export function createJiraKeyPattern(configured: string): RegExp {
  const pattern = configured === LEGACY_JIRA_KEY_PATTERN ? DEFAULT_JIRA_KEY_PATTERN : configured;
  return new RegExp(pattern, "g");
}

export function extractJiraKeys(text: string, pattern: RegExp): string[] {
  if (text == null) return [];
  const normalized = text.replace(BRANCH_JIRA_REFERENCE, (_match, prefix, project, issue) =>
    `${prefix}${project.toUpperCase()}-${issue}`,
  );
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of normalized.matchAll(pattern)) {
    const key = match[0];
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}
