import { describe, expect, test, vi } from "vitest";
import { createFakePluginHost, makeHostResponse } from "@get-bb/plugin-sdk/testing";
import { createPlugin } from "../../server";
import type { GitLabClient } from "./gitlab";
import type { JiraClient } from "./jira";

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
  const commit = { id: "abcdef0", short_id: "abcdef0", title: "", parent_ids: [], created_at: new Date().toISOString() };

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
      listCommits: async () => [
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

  test("ошибка Jira отклоняет refresh и сохраняет дату последнего успешного обновления", async () => {
    let jiraAvailable = false;
    const h = await host(stubGitlab({
      getRepositoryTree: async () => [serviceFile],
      getRawFile: async () => `image: r/demo:${commit.id}`,
      getCommit: async () => ({ ...commit, message: "IND2-1" }),
      listCommits: async () => [{ ...commit, message: "IND2-1" }],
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
      `INSERT INTO services (key, section, name, image_tags, source_repo)
       VALUES ('external-services/services/docgenerator', 'external-services', 'docgenerator', '[]', 'india-2.0/ext/docgenerator')`,
    ).run();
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
