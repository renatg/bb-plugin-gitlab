import { describe, expect, test, vi } from "vitest";
import { createFakePluginHost, makeHostResponse } from "@get-bb/plugin-sdk/testing";
import { createPlugin } from "../../server";
import type { GitLabClient } from "./gitlab";
import type { JiraClient } from "./jira";
import { createStore } from "./store";
import { TASK_SCAN_VERSION } from "./sync";
import type { Commit } from "./types";

function stubGitlab(over: Partial<GitLabClient> = {}): GitLabClient {
  return {
    getRepositoryTree: async () => [],
    getRawFile: async () => "",
    getCommit: async () => ({ id: "x", short_id: "x", title: "", message: "", parent_ids: [], created_at: "" }),
    getTag: async () => ({ name: "", commit: { id: "" } }),
    listCommits: async () => [],
    getMergeRequestsForCommit: async () => [],
    searchProjects: async () => [],
    getProject: async () => ({ id: 1, path_with_namespace: "", default_branch: "main" }),
    ...over,
  };
}

function stubJira(): JiraClient {
  return { getIssue: async () => null };
}

const SETTINGS = {
  gitlabApiUrl: "https://gl-1.2pp.dev/api/v4",
  gitlabToken: "tok",
  gitopsProject: "india-2.0/infrastructure/devops/kubernetes-india-2-dev",
  jiraBaseUrl: "https://jira.2pp.dev",
  jiraToken: "jtok",
  jiraApiVersion: "2",
  jiraKeyPattern: "(?:IND|IND2)-\\d+",
  periodDays: 90,
};

async function host(gitlab: GitLabClient, jira: JiraClient = stubJira()) {
  const plugin = createPlugin({
    createGitLab: () => gitlab,
    createJira: () => jira,
  });
  const fake = createFakePluginHost({ pluginId: "gitlab", settings: SETTINGS });
  const { bb, harness } = fake;
  await plugin(bb);
  return harness;
}

