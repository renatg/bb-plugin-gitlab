import type { JiraIssue } from "./types";

export interface JiraClientOptions {
  baseUrl: string;
  token: string;
  apiVersion?: string;
  fetch?: typeof fetch;
}

export interface JiraClient {
  getIssue(key: string): Promise<JiraIssue | null>;
}

export function cacheJiraLookups(jira: JiraClient): JiraClient {
  const issues = new Map<string, Promise<JiraIssue | null>>();
  return {
    getIssue(key) {
      const cached = issues.get(key);
      if (cached) return cached;

      const lookup = jira.getIssue(key).catch((error) => {
        issues.delete(key);
        throw error;
      });
      issues.set(key, lookup);
      return lookup;
    },
  };
}

export function createJiraClient(opts: JiraClientOptions): JiraClient {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const apiVersion = opts.apiVersion ?? "2";
  const fetchImpl = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  return {
    async getIssue(key: string): Promise<JiraIssue | null> {
      const res = await fetchImpl(
        `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(key)}?fields=summary,status,created,updated`,
        {
          headers: {
            Authorization: `Bearer ${opts.token}`,
            Accept: "application/json",
          },
        },
      );
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Jira request failed (${res.status})`);
      const body = (await res.json()) as {
        key: string;
        fields: {
          summary?: string;
          status?: { name?: string };
          created?: string;
          updated?: string;
        };
      };
      return {
        key: body.key,
        summary: body.fields?.summary ?? "",
        status: body.fields?.status?.name ?? "",
        createdAt: body.fields?.created ?? "",
        updatedAt: body.fields?.updated ?? "",
      };
    },
  };
}
