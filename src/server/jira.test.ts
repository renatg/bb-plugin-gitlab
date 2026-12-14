import { describe, expect, test } from "vitest";
import { createJiraClient } from "./jira";

describe("createJiraClient", () => {
  test("getIssue ходит на /rest/api/2/ и возвращает key/summary/status/createdAt/updatedAt", async () => {
    let url = "";
    const fetch: typeof globalThis.fetch = async (input) => {
      url = String(input);
      return new Response(
        JSON.stringify({
          key: "IND2-123",
          fields: {
            summary: "Fix thing",
            status: { name: "In Progress" },
            created: "2026-01-01T10:00:00.000+0000",
            updated: "2026-02-02T11:00:00.000+0000",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const c = createJiraClient({ baseUrl: "https://jira.example.com", token: "tok", fetch });
    const issue = await c.getIssue("IND2-123");
    expect(url).toBe(
      "https://jira.example.com/rest/api/2/issue/IND2-123?fields=summary,status,created,updated",
    );
    expect(issue).toEqual({
      key: "IND2-123",
      summary: "Fix thing",
      status: "In Progress",
      createdAt: "2026-01-01T10:00:00.000+0000",
      updatedAt: "2026-02-02T11:00:00.000+0000",
    });
  });

  test("apiVersion передан явно — ходит на указанную версию", async () => {
    let url = "";
    const fetch: typeof globalThis.fetch = async (input) => {
      url = String(input);
      return new Response(
        JSON.stringify({ key: "IND2-123", fields: { summary: "s", status: { name: "Done" } } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const c = createJiraClient({
      baseUrl: "https://jira.example.com",
      token: "tok",
      apiVersion: "3",
      fetch,
    });
    await c.getIssue("IND2-123");
    expect(url).toContain("/rest/api/3/issue/IND2-123");
  });

  test("404 возвращает null", async () => {
    const fetch = async () => new Response("", { status: 404 });
    const c = createJiraClient({ baseUrl: "https://jira.example.com", token: "tok", fetch });
    await expect(c.getIssue("IND2-404")).resolves.toBeNull();
  });

  test("отправляет Authorization: Bearer", async () => {
    let auth = "";
    const fetch: typeof globalThis.fetch = async (_input, init) => {
      auth = new Headers(init?.headers).get("Authorization") ?? "";
      return new Response(
        JSON.stringify({ key: "K", fields: { summary: "s", status: { name: "Done" } } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const c = createJiraClient({ baseUrl: "https://jira.example.com", token: "tok", fetch });
    await c.getIssue("K");
    expect(auth).toBe("Bearer tok");
  });
});