describe("server factory", () => {
  test("выбирает GitOps-проект и читает кэш выбранного окружения", async () => {
    const serviceKey = "external-services/services/docgenerator";
    const path = `${serviceKey}/values.yaml.gotmpl`;
    const getRepositoryTree = vi.fn<GitLabClient["getRepositoryTree"]>(async () => [
      { type: "blob", path, name: "values.yaml.gotmpl" },
    ]);
    const getRawFile = vi.fn<GitLabClient["getRawFile"]>(async (project) => (
      `containers:\n  main:\n    image: r/doc:${project.split("-").at(-1)}-latest\n`
    ));
    const h = await host(stubGitlab({ getRepositoryTree, getRawFile }));

    expect(await h.behavior.callRpc("list", { environment: "stage" }))
      .toEqual({ sections: [], lastSyncAt: null });
    for (const environment of ["dev", "stage", "hotfix", "prod"]) {
      const project = SETTINGS.gitopsProject.replace(/-dev$/, `-${environment}`);
      await h.behavior.callRpc("refresh", { environment });
      expect(getRepositoryTree).toHaveBeenLastCalledWith(project, { recursive: true, perPage: 100 });
      expect(getRawFile).toHaveBeenLastCalledWith(project, path, undefined);
      expect(await h.behavior.callRpc("listServices", { environment })).toMatchObject({
        services: [{ imageTags: [`${environment}-latest`], sourceRepo: null }],
      });
    }

    await h.behavior.callRpc("setMapping", { environment: "stage", serviceKey, sourceRepo: "group/repo" });
    expect(await h.behavior.callRpc("listServices", { environment: "stage" })).toMatchObject({
      services: [{ imageTags: ["stage-latest"], sourceRepo: "group/repo" }],
    });
    expect(await h.behavior.callRpc("listServices", null)).toMatchObject({
      services: [{ imageTags: ["dev-latest"], sourceRepo: "group/repo" }],
    });
    expect(await h.behavior.callRpc("list", { environment: "stage" })).toMatchObject({
      lastSyncAt: expect.any(String),
    });
  });

  test("listServices возвращает пустой список до refresh", async () => {
    const h = await host(stubGitlab());
    const res = await h.behavior.callRpc("listServices", null);
    expect(res).toEqual({ services: [] });
  });

  test("refresh обнаруживает и сохраняет сервисы", async () => {
    const gitlab = stubGitlab({
      getRepositoryTree: async () => [
        { type: "blob", path: "external-services/services/docgenerator/values.yaml.gotmpl", name: "values.yaml.gotmpl" },
      ],
      getRawFile: async () => "containers:\n  main:\n    image: r/doc:687b98c9\n",
    });
    const h = await host(gitlab);
    await h.behavior.callRpc("refresh", {});
    const res = await h.behavior.callRpc("listServices", null);
    expect(res).toEqual({
      services: [
        { key: "external-services/services/docgenerator", section: "external-services", name: "docgenerator", imageTags: ["687b98c9"], sourceRepo: null },
      ],
    });
  });

  test("setMapping/clearMapping отражаются в listServices", async () => {
    const gitlab = stubGitlab({
      getRepositoryTree: async () => [
        { type: "blob", path: "external-services/services/docgenerator/values.yaml.gotmpl", name: "values.yaml.gotmpl" },
      ],
      getRawFile: async () => "containers:\n  main:\n    image: r/doc:687b98c9\n",
    });
    const h = await host(gitlab);
    await h.behavior.callRpc("refresh", {});
    await h.behavior.callRpc("setMapping", { serviceKey: "external-services/services/docgenerator", sourceRepo: "india-2.0/ext/docgenerator" });
    let res = await h.behavior.callRpc("listServices", null);
    expect((res as { services: { sourceRepo: string | null }[] }).services[0].sourceRepo).toBe("india-2.0/ext/docgenerator");
    await h.behavior.callRpc("clearMapping", { serviceKey: "external-services/services/docgenerator" });
    res = await h.behavior.callRpc("listServices", null);
    expect((res as { services: { sourceRepo: string | null }[] }).services[0].sourceRepo).toBeNull();
  });

  test("searchRepos делегирует клиенту", async () => {
    const gitlab = stubGitlab({
      searchProjects: async () => [{ id: 7, path_with_namespace: "india-2.0/ext/docgenerator" }],
    });
    const h = await host(gitlab);
    const res = await h.behavior.callRpc("searchRepos", { query: "doc" });
    expect(res).toEqual({ projects: [{ id: 7, path_with_namespace: "india-2.0/ext/docgenerator" }] });
  });

  test("секреты не выходят в listServices", async () => {
    const h = await host(stubGitlab());
    const res = await h.behavior.callRpc("listServices", null);
    const json = JSON.stringify(res);
    expect(json).not.toContain("tok");
    expect(json).not.toContain("jtok");
  });
});

