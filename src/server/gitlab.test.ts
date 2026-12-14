import { describe, expect, test } from "vitest";
import { createGitLabClient, GitLabHttpError } from "./gitlab";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function textResponse(data: string, status = 200): Response {
  return new Response(data, { status });
}

const API = "https://gl.example/api/v4";

describe("createGitLabClient", () => {
  test("listCommits строит endpoint и заголовок токена", async () => {
    const calls: { url: string; headers: Headers }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
      calls.push({ url: String(input), headers: new Headers(init?.headers) });
      return jsonResponse([
        { id: "aaa", short_id: "aaa", title: "t", message: "t", parent_ids: [], created_at: "2026-01-01T00:00:00Z" },
      ]);
    };
    const c = createGitLabClient({ apiUrl: API, token: "tok", fetch });
    const commits = await c.listCommits("india-2.0/p", { refName: "abc", since: "2026-01-01T00:00:00Z", perPage: 100, page: 2 });
    expect(calls[0].url).toBe(
      `${API}/projects/${encodeURIComponent("india-2.0/p")}/repository/commits?ref_name=abc&since=2026-01-01T00%3A00%3A00Z&per_page=100&page=2`,
    );
    expect(calls[0].headers.get("PRIVATE-TOKEN")).toBe("tok");
    expect(commits).toHaveLength(1);
    expect(commits[0].id).toBe("aaa");
  });

  test("listCommits запрашивает историю файла по первой родительской ветке", async () => {
    let url = "";
    const fetch: typeof globalThis.fetch = async (input) => {
      url = String(input);
      return jsonResponse([]);
    };
    const client = createGitLabClient({ apiUrl: API, token: "tok", fetch });
    const path = "external-services/services/demo/values.yaml.gotmpl";
    await client.listCommits("group/gitops", { path, firstParent: true, perPage: 1 });
    const params = new URL(url).searchParams;
    expect(params.get("path")).toBe(path);
    expect(params.get("first_parent")).toBe("true");
    expect(params.get("per_page")).toBe("1");
    expect(params.has("ref_name")).toBe(false);
  });

  test("getRepositoryTree пагинирует, пока страница полная", async () => {
    const urls: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      urls.push(url);
      const page = Number(new URL(url).searchParams.get("page") ?? "1");
      // 100 записей на pages 1-2, пустая на page 3
      if (page >= 3) return jsonResponse([]);
      const start = (page - 1) * 100;
      const entries = Array.from({ length: 100 }, (_, i) => ({
        type: "blob" as const,
        path: `external-services/services/svc${start + i}/values.yaml.gotmpl`,
        name: "values.yaml.gotmpl",
      }));
      return jsonResponse(entries);
    };
    const c = createGitLabClient({ apiUrl: API, token: "tok", fetch });
    const tree = await c.getRepositoryTree("india-2.0/p", { recursive: true, perPage: 100 });
    expect(tree).toHaveLength(200);
    expect(tree[0]).toMatchObject({ type: "blob" });
    // три запроса: page 1, 2, 3
    expect(urls.map((u) => new URL(u).searchParams.get("page"))).toEqual(["1", "2", "3"]);
  });

  test("getRawFile возвращает содержимое, параметризуя ref", async () => {
    let url = "";
    const fetch: typeof globalThis.fetch = async (input) => {
      url = String(input);
      return textResponse("image: r/x:abc");
    };
    const c = createGitLabClient({ apiUrl: API, token: "tok", fetch });
    const body = await c.getRawFile("india-2.0/p", "ext/services/x/values.yaml.gotmpl", "main");
    expect(url).toContain("/repository/files/ext%2Fservices%2Fx%2Fvalues.yaml.gotmpl/raw?ref=main");
    expect(body).toBe("image: r/x:abc");
  });

  test("getTag мапит name и commit.id", async () => {
    const fetch = async () => jsonResponse({ name: "4.6.2", commit: { id: "deadbeef" } });
    const c = createGitLabClient({ apiUrl: API, token: "tok", fetch });
    const tag = await c.getTag("india-2.0/p", "4.6.2");
    expect(tag).toEqual({ name: "4.6.2", commit: { id: "deadbeef" } });
  });

  test("getMergeRequestsForCommit бьёт в нужный endpoint", async () => {
    let url = "";
    const fetch: typeof globalThis.fetch = async (input) => {
      url = String(input);
      return jsonResponse([{ iid: 42, title: "Fix", description: "d" }]);
    };
    const c = createGitLabClient({ apiUrl: API, token: "tok", fetch });
    const mrs = await c.getMergeRequestsForCommit("india-2.0/p", "deadbeef");
    expect(url).toContain("/repository/commits/deadbeef/merge_requests");
    expect(mrs[0]).toEqual({ iid: 42, title: "Fix", description: "d" });
  });

  test("searchProjects возвращает список проектов", async () => {
    let url = "";
    const fetch: typeof globalThis.fetch = async (input) => {
      url = String(input);
      return jsonResponse([{ id: 1, path_with_namespace: "india-2.0/ext/docgenerator" }]);
    };
    const c = createGitLabClient({ apiUrl: API, token: "tok", fetch });
    const projects = await c.searchProjects("docgenerator");
    expect(url).toContain("/projects?search=docgenerator");
    expect(projects).toEqual([{ id: 1, path_with_namespace: "india-2.0/ext/docgenerator" }]);
  });

  test("404 бросает GitLabHttpError со статусом", async () => {
    const fetch = async () => jsonResponse({ message: "404 Not found" }, 404);
    const c = createGitLabClient({ apiUrl: API, token: "tok", fetch });
    await expect(c.getRawFile("india-2.0/p", "missing.yaml")).rejects.toMatchObject({
      status: 404,
    });
    await expect(c.getCommit("india-2.0/p", "x")).rejects.toBeInstanceOf(GitLabHttpError);
  });
});
