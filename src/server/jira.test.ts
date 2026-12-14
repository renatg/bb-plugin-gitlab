import { describe, expect, test } from "vitest";
import { createJiraClient } from "./jira";

describe("createJiraClient", () => {
  test("getIssue возвращает key/summary/status/url", async () => {
    const fetch = async () =>
      new Response(
        JSON.stringify({ key: "IND2-123", fields: { summary: "Fix thing", status: { name: "In Progress" } } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    const c = createJiraClient({ baseUrl: "https://jira.example.com", token: "tok", fetch });
    const issue = await c.getIssue("IND2-123");
    expect(issue).toEqual({
      key: "IND2-123",
      summary: "Fix thing",
      status: "In Progress",
      url: "https://jira.example.com/browse/IND2-123",
    });
  });

  test("404 возвращает null", async () => {
    const fetch = async () => new Response("", { status: 404 });
    const c = createJiraClient({ baseUrl: "https://jira.example.com", token: "tok", fetch });
    await expect(c.getIssue("IND2-404")).resolves.toBeNull();
  });

  test("отправляет Authorization: Bearer", async () => {
    let auth = "";
    const fetch = async (_url: string, init?: RequestInit) => {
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