describe("refresh and cached services", () => {
  const serviceKey = "external-services/services/demo";
  const serviceFile = { type: "blob" as const, path: `${serviceKey}/values.yaml.gotmpl`, name: "values.yaml.gotmpl" };
  const commit = { id: "abcdef0", short_id: "abcdef0", title: "", message: "", parent_ids: [], created_at: new Date().toISOString() };

  test("в hotfix ищет задачи по тегам Helm-шаблона и уже сохранённому маппингу", async () => {
    const hotfixProject = SETTINGS.gitopsProject.replace(/-dev$/, "-hotfix");
    const previousSha = "abcdef1";
    const latestValues = { ...commit, id: "latest-values" };
    const previousValues = { ...commit, id: "previous-values" };
    const listCommits = vi.fn<GitLabClient["listCommits"]>(async (project, opts) => {
      if (project === hotfixProject) return opts.perPage === 1 ? [latestValues] : [latestValues, previousValues];
      return opts.refName === `${previousSha}..${commit.id}` ? [{ ...commit, message: "IND2-25 fix" }] : [];
    });
    const { bb, harness } = createFakePluginHost({ pluginId: "gitlab", settings: SETTINGS });
    await createPlugin({
      createGitLab: () => stubGitlab({
        getRepositoryTree: async () => [serviceFile],
        getRawFile: async (_project, _path, ref) => (
          `image: {{ .Values.infrastructure.registry.urls.externalServices }}/demo:${ref === previousValues.id ? previousSha : commit.id}`
        ),
        getCommit: async (_project, sha) => ({ ...commit, id: sha }),
        listCommits,
      }),
      createJira: stubJira,
    })(bb);

    await harness.behavior.callRpc("refresh", {});
    await harness.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/repo" });
    const store = createStore(bb.storage.database(), "hotfix");
    store.setSyncCursor(serviceKey, {
      commitSha: commit.id, syncedAt: commit.created_at, scanVersion: 2, gitOpsRef: latestValues.id,
    });

    await expect(harness.behavior.callRpc("refresh", { environment: "hotfix" })).resolves.toEqual({ ok: true });

    expect(store.listServices()).toMatchObject([{ sourceRepo: "group/repo", imageTags: [commit.id] }]);
    expect(store.listTaskDeployments(serviceKey)).toMatchObject([{ jiraKey: "IND2-25", deployment: { imageTag: commit.id } }]);
    expect(listCommits).toHaveBeenCalledWith(
      "group/repo", { refName: `${previousSha}..${commit.id}`, perPage: 100, page: 1, since: undefined },
    );
    expect(store.getSyncCursor(serviceKey)).toMatchObject({ scanVersion: TASK_SCAN_VERSION, gitOpsRef: latestValues.id });
  });

  test("обновляет только разницу двух деплоев, в том числе после очистки задач", async () => {
    const anotherServiceKey = "external-services/services/another";
    const anotherFile = { ...serviceFile, path: `${anotherServiceKey}/values.yaml.gotmpl` };
    const previousSha = "abcdef1";
    const latestValues = { ...commit, id: "latest-values" };
    const sameTagValues = { ...commit, id: "same-tag-values", created_at: new Date(Date.now() - 3_600_000).toISOString() };
    const previousValues = { ...commit, id: "previous-values" };
    const getRepositoryTree = vi.fn(async () => [serviceFile, anotherFile]);
    const getRawFile = vi.fn<GitLabClient["getRawFile"]>(async (_project, path, ref) => {
      if (path === anotherFile.path) return "image: r/another:latest";
      const tag = ref === previousValues.id ? previousSha : commit.id;
      return `image: r/demo:${tag}`;
    });
    const title = "EXS-1489 Add AGENTS.md and CHANGELOG.md";
    const listCommits = vi.fn<GitLabClient["listCommits"]>(async (project, opts) => {
      if (project === SETTINGS.gitopsProject) {
        return opts.perPage === 1 ? [latestValues] : [latestValues, sameTagValues, previousValues];
      }
      return [{ ...commit, title, message: title }];
    });
    const getIssue = vi.fn(async (key: string) => ({
      key, summary: "Add AGENTS.md and CHANGELOG.md", status: "Done", createdAt: commit.created_at, updatedAt: commit.created_at,
    }));
    const { bb, harness } = createFakePluginHost({ pluginId: "gitlab", settings: SETTINGS });
    await createPlugin({
      createGitLab: () => stubGitlab({
        getRepositoryTree,
        getRawFile,
        getCommit: async (_project, ref) => ({ ...commit, id: ref === "main" ? commit.id : ref, message: title }),
        listCommits,
      }),
      createJira: () => ({ getIssue }),
    })(bb);

    await harness.behavior.callRpc("refresh", {});
    expect(await harness.behavior.callRpc("list", {})).toMatchObject({
      sections: [{
        services: [
          { key: anotherServiceKey },
          { key: serviceKey, lastDeployedAt: sameTagValues.created_at, lastRefreshedAt: null, tasks: [] },
        ],
      }],
    });
    await harness.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/repo" });
    await harness.behavior.callRpc("setMapping", { serviceKey: anotherServiceKey, sourceRepo: "group/another" });
    const previousSync = "2026-01-01T00:00:00Z";
    await bb.storage.kv.set("lastSyncAt", previousSync);
    const store = createStore(bb.storage.database());
    const cursor = { commitSha: commit.id, syncedAt: previousSync, scanVersion: 3 };
    store.setSyncCursor(serviceKey, cursor);
    store.setSyncCursor(anotherServiceKey, cursor);
    store.setServiceRefreshedAt(serviceKey, previousSync);
    store.setServiceRefreshedAt(anotherServiceKey, previousSync);
    store.upsertTasks([{
      serviceKey: anotherServiceKey,
      jiraKey: "IND-1",
      title: "Another service task",
      status: "Done",
      createdAt: commit.created_at,
      updatedAt: commit.created_at,
      commitSha: commit.id,
      mrIid: null,
      deployedAt: commit.created_at,
    }]);
    getRepositoryTree.mockClear();
    getRawFile.mockClear();

    await expect(harness.behavior.callRpc("refresh", { serviceKey })).resolves.toEqual({ ok: true });

    expect(getRepositoryTree).not.toHaveBeenCalled();
    expect(getRawFile.mock.calls).toEqual([
      [SETTINGS.gitopsProject, serviceFile.path, latestValues.id],
      [SETTINGS.gitopsProject, serviceFile.path, sameTagValues.id],
      [SETTINGS.gitopsProject, serviceFile.path, previousValues.id],
    ]);
    expect(listCommits.mock.calls.filter(([project]) => project !== SETTINGS.gitopsProject)).toEqual([
      ["group/repo", { refName: `${previousSha}..${commit.id}`, perPage: 100, page: 1, since: undefined }],
    ]);
    expect(getIssue).toHaveBeenCalledExactlyOnceWith("EXS-1489");
    expect(store.getSyncCursor(serviceKey)).toEqual(cursor);
    const refreshedAt = store.listServicesWithRefreshTime().find((service) => service.key === serviceKey)?.lastRefreshedAt;
    expect(Date.parse(refreshedAt ?? "")).toBeGreaterThan(Date.parse(previousSync));
    expect(await harness.behavior.callRpc("list", {})).toMatchObject({
      sections: [{
        services: [
          { key: anotherServiceKey, lastRefreshedAt: previousSync, tasks: [{ jiraKey: "IND-1" }] },
          {
            key: serviceKey,
            lastDeployedAt: sameTagValues.created_at,
            lastRefreshedAt: refreshedAt,
            tasks: [{
              jiraKey: "EXS-1489",
              deployment: { id: sameTagValues.id, imageTag: commit.id, deployedAt: sameTagValues.created_at },
            }],
          },
        ],
      }],
      lastSyncAt: previousSync,
    });

    await expect(harness.behavior.callRpc("clearTasks", { serviceKey })).resolves.toEqual({ ok: true });
    expect(store.listTasks(serviceKey)).toEqual([]);
    expect(store.getSyncCursor(serviceKey)).toBeNull();
    expect(store.getSyncCursor(anotherServiceKey)).toEqual(cursor);
    expect(store.listTasks(anotherServiceKey)).toMatchObject([{ jiraKey: "IND-1" }]);
    expect(store.listServicesWithRefreshTime()).toMatchObject([
      { key: anotherServiceKey, lastRefreshedAt: previousSync },
      { key: serviceKey, lastDeployedAt: sameTagValues.created_at, lastRefreshedAt: null },
    ]);
    expect(store.listServices()).toMatchObject([
      { key: anotherServiceKey, sourceRepo: "group/another" },
      { key: serviceKey, sourceRepo: "group/repo", imageTags: [commit.id] },
    ]);

    await harness.behavior.callRpc("refresh", { serviceKey });
    expect(store.listTasks(serviceKey)).toMatchObject([{ jiraKey: "EXS-1489" }]);
    expect(store.getSyncCursor(serviceKey)).toBeNull();
  });

  test("запрашивает повторяющийся ключ Jira один раз за обновление, включая 404", async () => {
    const anotherServiceKey = "external-services/services/another";
    const getIssue = vi.fn(async () => null);
    const h = await host(stubGitlab({
      getRepositoryTree: async () => [
        serviceFile,
        { ...serviceFile, path: `${anotherServiceKey}/values.yaml.gotmpl` },
      ],
      getRawFile: async () => `image: r/demo:${commit.id}`,
      getCommit: async () => ({ ...commit, message: "" }),
      listCommits: async (project) => project === SETTINGS.gitopsProject ? [] : [
        { ...commit, message: "IND2-1" },
        { ...commit, id: "abcdef1", message: "IND2-1" },
      ],
    }), { getIssue });
    await h.behavior.callRpc("refresh", {});
    await h.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/repo" });
    await h.behavior.callRpc("setMapping", { serviceKey: anotherServiceKey, sourceRepo: "group/another" });

    await h.behavior.callRpc("refresh", {});
    expect(getIssue).toHaveBeenCalledExactlyOnceWith("IND2-1");

    await h.behavior.callRpc("refresh", {});
    expect(getIssue.mock.calls).toEqual([["IND2-1"], ["IND2-1"]]);
  });

  test("общее обновление группирует задачи по деплоям и переносит ожидающие задачи в историю", async () => {
    const now = Date.now();
    const createdAt = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString();
    const latestImage = "7f78d02d";
    const previousImage = "2.4.0";
    const previousSha = "abcdef1";
    const baseSha = "abcdef2";
    const branch = "release/main";
    const headSha = "abcdef3";
    const unlinked = {
      ...commit, id: "abcdef4", title: "Уточнить конфигурацию",
      web_url: "https://gl-1.2pp.dev/group/repo/-/commit/abcdef4",
    };
    const secondUnlinked = { ...commit, id: "abcdef5", title: "Поправить описание" };
    const snapshots = [
      { ...commit, id: "latest-values", created_at: createdAt(0), tag: latestImage },
      { ...commit, id: "previous-values", created_at: createdAt(3), tag: previousImage },
      { ...commit, id: "older-values", created_at: createdAt(100), tag: baseSha },
    ];
    const listCommits = vi.fn<GitLabClient["listCommits"]>(async (project, opts) => {
      if (project === SETTINGS.gitopsProject) return opts.perPage === 1 ? snapshots.slice(0, 1) : snapshots;
      const ranges: Record<string, string> = {
        [`${previousSha}..${latestImage}`]: "EXS-1",
        [`${baseSha}..${previousSha}`]: "EXS-2",
        [`${latestImage}..${headSha}`]: "EXS-3",
      };
      const tasks: Commit[] = opts.refName && ranges[opts.refName] ? [{
        ...commit, id: opts.refName, message: ranges[opts.refName], created_at: createdAt(5),
      }] : [];
      if (opts.refName === `${latestImage}..${headSha}`) {
        tasks.push(
          { ...commit, id: "feature-branch", title: "Feat/exs 3", created_at: createdAt(5) },
          { ...unlinked, created_at: createdAt(5) },
          { ...secondUnlinked, created_at: createdAt(5) },
          { ...commit, id: "merge", parent_ids: ["a", "b"], title: "Merge branch 'feature'", created_at: createdAt(5) },
          { ...commit, id: "merge-title", title: "Merge branch 'main'", created_at: createdAt(5) },
        );
      }
      return tasks;
    });
    const getIssue = vi.fn(stubJira().getIssue);
    const h = await host(stubGitlab({
      getRepositoryTree: async () => [serviceFile],
      getRawFile: async (_project, _path, ref) => (
        `image: r/demo:${snapshots.find((snapshot) => snapshot.id === ref)?.tag ?? snapshots[0].tag}`
      ),
      getProject: async () => ({ id: 1, path_with_namespace: "group/repo", default_branch: branch }),
      getCommit: async (_project, ref) => ({ ...commit, id: ref === branch ? headSha : ref }),
      getTag: async (_project, tag) => ({ name: tag, commit: { id: previousSha } }),
      listCommits,
    }), { getIssue });
    await h.behavior.callRpc("refresh", {});
    await h.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/repo" });
    await h.behavior.callRpc("refresh", {});

    expect(await h.behavior.callRpc("list", {})).toMatchObject({
      sections: [{ services: [{
        tasks: [
          { jiraKey: "EXS-1", deployment: { imageTag: latestImage, deployedAt: createdAt(0) } },
          { jiraKey: "EXS-2", deployment: { imageTag: previousImage, deployedAt: createdAt(3) } },
        ],
        pendingTasks: [
          { jiraKey: "EXS-3", link: "https://jira.2pp.dev/browse/EXS-3" },
          { jiraKey: null, commitSha: unlinked.id, title: unlinked.title, link: unlinked.web_url },
          { jiraKey: null, commitSha: secondUnlinked.id, title: secondUnlinked.title },
        ],
      }] }],
    });
    expect(await h.behavior.callRpc("list", { since: createdAt(2).slice(0, 10) })).toMatchObject({
      sections: [{ services: [{
        tasks: [{ jiraKey: "EXS-1" }],
        pendingTasks: expect.arrayContaining([expect.objectContaining({ jiraKey: "EXS-3" })]),
      }] }],
    });

    listCommits.mockClear();
    snapshots.unshift({ ...snapshots[0], id: "metadata-only" });
    await h.behavior.callRpc("refresh", {});
    expect(listCommits.mock.calls.filter(([project]) => project !== SETTINGS.gitopsProject)).toEqual([
      ["group/repo", { refName: `${latestImage}..${headSha}`, page: 1, perPage: 100, since: undefined }],
    ]);
    expect(await h.behavior.callRpc("list", {})).toMatchObject({
      sections: [{ services: [{ tasks: [
        { deployment: { id: "latest-values" } },
        { deployment: { id: "previous-values" } },
      ] }] }],
    });

    snapshots.unshift({ ...snapshots[0], id: "new-deployment", tag: headSha });
    await h.behavior.callRpc("refresh", { serviceKey });
    expect(await h.behavior.callRpc("list", {})).toMatchObject({
      sections: [{ services: [{
        pendingTasks: [],
        tasks: expect.arrayContaining([
          expect.objectContaining({ jiraKey: "EXS-3", deployment: expect.objectContaining({ imageTag: headSha }) }),
          expect.objectContaining({
            jiraKey: null, commitSha: unlinked.id, title: unlinked.title, link: unlinked.web_url,
            deployment: expect.objectContaining({ imageTag: headSha }),
          }),
        ]),
      }] }],
    });
    expect(getIssue).not.toHaveBeenCalledWith("");
  });

  test("ошибка Jira отклоняет refresh и сохраняет дату последнего успешного обновления", async () => {
    let jiraAvailable = false;
    const h = await host(stubGitlab({
      getRepositoryTree: async () => [serviceFile],
      getRawFile: async () => `image: r/demo:${commit.id}`,
      getCommit: async () => ({ ...commit, message: "IND2-1" }),
      listCommits: async (project) => project === SETTINGS.gitopsProject ? [] : [{ ...commit, message: "IND2-1" }],
    }), {
      async getIssue() {
        if (!jiraAvailable) throw new Error("Jira request failed (401)");
        return null;
      },
    });

    await h.behavior.callRpc("refresh", {});
    await h.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/repo" });
    const before = await h.behavior.callRpc("list", {});
    await expect(h.behavior.callRpc("refresh", {})).rejects.toThrow("Jira request failed (401)");
    expect(await h.behavior.callRpc("list", {})).toEqual(before);

    jiraAvailable = true;
    await expect(h.behavior.callRpc("refresh", {})).resolves.toEqual({ ok: true });
  });

  test("смена репозитория сбрасывает историю и курсор даже при совпадающем коммите", async () => {
    let startReading!: () => void;
    const reading = new Promise<void>((resolve) => { startReading = resolve; });
    let finishReading!: () => void;
    const readComplete = new Promise<void>((resolve) => { finishReading = resolve; });
    const h = await host(stubGitlab({
      getRepositoryTree: async () => [serviceFile],
      getRawFile: async () => `image: r/demo:${commit.id}`,
      getCommit: async () => ({ ...commit, message: "" }),
      listCommits: async (repo) => {
        if (repo === SETTINGS.gitopsProject) return [];
        if (repo === "group/old") {
          startReading();
          await readComplete;
          return [{ ...commit, message: "IND2-1" }];
        }
        return [{ ...commit, message: "IND2-2" }];
      },
    }));

    const listTasks = async () => {
      const { sections } = await h.behavior.callRpc("list", {}) as {
        sections: { services: { tasks: { jiraKey: string }[] }[] }[];
      };
      return sections[0].services[0].tasks.map(({ jiraKey }) => jiraKey);
    };

    await h.behavior.callRpc("refresh", {});
    await h.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/old" });
    const refresh = h.behavior.callRpc("refresh", {});
    await reading;
    const changeMapping = h.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/new" });
    finishReading();
    await Promise.all([refresh, changeMapping]);
    expect(await listTasks()).toEqual([]);
    await h.behavior.callRpc("refresh", {});
    expect(await listTasks()).toEqual(["IND2-2"]);
    await h.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/new" });
    expect(await listTasks()).toEqual(["IND2-2"]);
  });

  test("исчезнувшие сервисы скрываются, а при возвращении сохраняют маппинг", async () => {
    let present = true;
    const h = await host(stubGitlab({
      getRepositoryTree: async () => present ? [serviceFile] : [],
      getRawFile: async () => "image: r/demo:latest",
    }));

    await h.behavior.callRpc("refresh", {});
    await h.behavior.callRpc("setMapping", { serviceKey, sourceRepo: "group/repo" });
    present = false;
    await h.behavior.callRpc("refresh", {});
    expect(await h.behavior.callRpc("listServices", null)).toEqual({ services: [] });
    expect(await h.behavior.callRpc("list", {})).toMatchObject({ sections: [] });

    present = true;
    await h.behavior.callRpc("refresh", {});
    expect(await h.behavior.callRpc("listServices", null)).toMatchObject({
      services: [{ key: serviceKey, sourceRepo: "group/repo" }],
    });
  });
});

