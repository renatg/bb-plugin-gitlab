import { GitLabHttpError, type GitLabClient } from "./gitlab";
import { parseImages, decomposeTag } from "./images";
import type { JiraClient } from "./jira";
import { extractJiraKeys } from "./keys";
import type { Store } from "./store";
import type { Commit, PublishedTask, StoredService, TaskDetails } from "./types";

export interface DiscoveredService {
  section: string;
  key: string;
  name: string;
  imageTags: string[];
}

const SECTIONS = ["external-services", "dedicated-services"] as const;
const MERGE_REQUEST_REFERENCE = /^See merge request (?:[^\s!]+)?!(\d+)[^\S\n]*$/m;
const MERGE_BRANCH_TITLE = /^Merge branch\b/i;
export const TASK_SCAN_VERSION = 4;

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
  commitTitle?: string;
  commitLink?: string;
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
    const isMerge = c.parent_ids.length > 1;
    if (isMerge || mrReference) {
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
    if (keys.size === 0 && !isMerge && !MERGE_BRANCH_TITLE.test(c.title || c.message)) {
      // The task cache key includes the commit SHA, so a blank Jira key identifies an unlinked commit.
      out.push({
        jiraKey: "",
        commitSha: c.id,
        mrIid: null,
        deployedAt: c.created_at,
        commitTitle: c.title,
        commitLink: c.web_url,
      });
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
  deployedImage?: { tag: string; sha: string } | null;
  gitOpsHistory?: GitOpsHistory & { snapshots?: AsyncIterable<GitOpsSnapshot> };
}

interface GitOpsHistory {
  project: string;
  path: string;
  tip: Commit;
  latestOnly: boolean;
}

interface GitOpsSnapshot {
  commit: Commit;
  imageTags: string[];
}

function sameImageTags(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index]);
}

