import type { GitLabClient } from "./gitlab";
import { parseImages, decomposeTag } from "./images";
import type { JiraClient } from "./jira";
import { extractJiraKeys } from "./keys";
import type { Store } from "./store";
import type { Commit, PublishedTask, StoredService } from "./types";

export interface DiscoveredService {
  section: string;
  key: string;
  name: string;
  imageTags: string[];
}

const SECTIONS = ["external-services", "dedicated-services"] as const;

/** Каталог сервиса деплой-проекта, где section — первый сегмент пути ключа. */
function serviceKeyOf(valuesPath: string): { section: string; key: string; name: string } {
  // valuesPath = "external-services/services/docgenerator/values.yaml.gotmpl"
  const parts = valuesPath.split("/");
  const section = parts[0];
  const dir = parts.slice(0, -1).join("/");
  return { section, key: dir, name: parts[parts.length - 2] };
}

export async function discoverServices(
  gitlab: GitLabClient,
  gitopsProject: string,
): Promise<DiscoveredService[]> {
  const tree = await gitlab.getRepositoryTree(gitopsProject, { recursive: true, perPage: 100 });
  const valuesPaths = tree
    .filter((e) => e.type === "blob" && e.path.endsWith("/values.yaml.gotmpl"))
    .map((e) => e.path)
    .filter((p) => SECTIONS.some((s) => p.startsWith(`${s}/services/`)));

  const out: DiscoveredService[] = [];
  for (const path of valuesPaths) {
    const { section, key, name } = serviceKeyOf(path);
    const raw = await gitlab.getRawFile(gitopsProject, path);
    const imageTags = parseImages(raw).map((i) => i.tag);
    out.push({ section, key, name, imageTags });
  }
  return out;
}

export type ResolvedCommit =
  | { kind: "sha" | "semver"; sha: string }
  | { kind: "latest" | "unknown" }
  | null;

export async function resolveDeployedCommit(
  gitlab: GitLabClient,
  sourceRepo: string,
  tag: string,
): Promise<ResolvedCommit> {
  const kind = decomposeTag(tag);
  if (kind === "sha") {
    try {
      const commit = await gitlab.getCommit(sourceRepo, tag);
      return { kind: "sha", sha: commit.id };
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 404) return null;
      throw err;
    }
  }
  if (kind === "latest") return { kind: "latest" };
  if (kind === "semver") {
    try {
      const t = await gitlab.getTag(sourceRepo, tag);
      return { kind: "semver", sha: t.commit.id };
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 404) return null;
      throw err;
    }
  }
  return { kind: "unknown" };
}

export interface CollectedTask {
  jiraKey: string;
  commitSha: string;
  mrIid: number | null;
  deployedAt: string;
}

export async function collectTasksFromCommits(
  gitlab: GitLabClient,
  sourceRepo: string,
  commits: Commit[],
  keyPattern: RegExp,
): Promise<CollectedTask[]> {
  const out: CollectedTask[] = [];
  for (const c of commits) {
    const texts: string[] = [c.message];
    let mrs: { iid: number; title: string; description: string | null }[] = [];
    if (c.parent_ids.length > 1) {
      mrs = await gitlab.getMergeRequestsForCommit(sourceRepo, c.id);
      for (const mr of mrs) {
        texts.push(mr.title, mr.description ?? "");
      }
    }

    const seen = new Set<string>();
    for (const key of extractJiraKeys(texts.join("\n"), keyPattern)) {
      if (seen.has(key)) continue;
      seen.add(key);
      // mrIid — первый MR-контекст, где этот ключ встретился; иначе null.
      const mrIid = mrs.length > 0 ? mrs[0].iid : null;
      out.push({ jiraKey: key, commitSha: c.id, mrIid, deployedAt: c.created_at });
    }
  }
  return out;
}

export interface SyncOpts {
  service: StoredService;
  sourceRepo: string;
  periodDays: number;
  keyPattern: RegExp;
  now?: Date;
}

export async function syncService(
  gitlab: GitLabClient,
  jira: JiraClient,
  store: Store,
  opts: SyncOpts,
): Promise<{ added: number }> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - opts.periodDays * 24 * 60 * 60 * 1000);

  // 1. Резолвим задеплоенный коммит по первому resolveable-тэгу.
  let resolved: { kind: string; sha: string } | null = null;
  for (const tag of opts.service.imageTags) {
    const r = await resolveDeployedCommit(gitlab, opts.sourceRepo, tag);
    if (r && r.kind === "sha") resolved = { kind: "sha", sha: r.sha };
    else if (r && r.kind === "semver") resolved = { kind: "semver", sha: r.sha };
    if (resolved) break;
  }
  if (!resolved) return { added: 0 };

  const cursor = store.getSyncCursor(opts.service.key);

  // 2. Страничный обход коммитов default-ветки от задеплоенного commit.
  const commits: Commit[] = [];
  let page = 1;
  // Если курсор есть и он == задеплоенному коммиту, ничего не делаем.
  if (cursor && cursor.commitSha === resolved.sha) return { added: 0 };

  while (true) {
    const batch = await gitlab.listCommits(opts.sourceRepo, {
      refName: resolved.sha,
      since: since.toISOString(),
      perPage: 100,
      page,
    });
    if (batch.length === 0) break;
    commits.push(...batch);
    if (batch.length < 100) break;
    page += 1;
  }

  // 3. Останавливаемся на курсоре (инкремент): коммиты новее курсора уже обработаны.
  const until: Commit[] = [];
  for (const c of commits) {
    if (cursor && c.id === cursor.commitSha) break;
    until.push(c);
  }

  const collected = await collectTasksFromCommits(gitlab, opts.sourceRepo, until, opts.keyPattern);

  // 4. Обогащаем из Jira и пишем в store.
  const tasks: PublishedTask[] = [];
  for (const col of collected) {
    const issue = await jira.getIssue(col.jiraKey);
    tasks.push({
      serviceKey: opts.service.key,
      jiraKey: col.jiraKey,
      title: issue?.summary ?? "",
      status: issue?.status ?? "",
      createdAt: issue?.createdAt ?? "",
      updatedAt: issue?.updatedAt ?? "",
      commitSha: col.commitSha,
      mrIid: col.mrIid,
      deployedAt: col.deployedAt,
    });
  }
  store.upsertTasks(tasks);
  store.setSyncCursor(opts.service.key, {
    commitSha: resolved.sha,
    syncedAt: now.toISOString(),
  });

  return { added: tasks.length };
}

/**
 * Дополняет строки из старой схемы и повторяет запросы для ранее недоступных задач.
 */
export async function enrichIncompleteTasks(
  jira: JiraClient,
  store: Store,
  serviceKey: string,
): Promise<{ enriched: number }> {
  const missing = store.listTasks(serviceKey).filter((t) => !t.title || !t.createdAt || !t.updatedAt);
  let enriched = 0;
  for (const t of missing) {
    const issue = await jira.getIssue(t.jiraKey);
    if (!issue) continue;
    store.upsertTasks([
      {
        ...t,
        title: issue.summary || t.title,
        status: issue.status || t.status,
        createdAt: issue.createdAt || t.createdAt,
        updatedAt: issue.updatedAt || t.updatedAt,
      },
    ]);
    enriched += 1;
  }
  return { enriched };
}
