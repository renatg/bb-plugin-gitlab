import type Database from "better-sqlite3";
import type { Deployment, PublishedTask, StoredService, SyncCursor } from "./types";

export function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS services (
      key TEXT PRIMARY KEY,
      section TEXT NOT NULL,
      name TEXT NOT NULL,
      image_tags TEXT NOT NULL,
      source_repo TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      last_refreshed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS published_tasks (
      service_key TEXT NOT NULL,
      jira_key TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      mr_iid INTEGER,
      deployed_at TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT '',
      link TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (service_key, jira_key, commit_sha)
    );
    CREATE INDEX IF NOT EXISTS idx_published_tasks_service
      ON published_tasks (service_key, deployed_at);
    CREATE TABLE IF NOT EXISTS deployment_tasks (
      service_key TEXT NOT NULL,
      jira_key TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      gitops_ref TEXT NOT NULL,
      image_tag TEXT NOT NULL,
      deployed_at TEXT NOT NULL,
      PRIMARY KEY (service_key, jira_key, commit_sha, gitops_ref)
    );
    CREATE TABLE IF NOT EXISTS sync_cursor (
      service_key TEXT PRIMARY KEY,
      commit_sha TEXT NOT NULL,
      synced_at TEXT NOT NULL,
      scan_version INTEGER NOT NULL DEFAULT 0,
      gitops_ref TEXT
    );
  `);

  // Append-only миграция для существующих БД (таблица уже без новых колонок).
  if (!hasColumn(db, "published_tasks", "created_at")) {
    db.exec(`ALTER TABLE published_tasks ADD COLUMN created_at TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasColumn(db, "published_tasks", "updated_at")) {
    db.exec(`ALTER TABLE published_tasks ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasColumn(db, "services", "active")) {
    db.exec(`ALTER TABLE services ADD COLUMN active INTEGER NOT NULL DEFAULT 1`);
  }
  if (!hasColumn(db, "services", "last_refreshed_at")) {
    db.exec(`ALTER TABLE services ADD COLUMN last_refreshed_at TEXT`);
  }
  if (!hasColumn(db, "sync_cursor", "scan_version")) {
    db.exec(`ALTER TABLE sync_cursor ADD COLUMN scan_version INTEGER NOT NULL DEFAULT 0`);
  }
  if (!hasColumn(db, "sync_cursor", "gitops_ref")) {
    db.exec(`ALTER TABLE sync_cursor ADD COLUMN gitops_ref TEXT`);
  }
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

export interface Store {
  reconcileServices(services: StoredService[]): void;
  upsertService(service: StoredService): void;
  listServices(): StoredService[];
  listServicesWithRefreshTime(): (StoredService & { lastRefreshedAt: string | null })[];
  setServiceRefreshedAt(serviceKey: string, lastRefreshedAt: string): void;
  setMapping(serviceKey: string, sourceRepo: string): void;
  clearMapping(serviceKey: string): void;
  upsertTasks(tasks: PublishedTask[]): void;
  listTasks(serviceKey: string, since?: string): PublishedTask[];
  upsertDeploymentTasks(deployment: Deployment, tasks: PublishedTask[]): void;
  listTaskDeployments(serviceKey: string, since?: string): (PublishedTask & { deployment?: Deployment })[];
  clearTasks(serviceKey: string): void;
  getSyncCursor(serviceKey: string): SyncCursor | null;
  setSyncCursor(serviceKey: string, cursor: SyncCursor): void;
}

interface ServiceRow {
  key: string;
  section: string;
  name: string;
  image_tags: string;
  source_repo: string | null;
  last_refreshed_at: string | null;
}

interface TaskRow {
  service_key: string;
  jira_key: string;
  commit_sha: string;
  mr_iid: number | null;
  deployed_at: string;
  title: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export function createStore(db: Database.Database): Store {
  const upsertServiceStmt = db.prepare(`
    INSERT INTO services (key, section, name, image_tags, active)
    VALUES (@key, @section, @name, @image_tags, 1)
    ON CONFLICT(key) DO UPDATE SET
      section = excluded.section,
      name = excluded.name,
      image_tags = excluded.image_tags,
      active = 1
  `);
  const deactivateServicesStmt = db.prepare(`UPDATE services SET active = 0 WHERE active = 1`);

  const listServicesStmt = db.prepare(
    `SELECT key, section, name, image_tags, source_repo, last_refreshed_at
     FROM services WHERE active = 1 ORDER BY section, name`,
  );
  const setLastRefreshedStmt = db.prepare(`UPDATE services SET last_refreshed_at = ? WHERE key = ?`);

  const setMappingStmt = db.prepare(
    `UPDATE services SET source_repo = @source_repo WHERE key = @key AND source_repo IS NOT @source_repo`,
  );
  const deleteTasksStmt = db.prepare(`DELETE FROM published_tasks WHERE service_key = ?`);
  const deleteDeploymentsStmt = db.prepare(`DELETE FROM deployment_tasks WHERE service_key = ?`);
  const deleteCursorStmt = db.prepare(`DELETE FROM sync_cursor WHERE service_key = ?`);
  function deleteServiceHistory(serviceKey: string) {
    deleteTasksStmt.run(serviceKey);
    deleteDeploymentsStmt.run(serviceKey);
    deleteCursorStmt.run(serviceKey);
  }
  const clearTasks = db.transaction(deleteServiceHistory);
  const changeMapping = db.transaction((serviceKey: string, sourceRepo: string | null) => {
    const result = setMappingStmt.run({ key: serviceKey, source_repo: sourceRepo });
    if (result.changes > 0) deleteServiceHistory(serviceKey);
  });

  const upsertTaskStmt = db.prepare(`
    INSERT INTO published_tasks
      (service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at)
    VALUES
      (@serviceKey, @jiraKey, @commitSha, @mrIid, @deployedAt, @title, @status, @createdAt, @updatedAt)
    ON CONFLICT(service_key, jira_key, commit_sha) DO UPDATE SET
      mr_iid = excluded.mr_iid,
      title = COALESCE(NULLIF(excluded.title, ''), published_tasks.title),
      status = COALESCE(NULLIF(excluded.status, ''), published_tasks.status),
      created_at = COALESCE(NULLIF(excluded.created_at, ''), published_tasks.created_at),
      updated_at = COALESCE(NULLIF(excluded.updated_at, ''), published_tasks.updated_at)
  `);

  const selectTasks = `SELECT service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at
                       FROM published_tasks WHERE service_key = ?`;
  const taskOrder = "ORDER BY deployed_at DESC, jira_key";
  const listTasksStmt = db.prepare(`${selectTasks} ${taskOrder}`);
  const listTasksSinceStmt = db.prepare(`${selectTasks} AND deployed_at >= ? ${taskOrder}`);
  const listTaskDeploymentsStmt = db.prepare(`
    SELECT t.*, d.gitops_ref, d.image_tag, d.deployed_at AS deployment_date
    FROM published_tasks t
    LEFT JOIN deployment_tasks d USING (service_key, jira_key, commit_sha)
    WHERE t.service_key = ? AND COALESCE(d.deployed_at, t.deployed_at) >= ?
    ORDER BY d.gitops_ref IS NULL, julianday(COALESCE(d.deployed_at, t.deployed_at)) DESC, d.gitops_ref, t.jira_key
  `);
  const upsertDeploymentTaskStmt = db.prepare(`
    INSERT INTO deployment_tasks (service_key, jira_key, commit_sha, gitops_ref, image_tag, deployed_at)
    VALUES (@serviceKey, @jiraKey, @commitSha, @id, @imageTag, @deployedAt)
    ON CONFLICT(service_key, jira_key, commit_sha, gitops_ref) DO UPDATE SET
      image_tag = excluded.image_tag,
      deployed_at = excluded.deployed_at
  `);

  const getCursorStmt = db.prepare(
    `SELECT commit_sha, synced_at, scan_version, gitops_ref FROM sync_cursor WHERE service_key = ?`,
  );
  const setCursorStmt = db.prepare(`
    INSERT INTO sync_cursor (service_key, commit_sha, synced_at, scan_version, gitops_ref)
    VALUES (@serviceKey, @commitSha, @syncedAt, @scanVersion, @gitOpsRef)
    ON CONFLICT(service_key) DO UPDATE SET
      commit_sha = excluded.commit_sha,
      synced_at = excluded.synced_at,
      scan_version = excluded.scan_version,
      gitops_ref = excluded.gitops_ref
  `);

  const toService = (row: ServiceRow): StoredService => ({
    key: row.key,
    section: row.section,
    name: row.name,
    imageTags: JSON.parse(row.image_tags),
    sourceRepo: row.source_repo,
  });

  const toTask = (row: TaskRow): PublishedTask => ({
    serviceKey: row.service_key,
    jiraKey: row.jira_key,
    commitSha: row.commit_sha,
    mrIid: row.mr_iid,
    deployedAt: row.deployed_at,
    title: row.title,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  function upsertService(service: StoredService) {
    upsertServiceStmt.run({
      key: service.key,
      section: service.section,
      name: service.name,
      image_tags: JSON.stringify(service.imageTags),
    });
  }

  const upsertTasks = db.transaction((tasks: PublishedTask[]) => {
    for (const task of tasks) upsertTaskStmt.run(task);
  });

  const upsertDeploymentTasks = db.transaction((deployment: Deployment, tasks: PublishedTask[]) => {
    for (const task of tasks) {
      upsertTaskStmt.run(task);
      upsertDeploymentTaskStmt.run({
        serviceKey: task.serviceKey, jiraKey: task.jiraKey, commitSha: task.commitSha, ...deployment,
      });
    }
  });

  return {
    reconcileServices(services) {
      const tx = db.transaction((items: StoredService[]) => {
        deactivateServicesStmt.run();
        for (const service of items) upsertService(service);
      });
      tx(services);
    },

    upsertService,

    listServices() {
      return (listServicesStmt.all() as ServiceRow[]).map(toService);
    },

    listServicesWithRefreshTime() {
      return (listServicesStmt.all() as ServiceRow[]).map((row) => ({
        ...toService(row),
        lastRefreshedAt: row.last_refreshed_at,
      }));
    },

    setServiceRefreshedAt(serviceKey, lastRefreshedAt) {
      setLastRefreshedStmt.run(lastRefreshedAt, serviceKey);
    },

    setMapping(serviceKey, sourceRepo) {
      changeMapping(serviceKey, sourceRepo);
    },

    clearMapping(serviceKey) {
      changeMapping(serviceKey, null);
    },

    upsertTasks,
    upsertDeploymentTasks,

    listTasks(serviceKey, since) {
      const rows = since ? listTasksSinceStmt.all(serviceKey, since) : listTasksStmt.all(serviceKey);
      return (rows as TaskRow[]).map(toTask);
    },
    listTaskDeployments(serviceKey, since) {
      const rows = listTaskDeploymentsStmt.all(serviceKey, since ?? "") as
        (TaskRow & { gitops_ref: string | null; image_tag: string; deployment_date: string })[];
      return rows.map((row) => ({
        ...toTask(row),
        ...(row.gitops_ref === null ? {} : {
          deployment: { id: row.gitops_ref, imageTag: row.image_tag, deployedAt: row.deployment_date },
        }),
      }));
    },

    clearTasks,

    getSyncCursor(serviceKey) {
      const row = getCursorStmt.get(serviceKey) as
        | { commit_sha: string; synced_at: string; scan_version: number; gitops_ref: string | null }
        | undefined;
      return row ? {
        commitSha: row.commit_sha,
        syncedAt: row.synced_at,
        scanVersion: row.scan_version,
        ...(row.gitops_ref === null ? {} : { gitOpsRef: row.gitops_ref }),
      } : null;
    },

    setSyncCursor(serviceKey, cursor) {
      setCursorStmt.run({
        serviceKey,
        commitSha: cursor.commitSha,
        syncedAt: cursor.syncedAt,
        scanVersion: cursor.scanVersion,
        gitOpsRef: cursor.gitOpsRef ?? null,
      });
    },
  };
}