describe("host selection", () => {
  async function hostWithDefaultClients(opts: {
    hostList?: ReturnType<typeof makeHostResponse>[];
    callHostRpc?: (call: { method: string; input: unknown; hostId: string }) => unknown;
    factories?: Parameters<typeof createPlugin>[0];
  } = {}) {
    const fake = createFakePluginHost({
      pluginId: "gitlab",
      settings: SETTINGS,
      experimental_callHostRpc: opts.callHostRpc,
    });
    const { bb, harness } = fake;
    harness.sdk.stub("hosts.list", async () => opts.hostList ?? []);
    const plugin = createPlugin(opts.factories);
    await plugin(bb);
    return harness;
  }

  test("hosts возвращает список машин и пустой выбор по умолчанию", async () => {
    const h = await hostWithDefaultClients({
      hostList: [
        makeHostResponse({ id: "h1", name: "machine" }),
        makeHostResponse({ id: "h2", name: "off", status: "disconnected" }),
      ],
    });
    const res = (await h.behavior.callRpc("hosts", null)) as {
      hosts: { id: string; name: string; connected: boolean }[];
      hostId: string;
    };
    expect(res).toEqual({
      hosts: [
        { id: "h1", name: "machine", connected: true },
        { id: "h2", name: "off", connected: false },
      ],
      hostId: "",
    });
  });

  test("setHost сохраняет выбор, setHost('') сбрасывает на сервер", async () => {
    const h = await hostWithDefaultClients({
      hostList: [makeHostResponse({ id: "h1", name: "machine" })],
    });
    await h.behavior.callRpc("setHost", { hostId: "h1" });
    expect(((await h.behavior.callRpc("hosts", null)) as { hostId: string }).hostId).toBe("h1");
    await h.behavior.callRpc("setHost", { hostId: "" });
    expect(((await h.behavior.callRpc("hosts", null)) as { hostId: string }).hostId).toBe("");
  });

  test("выбранная машина → buildClients передаёт remoteFetch, который ходит через httpGet", async () => {
    const calls: { method: string; input: unknown; hostId: string }[] = [];
    let capturedFetch: typeof fetch | undefined;
    const h = await hostWithDefaultClients({
      hostList: [makeHostResponse({ id: "h1", name: "machine" })],
      callHostRpc: (call) => {
        calls.push(call);
        return { status: 200, body: JSON.stringify({ ok: true }) };
      },
      factories: {
        createGitLab: (opts) => {
          capturedFetch = opts.fetch;
          return stubGitlab();
        },
      },
    });
    await h.behavior.callRpc("setHost", { hostId: "h1" });
    await h.behavior.callRpc("searchRepos", { query: "doc" });

    expect(capturedFetch).toBeDefined();
    const res = await capturedFetch!("https://gl/api/v4/x", {
      headers: { "PRIVATE-TOKEN": "tok" },
    });
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const direct = calls[0];
    expect(direct).toMatchObject({ method: "httpGet", hostId: "h1" });
    expect((direct.input as { headers: Record<string, string> }).headers).toMatchObject({
      "PRIVATE-TOKEN": "tok",
    });
  });

  test("без выбора машины fetch не передаётся (нативный запрос)", async () => {
    let capturedFetch: typeof fetch | undefined;
    const h = await hostWithDefaultClients({
      hostList: [makeHostResponse({ id: "h1", name: "machine" })],
      factories: {
        createGitLab: (opts) => {
          capturedFetch = opts.fetch;
          return stubGitlab();
        },
      },
    });
    await h.behavior.callRpc("searchRepos", { query: "doc" });
    expect(capturedFetch).toBeUndefined();
  });

  test("секреты не выходят в hosts", async () => {
    const h = await hostWithDefaultClients({
      hostList: [makeHostResponse({ id: "h1", name: "machine" })],
    });
    const json = JSON.stringify(await h.behavior.callRpc("hosts", null));
    expect(json).not.toContain("tok");
    expect(json).not.toContain("jtok");
  });

  test("setHost на недоступную машину отклоняется и не сохраняет выбор", async () => {
    const h = await hostWithDefaultClients({
      hostList: [makeHostResponse({ id: "h1", name: "machine" })],
    });
    await expect(h.behavior.callRpc("setHost", { hostId: "missing" })).rejects.toThrow();
    expect(((await h.behavior.callRpc("hosts", null)) as { hostId: string }).hostId).toBe("");
  });

  test("недоступная машина → refresh пробрасывает ошибку, а не молчит", async () => {
    const h = await hostWithDefaultClients({
      hostList: [makeHostResponse({ id: "h1", name: "machine" })],
      callHostRpc: () => {
        throw new Error("host down");
      },
    });
    await h.behavior.callRpc("setHost", { hostId: "h1" });
    await expect(h.behavior.callRpc("refresh", {})).rejects.toThrow();
  });

  test("сохранённая в kv неактивная машина сбрасывается на сервер при загрузке", async () => {
    const fake = createFakePluginHost({
      pluginId: "gitlab",
      settings: SETTINGS,
      experimental_callHostRpc: () => ({ status: 200, body: "{}" }),
    });
    const { bb, harness } = fake;
    await bb.storage.kv.set("host", "gone");
    harness.sdk.stub("hosts.list", async () => [makeHostResponse({ id: "h1", name: "machine" })]);
    const plugin = createPlugin();
    await plugin(bb);
    expect(((await harness.behavior.callRpc("hosts", null)) as { hostId: string }).hostId).toBe("");
  });
});

