import { GitLabHttpError, type GitLabClient } from "./gitlab";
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
const MERGE_REQUEST_REFERENCE = /^See merge request (?:[^\s!]+)?!(\d+)[^\S\n]*$/m;
const TASK_SCAN_VERSION = 2;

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
    out.push(await readGitOpsService(gitlab, gitopsProject, path));
  }
  return out;
}

export async function readGitOpsService(
  gitlab: GitLabClient,
  gitopsProject: string,
  valuesPath: string,
  ref?: string,
): Promise<DiscoveredService> {
  const raw = await gitlab.getRawFile(gitopsProject, valuesPath, ref);
  return { ...serviceKeyOf(valuesPath), imageTags: parseImages(raw).map((image) => image.tag) };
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
    const keys = new Map<string, number | null>(
      extractJiraKeys(`${c.message}\n${c.title}`, keyPattern).map((key) => [key, null]),
    );
    const mrReference = MERGE_REQUEST_REFERENCE.exec(c.message);
    if (c.parent_ids.length > 1 || mrReference) {
      const mrs = await gitlab.getMergeRequestsForCommit(sourceRepo, c.id);
      const referencedIid = mrReference ? Number(mrReference[1]) : null;
      for (const mr of mrs) {
        if (referencedIid !== null && mr.iid !== referencedIid) continue;
        for (const key of extractJiraKeys(`${mr.title}\n${mr.description ?? ""}`, keyPattern)) {
          if (keys.get(key) == null) keys.set(key, mr.iid);
        }
      }
    }

    for (const [jiraKey, mrIid] of keys) {
      out.push({ jiraKey, commitSha: c.id, mrIid, deployedAt: c.created_at });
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
  gitOpsHistory?: { project: string; path: string; ref: string };
}

async function resolveImage(
  gitlab: GitLabClient,
  sourceRepo: string,
  imageTags: string[],
): Promise<{ tag: string; sha: string } | null> {
  for (const tag of imageTags) {
    const resolved = await resolveDeployedCommit(gitlab, sourceRepo, tag);
    if (resolved && (resolved.kind === "sha" || resolved.kind === "semver")) {
      return { tag, sha: resolved.sha };
    }
  }
  return null;
}

async function previousDeploySha(
  gitlab: GitLabClient,
  history: NonNullable<SyncOpts["gitOpsHistory"]>,
  sourceRepo: string,
  currentTag: string,
  currentTags: string[],
): Promise<string | null> {
  const perPage = 50;
  for (let page = 1; ; page += 1) {
    const commits = await gitlab.listCommits(history.project, {
      refName: history.ref, path: history.path, firstParent: true, perPage, page,
    });
    for (const commit of commits) {
      if (commit.id === history.ref) continue;
      let snapshot: DiscoveredService;
      try {
        snapshot = await readGitOpsService(gitlab, history.project, history.path, commit.id);
      } catch (error) {
        if (error instanceof GitLabHttpError && error.status === 404) return null;
        throw error;
      }
      if (snapshot.imageTags.length === currentTags.length &&
          snapshot.imageTags.every((tag, index) => tag === currentTags[index])) continue;

      const previous = await resolveImage(gitlab, sourceRepo, snapshot.imageTags);
      if (!previous) return null;
      if (previous.tag !== currentTag) return previous.sha;
    }
    if (commits.length < perPage) return null;
  }
}

async function listCommitsSince(
  gitlab: GitLabClient,
  sourceRepo: string,
  refName: string,
  since?: string,
): Promise<Commit[]> {
  const perPage = 100;
  const commits: Commit[] = [];
  for (let page = 1; ; page += 1) {
    const batch = await gitlab.listCommits(sourceRepo, { refName, since, perPage, page });
    commits.push(...batch);
    if (batch.length < perPage) return commits;
  }
}

export async function syncService(
  gitlab: GitLabClient,
  jira: JiraClient,
  store: Store,
  opts: SyncOpts,
): Promise<{ added: number }> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - opts.periodDays * 24 * 60 * 60 * 1000);

  const resolved = await resolveImage(gitlab, opts.sourceRepo, opts.service.imageTags);
  if (!resolved) {
    if (opts.gitOpsHistory) throw new Error("Не удалось определить коммит текущего деплоя.");
    return { added: 0 };
  }

  let previousSha: string | null;
  if (opts.gitOpsHistory) {
    previousSha = await previousDeploySha(
      gitlab, opts.gitOpsHistory, opts.sourceRepo, resolved.tag, opts.service.imageTags,
    );
    if (!previousSha) throw new Error("В GitOps не найден тег предыдущего деплоя для сравнения.");
  } else {
    const cursor = store.getSyncCursor(opts.service.key);
    // Курсоры старой версии требуют одного повторного прохода за настроенный период.
    previousSha = cursor?.scanVersion === TASK_SCAN_VERSION ? cursor.commitSha : null;
  }
  if (previousSha === resolved.sha) return { added: 0 };

  const ref = previousSha ? `${previousSha}..${resolved.sha}` : resolved.sha;
  let commits: Commit[];
  try {
    commits = await listCommitsSince(gitlab, opts.sourceRepo, ref, opts.gitOpsHistory ? undefined : since.toISOString());
  } catch (error) {
    // Предыдущий SHA может стать недоступен после переписывания истории.
    if (opts.gitOpsHistory || !previousSha || !(error instanceof GitLabHttpError) || ![400, 404].includes(error.status)) {
      throw error;
    }
    commits = await listCommitsSince(gitlab, opts.sourceRepo, resolved.sha, since.toISOString());
  }

  const collected = await collectTasksFromCommits(gitlab, opts.sourceRepo, commits, opts.keyPattern);

  // Обогащаем из Jira и пишем в store.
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
  if (!opts.gitOpsHistory) {
    store.setSyncCursor(opts.service.key, {
      commitSha: resolved.sha,
      syncedAt: now.toISOString(),
      scanVersion: TASK_SCAN_VERSION,
    });
  }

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
