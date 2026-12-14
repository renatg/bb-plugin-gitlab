import { describe, expect, test, vi } from "vitest";
import {
  collectTasksFromCommits,
  discoverServices,
  enrichIncompleteTasks,
  resolveDeployedCommit,
  syncService,
  TASK_SCAN_VERSION,
} from "./sync";
import { GitLabHttpError, type GitLabClient } from "./gitlab";
import type { JiraClient } from "./jira";
import type { Store } from "./store";
import type { Commit, PublishedTask, TreeEntry } from "./types";

function makeTree(entries: Array<{ path: string; type?: "tree" | "blob" }>): TreeEntry[] {
  return entries.map((e) => ({
    type: e.type ?? "blob",
    path: e.path,
    name: e.path.split("/").pop()!,
  }));
}

function commit(over: Partial<Commit> & { id: string }): Commit {
  return {
    short_id: over.id.slice(0, 8),
    title: over.title ?? "t",
    message: over.message ?? "",
    parent_ids: [],
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

describe("discoverServices", () => {
  test("обнаруживает сервисы только в external-services и dedicated-services", async () => {
    const tree = makeTree([
      { path: "external-services/services/docgenerator/values.yaml.gotmpl" },
      { path: "external-services/services/docgenerator/other.yaml" },
      { path: "dedicated-services/services/api/values.yaml.gotmpl" },
      { path: "some-other/section/service/values.yaml.gotmpl" },
      { path: "external-services/global-vars.yaml.gotmpl" },
    ]);
    const gitlab = {
      getRepositoryTree: async () => tree,
      getRawFile: async (_p: string, fp: string) =>
        fp.includes("api")
          ? "containers:\n  main:\n    image: r/api:4.6.2\n"
          : "containers:\n  main:\n    image: r/doc:687b98c9\n",
    } as unknown as GitLabClient;

    const services = await discoverServices(gitlab, "india-2.0/infra/devops/kubernetes-india-2-dev");

    expect(services.map((s) => s.name).sort()).toEqual(["api", "docgenerator"]);
    const doc = services.find((s) => s.name === "docgenerator")!;
    expect(doc.section).toBe("external-services");
    expect(doc.imageTags).toEqual(["687b98c9"]);
    const api = services.find((s) => s.name === "api")!;
    expect(api.section).toBe("dedicated-services");
    expect(api.imageTags).toEqual(["4.6.2"]);
  });

  test("каталог без values.yaml.gotmpl игнорируется", async () => {
    const tree = makeTree([{ path: "external-services/services/empty/README.md" }]);
    const gitlab = {
      getRepositoryTree: async () => tree,
      getRawFile: async () => "",
    } as unknown as GitLabClient;
    expect(await discoverServices(gitlab, "p")).toEqual([]);
  });
});

describe("resolveDeployedCommit", () => {
  test("sha-тэг резолвится в полный id через getCommit", async () => {
    const gitlab = {
      getCommit: async () => ({
        id: "687b98c9aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        short_id: "687b98c9",
        title: "t",
        message: "",
        parent_ids: [],
        created_at: "",
      }),
    } as unknown as GitLabClient;
    await expect(resolveDeployedCommit(gitlab, "repo", "687b98c9")).resolves.toEqual({
      kind: "sha",
      sha: "687b98c9aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    });
  });

  test("semver резолвится через getTag", async () => {
    const gitlab = {
      getTag: async () => ({ name: "4.6.2", commit: { id: "deadbeef" } }),
    } as unknown as GitLabClient;
    await expect(resolveDeployedCommit(gitlab, "repo", "4.6.2")).resolves.toEqual({
      kind: "semver",
      sha: "deadbeef",
    });
  });

  test("latest возвращает kind latest", async () => {
    const gitlab = {} as GitLabClient;
    await expect(resolveDeployedCommit(gitlab, "repo", "latest")).resolves.toEqual({
      kind: "latest",
    });
    await expect(resolveDeployedCommit(gitlab, "repo", "ind-latest")).resolves.toEqual({
      kind: "latest",
    });
  });

  test("getTag 404 → null", async () => {
    const gitlab = {
      getTag: async () => {
        throw Object.assign(new Error("404"), { status: 404 });
      },
    } as unknown as GitLabClient;
    await expect(resolveDeployedCommit(gitlab, "repo", "9.9.9")).resolves.toBeNull();
  });
});

describe("collectTasksFromCommits", () => {
  test("извлекает ключи из message и из MR merge-коммита", async () => {
    const commits = [
      commit({ id: "merge1", parent_ids: ["a", "b"], message: "Merge IND2-1" }),
      commit({ id: "plain1", message: "fix IND-2" }),
    ];
    const gitlab = {
      getMergeRequestsForCommit: async (projectId: string, sha: string) =>
        sha === "merge1"
          ? [{ iid: 42, title: "T IND2-9", description: "d" }]
          : [],
    } as unknown as GitLabClient;

    const tasks = await collectTasksFromCommits(
      gitlab,
      "repo",
      commits,
      /(?:IND|IND2)-\d+/g,
    );

    const byCommit = Object.fromEntries(tasks.map((t) => [t.commitSha, t.jiraKey]));
    expect(byCommit.plain1).toBe("IND-2");
    // merge-коммит: ключи из message И из MR title/description
    expect(tasks.filter((t) => t.commitSha === "merge1").map((t) => t.jiraKey).sort()).toEqual([
      "IND2-1",
      "IND2-9",
    ]);
    const mergeTask = tasks.find((t) => t.commitSha === "merge1" && t.jiraKey === "IND2-9")!;
    expect(mergeTask.mrIid).toBe(42);
    expect(mergeTask.deployedAt).toBe("2026-01-01T00:00:00Z");
  });

  test("дедуплицирует ключ, повторенный в message и MR", async () => {
    const commits = [commit({ id: "m", parent_ids: ["a", "b"], message: "fix IND2-7" })];
    const gitlab = {
      getMergeRequestsForCommit: async () => [{ iid: 1, title: "IND2-7 again", description: null }],
    } as unknown as GitLabClient;
    const tasks = await collectTasksFromCommits(gitlab, "repo", commits, /IND2-\d+/g);
    expect(tasks.filter((t) => t.jiraKey === "IND2-7").length).toBe(1);
  });

  test("по ссылке из squash-коммита ищет ключи в MR и связывает их с нужным MR", async () => {
    const getMergeRequestsForCommit = vi.fn(async () => [
      { iid: 10, title: "Другая задача IND2-4", description: null },
      { iid: 11, title: "Доработка", description: "Закрывает IND2-2" },
    ]);
    const tasks = await collectTasksFromCommits(
      { getMergeRequestsForCommit } as unknown as GitLabClient,
      "group/repo",
      [
        commit({ id: "squash", title: "IND2-1", message: "Body\n\nSee merge request group/repo!11", parent_ids: ["a"] }),
        commit({ id: "plain", message: "IND2-3", parent_ids: ["a"] }),
      ],
      /IND2-\d+/g,
    );

    expect(getMergeRequestsForCommit.mock.calls).toEqual([["group/repo", "squash"]]);
    expect(tasks).toMatchObject([
      { jiraKey: "IND2-1", commitSha: "squash", mrIid: null },
      { jiraKey: "IND2-2", commitSha: "squash", mrIid: 11 },
      { jiraKey: "IND2-3", commitSha: "plain", mrIid: null },
    ]);
  });
});

describe("syncService", () => {
  function makeStore(cursorSha: string | null, scanVersion = TASK_SCAN_VERSION) {
    const mem = new Map<string, unknown>();
    const tasks: unknown[] = [];
    const store = {
      getSyncCursor: () =>
        cursorSha ? { commitSha: cursorSha, syncedAt: "2026-01-01T00:00:00Z", scanVersion } : null,
      setSyncCursor: (k: string, c: unknown) => void mem.set(`cursor:${k}`, c),
      upsertTasks: (t: unknown[]) => tasks.push(...t),
    } as unknown as Store;
    return { store, mem, tasks };
  }

  const FULL_A = "687b98c9aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const FULL_B = "aaaa1111bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const commitBySha: Record<string, Commit> = {
    "687b98c9": commit({ id: FULL_A, message: "dev" }),
    "aaaa1111": commit({ id: FULL_B, message: "dev" }),
  };

  test("полная загрузка: пустой курсор → обход от коммита, курсор выставлен", async () => {
    const { store, mem } = makeStore(null);
    const gitlab = {
      getCommit: async (_p: string, sha: string) => commitBySha[sha],
      listCommits: async () => [
        commit({ id: FULL_A, message: "fix IND2-1" }),
        commit({ id: FULL_B, message: "fix IND2-3" }),
      ],
      getMergeRequestsForCommit: async () => [],
    } as unknown as GitLabClient;
    const jira = {
      getIssue: async (key: string) => ({
        key,
        summary: `S ${key}`,
        status: "Done",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-02T00:00:00Z",
      }),
    } as unknown as JiraClient;

    const result = await syncService(gitlab, jira, store as Store, {
      service: { key: "k1", section: "external-services", name: "n", imageTags: ["687b98c9"], sourceRepo: "repo" },
      sourceRepo: "repo",
      periodDays: 90,
      keyPattern: /(?:IND|IND2)-\d+/g,
    });

    expect(result.added).toBe(2);
    expect(mem.get("cursor:k1")).toEqual(expect.objectContaining({ commitSha: FULL_A }));
  });

  test("инкремент: задеплоенный коммит не изменился → ранний выход, 0 задач", async () => {
    const { store, tasks, mem } = makeStore(FULL_A);
    let listCalls = 0;
    const gitlab = {
      getCommit: async (_p: string, sha: string) => commitBySha[sha],
      listCommits: async () => {
        listCalls += 1;
        return [commit({ id: FULL_A, message: "fix IND2-1" })];
      },
      getMergeRequestsForCommit: async () => [],
    } as unknown as GitLabClient;
    const jira = { getIssue: async () => null } as unknown as JiraClient;

    const result = await syncService(gitlab, jira, store as Store, {
      service: { key: "k1", section: "s", name: "n", imageTags: ["687b98c9"], sourceRepo: "repo" },
      sourceRepo: "repo",
      periodDays: 90,
      keyPattern: /IND2-\d+/g,
    });

    expect(result.added).toBe(0);
    expect(tasks).toHaveLength(0);
    expect(listCalls).toBe(0);
    expect(mem.get("cursor:k1")).toBeUndefined();
  });

  test("инкремент запрашивает у GitLab только разницу между курсором и деплоем", async () => {
    const { store, tasks } = makeStore(FULL_B);
    const listCommits = vi.fn(async () => [
      commit({ id: FULL_A, message: "fix IND2-1" }),
      commit({ id: "older-merged-commit", message: "fix IND2-3", created_at: "2025-12-30T00:00:00Z" }),
    ]);
    const gitlab = {
      getCommit: async (_p: string, sha: string) => commitBySha[sha],
      listCommits,
      getMergeRequestsForCommit: async () => [],
    } as unknown as GitLabClient;
    const jira = {
      getIssue: async (key: string) => ({
        key,
        summary: "s",
        status: "Done",
        createdAt: "2026-01-01T00:00:00Z",
        updatedAt: "2026-01-02T00:00:00Z",
      }),
    } as unknown as JiraClient;

    await syncService(gitlab, jira, store as Store, {
      service: { key: "k1", section: "s", name: "n", imageTags: ["687b98c9"], sourceRepo: "repo" },
      sourceRepo: "repo",
      periodDays: 90,
      keyPattern: /IND2-\d+/g,
    });

    expect(listCommits).toHaveBeenCalledExactlyOnceWith("repo", expect.objectContaining({
      refName: `${FULL_B}..${FULL_A}`,
      page: 1,
    }));
    expect(tasks).toMatchObject([{ jiraKey: "IND2-1" }, { jiraKey: "IND2-3" }]);
  });

  test.each([
    { cursorSha: FULL_A, scanVersion: 3, expectedRefs: [FULL_A] },
    { cursorSha: FULL_B, scanVersion: TASK_SCAN_VERSION, expectedRefs: [`${FULL_B}..${FULL_A}`, FULL_A] },
  ])("перечитывает период при старой версии поиска или недоступном диапазоне ($scanVersion)", async ({
    cursorSha,
    scanVersion,
    expectedRefs,
  }) => {
    const { store, mem } = makeStore(cursorSha, scanVersion);
    const refs: string[] = [];
    const gitlab = {
      getCommit: async () => commitBySha["687b98c9"],
      listCommits: async (_repo: string, { refName }: { refName: string }) => {
        refs.push(refName);
        if (refName !== FULL_A) throw new GitLabHttpError(404, "Commit range not found");
        return [commit({ id: FULL_A, message: "IND2-1" })];
      },
    } as unknown as GitLabClient;

    await syncService(gitlab, { getIssue: async () => null }, store, {
      service: { key: "k1", section: "s", name: "n", imageTags: ["687b98c9"], sourceRepo: "repo" },
      sourceRepo: "repo",
      periodDays: 90,
      keyPattern: /IND2-\d+/g,
    });

    expect(refs).toEqual(expectedRefs);
    expect(mem.get("cursor:k1")).toMatchObject({ commitSha: FULL_A, scanVersion: TASK_SCAN_VERSION });
  });

  test("getIssue 404 → задача пишется с пустыми title/status/датами", async () => {
    const { store, tasks } = makeStore(null);
    const gitlab = {
      getCommit: async (_p: string, sha: string) => commitBySha[sha],
      listCommits: async () => [commit({ id: FULL_A, message: "fix IND2-1" })],
      getMergeRequestsForCommit: async () => [],
    } as unknown as GitLabClient;
    const jira = { getIssue: async () => null } as unknown as JiraClient;

    await syncService(gitlab, jira, store as Store, {
      service: { key: "k1", section: "s", name: "n", imageTags: ["687b98c9"], sourceRepo: "repo" },
      sourceRepo: "repo",
      periodDays: 90,
      keyPattern: /IND2-\d+/g,
    });

    expect(tasks).toHaveLength(1);
    const t = tasks[0] as { title: string; status: string; createdAt: string; updatedAt: string };
    expect(t.title).toBe("");
    expect(t.status).toBe("");
    expect(t.createdAt).toBe("");
    expect(t.updatedAt).toBe("");
  });

  test("локальное обновление без предыдущего деплоя не сканирует историю исходника", async () => {
    const { store, tasks, mem } = makeStore(null);
    const listCommits = vi.fn(async () => [commit({ id: "values-tip" })]);
    const gitlab = {
      getCommit: async () => commitBySha["687b98c9"],
      listCommits,
    } as unknown as GitLabClient;

    await expect(syncService(gitlab, { getIssue: async () => null }, store, {
      service: { key: "k1", section: "s", name: "n", imageTags: ["687b98c9"], sourceRepo: "repo" },
      sourceRepo: "repo",
      periodDays: 90,
      keyPattern: /IND2-\d+/g,
      gitOpsHistory: { project: "gitops", path: "values.yaml.gotmpl", tip: commit({ id: "values-tip" }), latestOnly: true },
    })).rejects.toThrow("не найден тег предыдущего деплоя");
    expect(listCommits).toHaveBeenCalledExactlyOnceWith("gitops", expect.objectContaining({
      path: "values.yaml.gotmpl",
      refName: "values-tip",
      firstParent: true,
    }));
    expect(tasks).toEqual([]);
    expect(mem.get("cursor:k1")).toBeUndefined();
  });

  test("enrichIncompleteTasks дополняет задачи без заголовка или дат", async () => {
    const tasks: PublishedTask[] = [
      {
        serviceKey: "k1",
        jiraKey: "IND2-1",
        title: "",
        status: "",
        createdAt: "",
        updatedAt: "",
        commitSha: "a",
        mrIid: null,
        deployedAt: "2026-01-01T00:00:00Z",
      },
      {
        serviceKey: "k1",
        jiraKey: "IND2-2",
        title: "Already",
        status: "Done",
        createdAt: "c",
        updatedAt: "u",
        commitSha: "b",
        mrIid: null,
        deployedAt: "2026-01-02T00:00:00Z",
      },
    ];
    tasks.push({
      ...tasks[1],
      jiraKey: "IND2-3",
      commitSha: "c",
      createdAt: "",
      updatedAt: "",
    });
    const store = {
      listTasks: () => tasks,
      upsertTasks: (incoming: PublishedTask[]) => {
        for (const t of incoming) {
          const i = tasks.findIndex((x) => x.jiraKey === t.jiraKey);
          if (i >= 0) tasks[i] = t;
        }
      },
    } as unknown as Store;
    const calls: string[] = [];
    const jira = {
      getIssue: async (key: string) => {
        calls.push(key);
        return {
          key,
          summary: "Fixed",
          status: "In Progress",
          createdAt: "c1",
          updatedAt: "u1",
        };
      },
    } as unknown as JiraClient;

    const result = await enrichIncompleteTasks(jira, store, "k1");

    expect(result.enriched).toBe(2);
    expect(calls).toEqual(["IND2-1", "IND2-3"]);
    expect(tasks[0].title).toBe("Fixed");
    expect(tasks[0].updatedAt).toBe("u1");
    expect(tasks[1].title).toBe("Already");
    expect(tasks[2]).toMatchObject({ createdAt: "c1", updatedAt: "u1" });
  });
});
