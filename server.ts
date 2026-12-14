import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { DEFAULT_ENVIRONMENT, ENVIRONMENTS, gitOpsProjectFor, type Environment } from "./src/environments";
import { createGitLabClient, type GitLabClient } from "./src/server/gitlab";
import { cacheJiraLookups, createJiraClient, type JiraClient } from "./src/server/jira";
import { hostContract } from "./src/server/hostContract";
import { createJiraKeyPattern, DEFAULT_JIRA_KEY_PATTERN } from "./src/server/keys";
import { makeRemoteFetch } from "./src/server/remoteFetch";
import { rpcContract } from "./src/server/rpcContract";
import {
  discoverServices, enrichIncompleteTasks, readDeploymentHistory, readGitOpsService, resolveImage, syncPendingTasks,
  syncService,
} from "./src/server/sync";
import { createStore, migrate } from "./src/server/store";
import type { StoredService, TaskDetails } from "./src/server/types";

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

function lastSyncKey(environment: Environment): string {
  return environment === DEFAULT_ENVIRONMENT ? LAST_SYNC_KEY : `${LAST_SYNC_KEY}:${environment}`;
}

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
        label: "GitOps project (dev)",
        default: gitOpsProjectFor(DEFAULT_ENVIRONMENT),
      },
      jiraBaseUrl: { type: "string", label: "Jira base URL", default: "https://jira.2pp.dev" },
      jiraToken: { type: "string", label: "Jira token", secret: true },
      jiraApiVersion: { type: "string", label: "Jira API version", default: "2" },
      jiraKeyPattern: { type: "string", label: "Jira key pattern", default: DEFAULT_JIRA_KEY_PATTERN },
      periodDays: { type: "number", label: "History period (days)", default: 90 },
    });

    const db = bb.storage.database();
    migrate(db);
    const stores = new Map(ENVIRONMENTS.map((environment) => [environment, createStore(db, environment)]));

    function storeFor(environment: Environment = DEFAULT_ENVIRONMENT) {
      return stores.get(environment)!;
    }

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

    async function refresh(
      { environment = DEFAULT_ENVIRONMENT, section, serviceKey }:
      { environment?: Environment; section?: string; serviceKey?: string },
    ) {
      const { gitlab, jira: jiraClient, settings: s } = await buildClients();
      const store = storeFor(environment);
      const project = environment === DEFAULT_ENVIRONMENT ? s.gitopsProject : gitOpsProjectFor(environment);
      const jira = cacheJiraLookups(jiraClient);
      const keyPattern = createJiraKeyPattern(s.jiraKeyPattern);

      let services: StoredService[];
      if (serviceKey !== undefined) {
        const service = store.listServices().find(
          (svc) => svc.key === serviceKey && (!section || svc.section === section),
        );
        if (!service) throw new Error(`Сервис ${serviceKey} не найден.`);
        services = [service];
      } else {
        const discovered = await discoverServices(gitlab, project);
        store.reconcileServices(discovered.map((service) => ({ ...service, sourceRepo: null })));
        services = store.listServices().filter((svc) => !section || svc.section === section);
      }

      const failures: string[] = [];
      function recordFailure(serviceKey: string, operation: string, err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        failures.push(`${serviceKey}: ${message}`);
        bb.log.error(`${operation} failed for ${serviceKey}: ${message}`);
      }

      const latestOnly = serviceKey !== undefined;
      for (const svc of services) {
        const failuresBeforeService = failures.length;
        bb.realtime.publish("progress", { environment, serviceKey: svc.key, stage: "sync" });
        try {
          let service = svc;
          const path = `${svc.key}/values.yaml.gotmpl`;
          const [tip] = await gitlab.listCommits(project, { path, firstParent: true, perPage: 1 });
          const history = tip ? { project, path, tip, latestOnly } : undefined;
          let deployment: Awaited<ReturnType<typeof readDeploymentHistory>> | undefined;
          if (latestOnly && svc.sourceRepo && !history) {
            throw new Error(`В GitOps не найдена история деплоев для ${svc.name}.`);
          }
          if (history || latestOnly) {
            const { imageTags } = await readGitOpsService(gitlab, project, path, history?.tip.id);
            service = { ...svc, imageTags };
            if (history) deployment = await readDeploymentHistory(gitlab, history, imageTags);
            store.upsertService(service, deployment?.deployedAt);
          }
          if (svc.sourceRepo) {
            const deployedImage = await resolveImage(gitlab, svc.sourceRepo, service.imageTags);
            const syncOptions = {
              service,
              sourceRepo: svc.sourceRepo,
              periodDays: s.periodDays,
              keyPattern,
              deployedImage,
              gitOpsHistory: history && { ...history, snapshots: deployment?.snapshots },
            };
            try {
              await syncPendingTasks(gitlab, jira, store, syncOptions, deployedImage?.sha);
            } catch (err) {
              recordFailure(svc.key, "pending tasks", err);
            }
            await syncService(gitlab, jira, store, syncOptions);
          }
        } catch (err) {
          recordFailure(svc.key, "sync", err);
        }
        try {
          if (svc.sourceRepo && !latestOnly) await enrichIncompleteTasks(jira, store, svc.key);
        } catch (err) {
          recordFailure(svc.key, "enrich", err);
        }
        if (svc.sourceRepo && failures.length === failuresBeforeService) {
          store.setServiceRefreshedAt(svc.key, new Date().toISOString());
        }
        bb.realtime.publish("progress", { environment, serviceKey: svc.key, stage: "done" });
      }

      if (failures.length > 0) {
        throw new Error(`Не удалось обновить сервисы: ${failures.join("; ")}`);
      }

      if (serviceKey === undefined) {
        await bb.storage.kv.set(lastSyncKey(environment), new Date().toISOString());
      }
      return { ok: true };
    }

    bb.rpc.register(rpcContract, {
      async refresh(scope) {
        return mutate(async () => {
          try {
            return await refresh(scope);
          } finally {
            bb.realtime.publish("progress", { environment: scope.environment ?? DEFAULT_ENVIRONMENT, stage: "complete" });
          }
        });
      },
      async clearTasks({ environment, serviceKey }) {
        await mutate(() => storeFor(environment).clearTasks(serviceKey));
        return { ok: true };
      },
      async list({ environment = DEFAULT_ENVIRONMENT, section, since }) {
        const s = await currentSettings();
        const store = storeFor(environment);
        const browse = s.jiraBaseUrl.replace(/\/+$/, "");
        function taskReference({ jiraKey, commitLink }: TaskDetails) {
          if (jiraKey) return { jiraKey, link: `${browse}/browse/${jiraKey}` };
          const link = commitLink && /^https?:\/\//i.test(commitLink) ? commitLink : "";
          return { jiraKey: null, link };
        }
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
              pendingTasks: svc.pendingTasks.map((task) => ({ ...task, ...taskReference(task) })),
              tasks: store.listTaskDeployments(svc.key, since).map((t) => ({
                serviceKey: t.serviceKey,
                ...taskReference(t),
                title: t.title,
                status: t.status,
                createdAt: t.createdAt,
                updatedAt: t.updatedAt,
                commitSha: t.commitSha,
                mrIid: t.mrIid,
                deployedAt: t.deployment?.deployedAt ?? t.deployedAt,
                ...(t.deployment && { deployment: t.deployment }),
              })),
            })),
          })),
          lastSyncAt: (await bb.storage.kv.get<string>(lastSyncKey(environment))) ?? null,
        };
      },
      listServices(scope) {
        return { services: storeFor(scope?.environment).listServices() };
      },
      async setMapping({ environment, serviceKey, sourceRepo }) {
        await mutate(() => storeFor(environment).setMapping(serviceKey, sourceRepo));
        return { ok: true };
      },
      async clearMapping({ environment, serviceKey }) {
        await mutate(() => storeFor(environment).clearMapping(serviceKey));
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
