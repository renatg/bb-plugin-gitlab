import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createGitLabClient, type GitLabClient } from "./src/server/gitlab";
import { cacheJiraLookups, createJiraClient, type JiraClient } from "./src/server/jira";
import { hostContract } from "./src/server/hostContract";
import { createJiraKeyPattern, DEFAULT_JIRA_KEY_PATTERN } from "./src/server/keys";
import { makeRemoteFetch } from "./src/server/remoteFetch";
import { rpcContract } from "./src/server/rpcContract";
import { discoverServices, enrichIncompleteTasks, readGitOpsService, syncService, type SyncOpts } from "./src/server/sync";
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
      jiraKeyPattern: { type: "string", label: "Jira key pattern", default: DEFAULT_JIRA_KEY_PATTERN },
      periodDays: { type: "number", label: "History period (days)", default: 90 },
    });

    const db = bb.storage.database();
    migrate(db);
    const store = createStore(db);

    // Keep an in-flight sync from writing tasks after a repository change.
    let pendingMutation = Promise.resolve<unknown>(undefined);
    function mutate<T>(action: () => T | Promise<T>): Promise<T> {
      const result = pendingMutation.then(action);
      pendingMutation = result.catch(() => {});
      return result;
    }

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
      return { gitlab, jira, settings: s };
    }

    async function refresh({ section, serviceKey }: { section?: string; serviceKey?: string }) {
      const { gitlab, jira: jiraClient, settings: s } = await buildClients();
      const jira = cacheJiraLookups(jiraClient);
      const keyPattern = createJiraKeyPattern(s.jiraKeyPattern);

      let services: StoredService[];
      let gitOpsHistory: SyncOpts["gitOpsHistory"];
      if (serviceKey !== undefined) {
        const service = store.listServices().find(
          (svc) => svc.key === serviceKey && (!section || svc.section === section),
        );
        if (!service) throw new Error(`Сервис ${serviceKey} не найден.`);
        const path = `${service.key}/values.yaml.gotmpl`;
        if (service.sourceRepo) {
          const [latest] = await gitlab.listCommits(s.gitopsProject, { path, firstParent: true, perPage: 1 });
          if (!latest) throw new Error(`В GitOps не найдена история деплоев для ${service.name}.`);
          gitOpsHistory = { project: s.gitopsProject, path, tip: latest, latestOnly: true };
        }
        const discovered = await readGitOpsService(gitlab, s.gitopsProject, path, gitOpsHistory?.tip.id);
        const updated = { ...service, imageTags: discovered.imageTags };
        store.upsertService(updated);
        services = [updated];
      } else {
        const discovered = await discoverServices(gitlab, s.gitopsProject);
        store.reconcileServices(discovered.map((service) => ({ ...service, sourceRepo: null })));
        services = store.listServices().filter((svc) => !section || svc.section === section);
      }

      const failures: string[] = [];
      function recordFailure(serviceKey: string, operation: string, err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        failures.push(`${serviceKey}: ${message}`);
        bb.log.error(`${operation} failed for ${serviceKey}: ${message}`);
      }

      for (const svc of services) {
        if (!svc.sourceRepo) {
          store.setServiceRefreshedAt(svc.key, new Date().toISOString());
          continue;
        }
        const failuresBeforeService = failures.length;
        bb.realtime.publish("progress", { serviceKey: svc.key, stage: "sync" });
        try {
          let service = svc;
          let history = gitOpsHistory;
          if (serviceKey === undefined) {
            const path = `${svc.key}/values.yaml.gotmpl`;
            const [tip] = await gitlab.listCommits(s.gitopsProject, { path, firstParent: true, perPage: 1 });
            if (tip) {
              const { imageTags } = await readGitOpsService(gitlab, s.gitopsProject, path, tip.id);
              service = { ...svc, imageTags };
              store.upsertService(service);
              history = { project: s.gitopsProject, path, tip, latestOnly: false };
            }
          }
          await syncService(gitlab, jira, store, {
            service,
            sourceRepo: svc.sourceRepo,
            periodDays: s.periodDays,
            keyPattern,
            gitOpsHistory: history,
          });
        } catch (err) {
          recordFailure(svc.key, "sync", err);
        }
        try {
          if (!gitOpsHistory) await enrichIncompleteTasks(jira, store, svc.key);
        } catch (err) {
          recordFailure(svc.key, "enrich", err);
        }
        if (failures.length === failuresBeforeService) {
          store.setServiceRefreshedAt(svc.key, new Date().toISOString());
        }
        bb.realtime.publish("progress", { serviceKey: svc.key, stage: "done" });
      }

      if (failures.length > 0) {
        throw new Error(`Не удалось обновить сервисы: ${failures.join("; ")}`);
      }

      if (serviceKey === undefined) {
        await bb.storage.kv.set(LAST_SYNC_KEY, new Date().toISOString());
      }
      return { ok: true };
    }

    bb.rpc.register(rpcContract, {
      async refresh(scope) {
        return mutate(() => refresh(scope));
      },
      async clearTasks({ serviceKey }) {
        await mutate(() => store.clearTasks(serviceKey));
        return { ok: true };
      },
      async list({ section, since }) {
        const s = await currentSettings();
        const browse = s.jiraBaseUrl.replace(/\/+$/, "");
        const services = store.listServicesWithRefreshTime().filter((svc) => !section || svc.section === section);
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
              tasks: store.listTaskDeployments(svc.key, since).map((t) => ({
                serviceKey: t.serviceKey,
                jiraKey: t.jiraKey,
                title: t.title,
                status: t.status,
                link: `${browse}/browse/${t.jiraKey}`,
                createdAt: t.createdAt,
                updatedAt: t.updatedAt,
                commitSha: t.commitSha,
                mrIid: t.mrIid,
                deployedAt: t.deployment?.deployedAt ?? t.deployedAt,
                ...(t.deployment && { deployment: t.deployment }),
              })),
            })),
          })),
          lastSyncAt: (await bb.storage.kv.get<string>(LAST_SYNC_KEY)) ?? null,
        };
      },
      listServices() {
        return { services: store.listServices() };
      },
      async setMapping({ serviceKey, sourceRepo }) {
        await mutate(() => store.setMapping(serviceKey, sourceRepo));
        return { ok: true };
      },
      async clearMapping({ serviceKey }) {
        await mutate(() => store.clearMapping(serviceKey));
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
