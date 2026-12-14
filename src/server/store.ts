import type Database from "better-sqlite3";
import type { PublishedTask, StoredService, SyncCursor } from "./types";

export function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS services (
      key TEXT PRIMARY KEY,
      section TEXT NOT NULL,
      name TEXT NOT NULL,
      image_tags TEXT NOT NULL,
      source_repo TEXT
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
    CREATE TABLE IF NOT EXISTS sync_cursor (
      service_key TEXT PRIMARY KEY,
      commit_sha TEXT NOT NULL,
      synced_at TEXT NOT NULL
    );
  `);

  // Append-only миграция для существующих БД (таблица уже без новых колонок).
  if (!hasColumn(db, "published_tasks", "created_at")) {
    db.exec(`ALTER TABLE published_tasks ADD COLUMN created_at TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasColumn(db, "published_tasks", "updated_at")) {
    db.exec(`ALTER TABLE published_tasks ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`);
  }
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

export interface Store {
  upsertServices(services: StoredService[]): void;
  listServices(): StoredService[];
  setMapping(serviceKey: string, sourceRepo: string): void;
  clearMapping(serviceKey: string): void;
  upsertTasks(tasks: PublishedTask[]): void;
  listTasks(serviceKey: string, since?: string): PublishedTask[];
  getSyncCursor(serviceKey: string): SyncCursor | null;
  setSyncCursor(serviceKey: string, cursor: SyncCursor): void;
}

interface ServiceRow {
  key: string;
  section: string;
  name: string;
  image_tags: string;
  source_repo: string | null;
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
    INSERT INTO services (key, section, name, image_tags, source_repo)
    VALUES (@key, @section, @name, @image_tags, NULL)
    ON CONFLICT(key) DO UPDATE SET
      section = excluded.section,
      name = excluded.name,
      image_tags = excluded.image_tags
  `);

  const listServicesStmt = db.prepare(
    `SELECT key, section, name, image_tags, source_repo FROM services ORDER BY section, name`,
  );

  const setMappingStmt = db.prepare(
    `UPDATE services SET source_repo = @source_repo WHERE key = @key`,
  );
  const clearMappingStmt = db.prepare(
    `UPDATE services SET source_repo = NULL WHERE key = @key`,
  );

  const upsertTaskStmt = db.prepare(`
    INSERT INTO published_tasks
      (service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at)
    VALUES
      (@serviceKey, @jiraKey, @commitSha, @mrIid, @deployedAt, @title, @status, @createdAt, @updatedAt)
    ON CONFLICT(service_key, jira_key, commit_sha) DO UPDATE SET
      title = excluded.title,
      status = excluded.status,
      created_at = excluded.created_at,
      updated_at = excluded.updated_at
  `);

  const listTasksStmt = sinceQuery =>
    db.prepare(
      sinceQuery
        ? `SELECT service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at
           FROM published_tasks WHERE service_key = ? AND deployed_at >= ? ORDER BY deployed_at DESC, jira_key`
        : `SELECT service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at
           FROM published_tasks WHERE service_key = ? ORDER BY deployed_at DESC, jira_key`,
    );

  const getCursorStmt = db.prepare(
    `SELECT commit_sha, synced_at FROM sync_cursor WHERE service_key = ?`,
  );
  const setCursorStmt = db.prepare(`
    INSERT INTO sync_cursor (service_key, commit_sha, synced_at)
    VALUES (@serviceKey, @commitSha, @syncedAt)
    ON CONFLICT(service_key) DO UPDATE SET
      commit_sha = excluded.commit_sha,
      synced_at = excluded.synced_at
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

  return {
    upsertServices(services) {
      const tx = db.transaction((items: StoredService[]) => {
        for (const s of items) {
          upsertServiceStmt.run({
            key: s.key,
            section: s.section,
            name: s.name,
            image_tags: JSON.stringify(s.imageTags),
          });
        }
      });
      tx(services);
    },

    listServices() {
      return (listServicesStmt.all() as ServiceRow[]).map(toService);
    },

    setMapping(serviceKey, sourceRepo) {
      setMappingStmt.run({ key: serviceKey, source_repo: sourceRepo });
    },

    clearMapping(serviceKey) {
      clearMappingStmt.run({ key: serviceKey });
    },

    upsertTasks(tasks) {
      const tx = db.transaction((items: PublishedTask[]) => {
        for (const t of items) {
          upsertTaskStmt.run({
            serviceKey: t.serviceKey,
            jiraKey: t.jiraKey,
            commitSha: t.commitSha,
            mrIid: t.mrIid,
            deployedAt: t.deployedAt,
            title: t.title,
            status: t.status,
            createdAt: t.createdAt,
            updatedAt: t.updatedAt,
          });
        }
      });
      tx(tasks);
    },

    listTasks(serviceKey, since) {
      const stmt = listTasksStmt(!!since);
      const params = since ? [serviceKey, since] : [serviceKey];
      return (stmt.all(...params) as TaskRow[]).map(toTask);
    },

    getSyncCursor(serviceKey) {
      const row = getCursorStmt.get(serviceKey) as
        | { commit_sha: string; synced_at: string }
        | undefined;
      return row ? { commitSha: row.commit_sha, syncedAt: row.synced_at } : null;
    },

    setSyncCursor(serviceKey, cursor) {
      setCursorStmt.run({
        serviceKey,
        commitSha: cursor.commitSha,
        syncedAt: cursor.syncedAt,
      });
    },
  };
}