export async function resolveImage(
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

async function* olderGitOpsSnapshots(
  gitlab: GitLabClient,
  history: GitOpsHistory,
): AsyncGenerator<GitOpsSnapshot, void> {
  const perPage = 50;
  for (let page = 1; ; page += 1) {
    const commits = await gitlab.listCommits(history.project, {
      refName: history.tip.id, path: history.path, firstParent: true, perPage, page,
    });
    for (const commit of commits) {
      if (commit.id === history.tip.id) continue;
      try {
        const snapshot = await readGitOpsService(gitlab, history.project, history.path, commit.id);
        yield { commit, imageTags: snapshot.imageTags };
      } catch (error) {
        if (error instanceof GitLabHttpError && error.status === 404) return;
        throw error;
      }
    }
    if (commits.length < perPage) return;
  }
}

export async function readDeploymentHistory(
  gitlab: GitLabClient,
  history: GitOpsHistory,
  imageTags: string[],
): Promise<{ deployedAt: string | null; snapshots: AsyncIterable<GitOpsSnapshot> }> {
  const older = olderGitOpsSnapshots(gitlab, history);
  if (!imageTags.some(Boolean)) return { deployedAt: null, snapshots: older };

  let deployedAt = history.tip.created_at;
  const scanned: GitOpsSnapshot[] = [];
  for (let next = await older.next(); !next.done; next = await older.next()) {
    const snapshot = next.value;
    scanned.push(snapshot);
    if (!sameImageTags(snapshot.imageTags, imageTags)) break;
    deployedAt = snapshot.commit.created_at;
  }

  async function* snapshots() {
    yield* scanned;
    yield* older;
  }
  return { deployedAt, snapshots: snapshots() };
}

async function buildTasks(gitlab: GitLabClient, jira: JiraClient, opts: SyncOpts, commits: Commit[]) {
  const collected = await collectTasksFromCommits(gitlab, opts.sourceRepo, commits, opts.keyPattern);
  const tasks: PublishedTask[] = [];
  for (const { commitTitle, ...change } of collected) {
    const issue = change.jiraKey ? await jira.getIssue(change.jiraKey) : null;
    tasks.push({
      ...change,
      serviceKey: opts.service.key,
      title: issue?.summary ?? commitTitle ?? "",
      status: issue?.status ?? "",
      createdAt: issue?.createdAt ?? "",
      updatedAt: issue?.updatedAt ?? "",
    });
  }
  return tasks;
}

async function syncDeploymentHistory(
  gitlab: GitLabClient,
  jira: JiraClient,
  store: Store,
  opts: SyncOpts,
  history: NonNullable<SyncOpts["gitOpsHistory"]>,
  now: Date,
  since: Date,
): Promise<{ added: number }> {
  const cursor = history.latestOnly ? null : store.getSyncCursor(opts.service.key);
  const previousRef = cursor?.scanVersion === TASK_SCAN_VERSION ? cursor.gitOpsRef : undefined;
  if (previousRef === history.tip.id) return { added: 0 };

  const latestImage = opts.deployedImage === undefined
    ? await resolveImage(gitlab, opts.sourceRepo, opts.service.imageTags)
    : opts.deployedImage;
  if (history.latestOnly && !latestImage) throw new Error("Не удалось определить коммит текущего деплоя.");
  let current = { commit: history.tip, image: latestImage, imageTags: opts.service.imageTags };
  let added = 0;
  let reachedBoundary = false;

  async function saveDeployment(previousSha?: string) {
    if (!current.image || previousSha === current.image.sha) return;
    const { tag, sha } = current.image;
    const ref = previousSha ? `${previousSha}..${sha}` : sha;
    const commits = await listCommitsSince(gitlab, opts.sourceRepo, ref, previousSha ? undefined : since.toISOString());
    const tasks = await buildTasks(gitlab, jira, opts, commits);
    store.upsertDeploymentTasks({ id: current.commit.id, imageTag: tag, deployedAt: current.commit.created_at }, tasks);
    added += tasks.length;
  }

  for await (const snapshot of history.snapshots ?? olderGitOpsSnapshots(gitlab, history)) {
    const sameTags = sameImageTags(snapshot.imageTags, current.imageTags);
    const previousImage = sameTags ? current.image : await resolveImage(gitlab, opts.sourceRepo, snapshot.imageTags);
    if (previousImage?.tag !== current.image?.tag) {
      if (!history.latestOnly && Date.parse(current.commit.created_at) < since.getTime()) {
        reachedBoundary = true;
        break;
      }
      if (history.latestOnly && !previousImage) {
        throw new Error("В GitOps не найден тег предыдущего деплоя для сравнения.");
      }
      if (previousImage) await saveDeployment(previousImage.sha);
      if (history.latestOnly) return { added };
    }

    if (snapshot.commit.id === previousRef ||
        (!history.latestOnly && Date.parse(snapshot.commit.created_at) < since.getTime())) {
      reachedBoundary = true;
      break;
    }
    current = { ...snapshot, image: previousImage };
  }

  if (history.latestOnly) throw new Error("В GitOps не найден тег предыдущего деплоя для сравнения.");
  if (!reachedBoundary && Date.parse(current.commit.created_at) >= since.getTime()) {
    await saveDeployment();
  }
  if (latestImage) {
    store.setSyncCursor(opts.service.key, {
      commitSha: latestImage.sha,
      syncedAt: now.toISOString(),
      scanVersion: TASK_SCAN_VERSION,
      gitOpsRef: history.tip.id,
    });
  }
  return { added };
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

export async function syncPendingTasks(
  gitlab: GitLabClient,
  jira: JiraClient,
  store: Store,
  opts: SyncOpts,
  deployedSha: string | undefined,
): Promise<void> {
  const tasks = new Map<string, TaskDetails>();
  if (deployedSha) {
    const project = await gitlab.getProject(opts.sourceRepo);
    if (project.default_branch) {
      const head = await gitlab.getCommit(opts.sourceRepo, project.default_branch);
      if (head.id !== deployedSha) {
        const commits = await listCommitsSince(gitlab, opts.sourceRepo, `${deployedSha}..${head.id}`);
        for (const { deployedAt: _committedAt, ...task } of await buildTasks(gitlab, jira, opts, commits)) {
          const key = task.jiraKey ? `jira:${task.jiraKey}` : `commit:${task.commitSha}`;
          if (!tasks.has(key)) tasks.set(key, task);
        }
      }
    }
  }
  store.replacePendingTasks(opts.service.key, [...tasks.values()]);
}

export async function syncService(
  gitlab: GitLabClient,
  jira: JiraClient,
  store: Store,
  opts: SyncOpts,
): Promise<{ added: number }> {
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - opts.periodDays * 24 * 60 * 60 * 1000);
  if (opts.gitOpsHistory) return syncDeploymentHistory(gitlab, jira, store, opts, opts.gitOpsHistory, now, since);

  const resolved = opts.deployedImage === undefined
    ? await resolveImage(gitlab, opts.sourceRepo, opts.service.imageTags)
    : opts.deployedImage;
  if (!resolved) return { added: 0 };
  const cursor = store.getSyncCursor(opts.service.key);
  // Курсоры старой версии требуют одного повторного прохода за настроенный период.
  const previousSha = cursor?.scanVersion === TASK_SCAN_VERSION ? cursor.commitSha : null;
  if (previousSha === resolved.sha) return { added: 0 };

  const ref = previousSha ? `${previousSha}..${resolved.sha}` : resolved.sha;
  let commits: Commit[];
  try {
    commits = await listCommitsSince(gitlab, opts.sourceRepo, ref, since.toISOString());
  } catch (error) {
    // Предыдущий SHA может стать недоступен после переписывания истории.
    if (!previousSha || !(error instanceof GitLabHttpError) || ![400, 404].includes(error.status)) {
      throw error;
    }
    commits = await listCommitsSince(gitlab, opts.sourceRepo, resolved.sha, since.toISOString());
  }

  const tasks = await buildTasks(gitlab, jira, opts, commits);
  store.upsertTasks(tasks);
  store.setSyncCursor(opts.service.key, {
    commitSha: resolved.sha,
    syncedAt: now.toISOString(),
    scanVersion: TASK_SCAN_VERSION,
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
  const missing = store.listTasks(serviceKey).filter((t) => t.jiraKey && (!t.title || !t.createdAt || !t.updatedAt));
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
