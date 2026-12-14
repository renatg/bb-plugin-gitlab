import type { JiraIssue } from "./types";

export interface JiraClientOptions {
  baseUrl: string;
  token: string;
  fetch?: typeof fetch;
}

export interface JiraClient {
  getIssue(key: string): Promise<JiraIssue | null>;
}

export function createJiraClient(opts: JiraClientOptions): JiraClient {
  const baseUrl = opts.baseUrl.replace(/\/+$/, "");
  const fetchImpl = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  return {
    async getIssue(key: string): Promise<JiraIssue | null> {
      const res = await fetchImpl(
        `${baseUrl}/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,status`,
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
        fields: { summary?: string; status?: { name?: string } };
      };
      return {
        key: body.key,
        summary: body.fields?.summary ?? "",
        status: body.fields?.status?.name ?? "",
        url: `${baseUrl}/browse/${body.key}`,
      };
    },
  };
}