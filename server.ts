import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createGitLabClient, type GitLabClient } from "./src/server/gitlab";
import { createJiraClient, type JiraClient } from "./src/server/jira";
import { hostContract } from "./src/server/hostContract";
import { makeRemoteFetch } from "./src/server/remoteFetch";
import { rpcContract } from "./src/server/rpcContract";
import { discoverServices, enrichMissingTitles, syncService } from "./src/server/sync";
import { createStore, migrate, type Store } from "./src/server/store";
import type { StoredService } from "./src/server/types";

export interface ClientFactories {
  createGitLab: (opts: {
    apiUrl: string;
    token: string;
    fetch?: typeof fetch;
  }) => GitLabClient;
  createJira: (opts: {
    baseUrl: string;
    token: string;
    apiVersion?: string;
    fetch?: typeof fetch;
  }) => JiraClient;
}

const HOST_KEY = "host";
const HOST_CALL_TIMEOUT_MS = 60000;
const LAST_SYNC_KEY = "lastSyncAt";

interface Settings {
  gitlabApiUrl: string;
  gitlabToken?: string;
  gitopsProject: string;
  jiraBaseUrl: string;
  jiraToken?: string;
  jiraApiVersion: string;
  jiraKeyPattern: string;
  periodDays: number;
}

export function createPlugin(factories?: Partial<ClientFactories>) {
  const createGitLab = factories?.createGitLab ?? createGitLabClient;
  const createJira = factories?.createJira ?? createJiraClient;

  return async function plugin(bb: BbPluginApi) {
    const settings = bb.settings.define({
      gitlabApiUrl: { type: "string", label: "GitLab API URL", default: "https://gl-1.2pp.dev/api/v4" },
      gitlabToken: { type: "string", label: "GitLab token", secret: true },
      gitopsProject: {
        type: "string",
        label: "GitOps project",
        default: "india-2.0/infrastructure/devops/kubernetes-india-2-dev",
      },
      jiraBaseUrl: { type: "string", label: "Jira base URL", default: "https://jira.2pp.dev" },
      jiraToken: { type: "string", label: "Jira token", secret: true },
      jiraApiVersion: { type: "string", label: "Jira API version", default: "2" },
      jiraKeyPattern: { type: "string", label: "Jira key pattern", default: "(?:IND|IND2)-\\d+" },
      periodDays: { type: "number", label: "History period (days)", default: 90 },
    });

    const db = bb.storage.database();
    migrate(db);
    const store = createStore(db);

    const hostClient = bb.hosts.experimental_client({ contract: hostContract });

    async function activeHostIds(): Promise<Set<string>> {
      const list = await bb.sdk.hosts.list();
      return new Set(
        list
          .filter((h) => h.lifecycle.phase === "active")
          .map((h) => h.id),
      );
    }

    const storedHost = await bb.storage.kv.get<string>(HOST_KEY);
    let selectedHost = typeof storedHost === "string" ? storedHost : "";
    // Если сохранённая машина уже недоступна (удалена/приостановлена), не
    // оставляем плагин навсегда сломанным — возвращаемся на сервер.
    if (selectedHost !== "" && !(await activeHostIds()).has(selectedHost)) {
      selectedHost = "";
    }

    async function currentSettings(): Promise<Settings> {
      // settings.get() — load-safe; в handlers читаем заново для свежести.
      return (await settings.get()) as unknown as Settings;
    }

    async function buildClients() {
      const s = await currentSettings();
      const fetchImpl =
        selectedHost === ""
          ? undefined
          : makeRemoteFetch(hostClient, selectedHost, HOST_CALL_TIMEOUT_MS);
      const gitlab = createGitLab({
        apiUrl: s.gitlabApiUrl,
        token: s.gitlabToken ?? "",
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
      const jira = createJira({
        baseUrl: s.jiraBaseUrl,
        token: s.jiraToken ?? "",
        apiVersion: s.jiraApiVersion,
        ...(fetchImpl ? { fetch: fetchImpl } : {}),
      });
      return { gitlab, jira, keyPattern: new RegExp(s.jiraKeyPattern, "g"), periodDays: s.periodDays };
    }

    async function refresh(section?: string) {
      const { gitlab, jira, keyPattern, periodDays } = await buildClients();
      const s = await currentSettings();

      const discovered = await discoverServices(gitlab, s.gitopsProject);
      store.upsertServices(
        discovered.map<StoredService>((d) => ({
          key: d.key,
          section: d.section,
          name: d.name,
          imageTags: d.imageTags,
          sourceRepo: null,
        })),
      );

      const services = store.listServices().filter((svc) => !section || svc.section === section);
      for (const svc of services) {
        if (!svc.sourceRepo) continue;
        bb.realtime.publish("progress", { serviceKey: svc.key, stage: "sync" });
        try {
          await syncService(gitlab, jira, store, {
            service: svc,
            sourceRepo: svc.sourceRepo,
            periodDays,
            keyPattern,
          });
        } catch (err) {
          bb.log.error(`sync failed for ${svc.key}: ${(err as Error).message}`);
        }
        bb.realtime.publish("progress", { serviceKey: svc.key, stage: "done" });
      }

      // Переобогащаем задачи с пустым заголовком (ранее битые getIssue).
      for (const svc of services) {
        if (!svc.sourceRepo) continue;
        try {
          await enrichMissingTitles(jira, store, svc.key);
        } catch (err) {
          bb.log.error(`enrich failed for ${svc.key}: ${(err as Error).message}`);
        }
      }

      await bb.storage.kv.set(LAST_SYNC_KEY, new Date().toISOString());
      return { ok: true };
    }

    bb.rpc.register(rpcContract, {
      async refresh({ section }) {
        return refresh(section);
      },
      async list({ section, since }) {
        const s = await currentSettings();
        const browse = s.jiraBaseUrl.replace(/\/+$/, "");
        const services = store.listServices().filter((svc) => !section || svc.section === section);
        const bySection = new Map<string, typeof services>();
        for (const svc of services) {
          const arr = bySection.get(svc.section) ?? [];
          arr.push(svc);
          bySection.set(svc.section, arr);
        }
        return {
          sections: [...bySection.entries()].map(([sec, svcs]) => ({
            section: sec,
            services: svcs.map((svc) => ({
              ...svc,
              tasks: store.listTasks(svc.key, since).map((t) => ({
                serviceKey: t.serviceKey,
                jiraKey: t.jiraKey,
                title: t.title,
                status: t.status,
                link: `${browse}/browse/${t.jiraKey}`,
                createdAt: t.createdAt,
                updatedAt: t.updatedAt,
                commitSha: t.commitSha,
                mrIid: t.mrIid,
                deployedAt: t.deployedAt,
              })),
            })),
          })),
          lastSyncAt: (await bb.storage.kv.get<string>(LAST_SYNC_KEY)) ?? null,
        };
      },
      listServices() {
        return { services: store.listServices() };
      },
      setMapping({ serviceKey, sourceRepo }) {
        store.setMapping(serviceKey, sourceRepo);
        return { ok: true };
      },
      clearMapping({ serviceKey }) {
        store.clearMapping(serviceKey);
        return { ok: true };
      },
      async searchRepos({ query }) {
        const { gitlab } = await buildClients();
        const projects = await gitlab.searchProjects(query, { perPage: 20 });
        return { projects };
      },
      async hosts() {
        const list = await bb.sdk.hosts.list();
        return {
          hosts: list
            .filter((h) => h.lifecycle.phase === "active")
            .map((h) => ({ id: h.id, name: h.name, connected: h.status === "connected" })),
          hostId: selectedHost,
        };
      },
      async setHost({ hostId }) {
        if (hostId !== "" && !(await activeHostIds()).has(hostId)) {
          throw new Error(`машина ${hostId} недоступна`);
        }
        selectedHost = hostId;
        await bb.storage.kv.set(HOST_KEY, hostId);
        return { hostId };
      },
    });

    bb.log.info("bb-plugin-gitlab loaded");
  };
}

export default createPlugin();