describe("list: link на лету и lastSyncAt", () => {
  async function seededHost() {
    const fake = createFakePluginHost({ pluginId: "gitlab", settings: SETTINGS });
    const { bb, harness } = fake;
    const plugin = createPlugin({ createGitLab: () => stubGitlab() });
    await plugin(bb);
    const db = bb.storage.database();
    db.prepare(
      `INSERT INTO services (key, section, name, image_tags)
       VALUES ('external-services/services/docgenerator', 'external-services', 'docgenerator', '[]')`,
    ).run();
    createStore(db).setMapping("external-services/services/docgenerator", "india-2.0/ext/docgenerator");
    db.prepare(
      `INSERT INTO published_tasks (service_key, jira_key, commit_sha, deployed_at, title, status, created_at, updated_at)
       VALUES ('external-services/services/docgenerator', 'IND2-1', 'abc', '2026-01-01T00:00:00Z', 'Fix thing', 'Done', '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z')`,
    ).run();
    return harness;
  }

  test("link строится из текущего jiraBaseUrl", async () => {
    const h = await seededHost();
    const res = (await h.behavior.callRpc("list", {})) as {
      sections: { services: { tasks: { link: string; createdAt: string }[] }[] }[];
    };
    const t = res.sections[0].services[0].tasks[0];
    expect(t.link).toBe("https://jira.2pp.dev/browse/IND2-1");
    expect(t.createdAt).toBe("2026-01-01T00:00:00Z");
  });

  test("lastSyncAt null до первой синхронизации", async () => {
    const h = await seededHost();
    const res = (await h.behavior.callRpc("list", {})) as { lastSyncAt: string | null };
    expect(res.lastSyncAt).toBeNull();
  });
});
