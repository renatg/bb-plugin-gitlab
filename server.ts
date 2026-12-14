import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createGitLabClient, type GitLabClient } from "./src/server/gitlab";
import { createJiraClient, type JiraClient } from "./src/server/jira";
import { rpcContract } from "./src/server/rpcContract";
import { discoverServices, syncService } from "./src/server/sync";
import { createStore, migrate, type Store } from "./src/server/store";
import type { StoredService } from "./src/server/types";

export interface ClientFactories {
  createGitLab: (opts: { apiUrl: string; token: string }) => GitLabClient;
  createJira: (opts: { baseUrl: string; token: string }) => JiraClient;
}

interface Settings {
  gitlabApiUrl: string;
  gitlabToken?: string;
  gitopsProject: string;
  jiraBaseUrl: string;
  jiraToken?: string;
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
      jiraBaseUrl: { type: "string", label: "Jira base URL", default: "https://2pp.atlassian.net" },
      jiraToken: { type: "string", label: "Jira token", secret: true },
      jiraKeyPattern: { type: "string", label: "Jira key pattern", default: "(?:IND|IND2)-\\d+" },
      periodDays: { type: "number", label: "History period (days)", default: 90 },
    });

    const db = bb.storage.database();
    migrate(db);
    const store = createStore(db);

    async function currentSettings(): Promise<Settings> {
      // settings.get() — load-safe; в handlers читаем заново для свежести.
      return (await settings.get()) as unknown as Settings;
    }

    async function buildClients() {
      const s = await currentSettings();
      const gitlab = createGitLab({ apiUrl: s.gitlabApiUrl, token: s.gitlabToken ?? "" });
      const jira = createJira({ baseUrl: s.jiraBaseUrl, token: s.jiraToken ?? "" });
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
            jiraBaseUrl: s.jiraBaseUrl,
          });
        } catch (err) {
          bb.log.error(`sync failed for ${svc.key}: ${(err as Error).message}`);
        }
        bb.realtime.publish("progress", { serviceKey: svc.key, stage: "done" });
      }
      return { ok: true };
    }

    bb.rpc.register(rpcContract, {
      async refresh({ section }) {
        return refresh(section);
      },
      list({ section, since }) {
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
                link: t.link,
                commitSha: t.commitSha,
                mrIid: t.mrIid,
                deployedAt: t.deployedAt,
              })),
            })),
          })),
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
    });

    bb.log.info("bb-plugin-gitlab loaded");
  };
}

export default createPlugin();