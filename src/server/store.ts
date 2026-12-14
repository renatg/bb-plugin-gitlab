import type Database from "better-sqlite3";
import { DEFAULT_ENVIRONMENT, ENVIRONMENTS, type Environment } from "../environments";
import type { Deployment, PublishedTask, StoredService, SyncCursor, TaskDetails } from "./types";

const HISTORY_TABLES = ["published_tasks", "deployment_tasks", "sync_cursor"] as const;
// GitOps keeps the original Salesforce directory name in dev.
const SALESFORCE_MAPPING_KEYS = {
  oldKey: "external-services/services/salesforce-adapter",
  newKey: "external-services/services/salesforce-crm-adapter",
};

export function migrate(db: Database.Database): void {
  db.transaction(() => {
    const legacy = hasColumn(db, "services", "key") && !hasColumn(db, "services", "environment");
    if (legacy) {
      db.exec(`
        ALTER TABLE services RENAME TO legacy_services;
        ALTER TABLE published_tasks RENAME TO legacy_published_tasks;
        ALTER TABLE sync_cursor RENAME TO legacy_sync_cursor;
        DROP INDEX IF EXISTS idx_published_tasks_service;
      `);
      if (hasColumn(db, "deployment_tasks", "service_key")) {
        db.exec("ALTER TABLE deployment_tasks RENAME TO legacy_deployment_tasks");
      }
    }

    db.exec(`
      CREATE TABLE IF NOT EXISTS services (
        environment TEXT NOT NULL DEFAULT 'dev',
        key TEXT NOT NULL,
        section TEXT NOT NULL,
        name TEXT NOT NULL,
        image_tags TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        last_refreshed_at TEXT,
        last_deployed_at TEXT,
        pending_tasks TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (environment, key)
      );
      CREATE TABLE IF NOT EXISTS service_mappings (
        service_key TEXT PRIMARY KEY NOT NULL,
        source_repo TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS published_tasks (
        environment TEXT NOT NULL DEFAULT 'dev',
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
        PRIMARY KEY (environment, service_key, jira_key, commit_sha)
      );
      CREATE INDEX IF NOT EXISTS idx_published_tasks_service
        ON published_tasks (environment, service_key, deployed_at);
      CREATE TABLE IF NOT EXISTS deployment_tasks (
        environment TEXT NOT NULL DEFAULT 'dev',
        service_key TEXT NOT NULL,
        jira_key TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        gitops_ref TEXT NOT NULL,
        image_tag TEXT NOT NULL,
        deployed_at TEXT NOT NULL,
        PRIMARY KEY (environment, service_key, jira_key, commit_sha, gitops_ref)
      );
      CREATE TABLE IF NOT EXISTS sync_cursor (
        environment TEXT NOT NULL DEFAULT 'dev',
        service_key TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        synced_at TEXT NOT NULL,
        scan_version INTEGER NOT NULL DEFAULT 0,
        gitops_ref TEXT,
        PRIMARY KEY (environment, service_key)
      );
    `);

    if (!hasColumn(db, "services", "last_deployed_at")) {
      db.exec("ALTER TABLE services ADD COLUMN last_deployed_at TEXT");
    }
    if (!hasColumn(db, "services", "pending_tasks")) {
      db.exec("ALTER TABLE services ADD COLUMN pending_tasks TEXT NOT NULL DEFAULT '[]'");
    }

    if (!legacy) {
      migrateEnvironmentMappings(db);
      migrateSalesforceMapping(db);
      return;
    }

    const active = hasColumn(db, "legacy_services", "active") ? "active" : "1";
    const refreshed = hasColumn(db, "legacy_services", "last_refreshed_at") ? "last_refreshed_at" : "NULL";
    const created = hasColumn(db, "legacy_published_tasks", "created_at") ? "created_at" : "''";
    const updated = hasColumn(db, "legacy_published_tasks", "updated_at") ? "updated_at" : "''";
    const version = hasColumn(db, "legacy_sync_cursor", "scan_version") ? "scan_version" : "0";
    const ref = hasColumn(db, "legacy_sync_cursor", "gitops_ref") ? "gitops_ref" : "NULL";
    db.exec(`
      INSERT INTO services (key, section, name, image_tags, active, last_refreshed_at)
      SELECT key, section, name, image_tags, ${active}, ${refreshed} FROM legacy_services;
      INSERT INTO service_mappings (service_key, source_repo)
      SELECT key, source_repo FROM legacy_services WHERE source_repo IS NOT NULL;
      INSERT INTO published_tasks
        (service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at, link)
      SELECT service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, ${created}, ${updated}, link
      FROM legacy_published_tasks;
      INSERT INTO sync_cursor (service_key, commit_sha, synced_at, scan_version, gitops_ref)
      SELECT service_key, commit_sha, synced_at, ${version}, ${ref} FROM legacy_sync_cursor;
      DROP TABLE legacy_services;
      DROP TABLE legacy_published_tasks;
      DROP TABLE legacy_sync_cursor;
    `);
    if (hasColumn(db, "legacy_deployment_tasks", "service_key")) {
      db.exec(`
        INSERT INTO deployment_tasks (service_key, jira_key, commit_sha, gitops_ref, image_tag, deployed_at)
        SELECT service_key, jira_key, commit_sha, gitops_ref, image_tag, deployed_at FROM legacy_deployment_tasks;
        DROP TABLE legacy_deployment_tasks;
      `);
    }
    migrateSalesforceMapping(db);
  })();
}

function migrateEnvironmentMappings(db: Database.Database): void {
  if (!hasColumn(db, "services", "source_repo")) return;

  const priority = ENVIRONMENTS.map((environment, index) => `WHEN '${environment}' THEN ${index}`).join(" ");
  db.exec(`
    INSERT OR IGNORE INTO service_mappings (service_key, source_repo)
    SELECT key, source_repo
    FROM services
    WHERE source_repo IS NOT NULL
    ORDER BY CASE environment ${priority} END, environment;
  `);

  for (const table of HISTORY_TABLES) {
    db.exec(`
      DELETE FROM ${table}
      WHERE (environment, service_key) IN (
        SELECT s.environment, s.key
        FROM services s
        JOIN service_mappings m ON m.service_key = s.key
        WHERE s.source_repo IS NOT m.source_repo
      );
    `);
  }
  db.exec("ALTER TABLE services DROP COLUMN source_repo");
}

function migrateSalesforceMapping(db: Database.Database): void {
  const keys = SALESFORCE_MAPPING_KEYS;
  db.prepare("UPDATE OR IGNORE service_mappings SET service_key = @newKey WHERE service_key = @oldKey").run(keys);
  for (const table of HISTORY_TABLES) {
    db.prepare(`
      DELETE FROM ${table}
      WHERE service_key = @oldKey AND EXISTS (
        SELECT 1 FROM service_mappings previous
        JOIN service_mappings current ON current.service_key = @newKey
        WHERE previous.service_key = @oldKey AND previous.source_repo <> current.source_repo
      )
    `).run(keys);
  }
  db.prepare("DELETE FROM service_mappings WHERE service_key = ?").run(keys.oldKey);
}

function hasColumn(db: Database.Database, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return cols.some((c) => c.name === column);
}

export interface Store {
  reconcileServices(services: StoredService[]): void;
  upsertService(service: StoredService, lastDeployedAt?: string | null): void;
  listServices(): StoredService[];
  listServicesWithRefreshTime(): (StoredService & {
    lastDeployedAt: string | null;
    lastRefreshedAt: string | null;
    pendingTasks: TaskDetails[];
  })[];
  setServiceRefreshedAt(serviceKey: string, lastRefreshedAt: string): void;
  replacePendingTasks(serviceKey: string, tasks: TaskDetails[]): void;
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
  last_deployed_at: string | null;
  pending_tasks: string;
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
  link: string;
}

export function createStore(db: Database.Database, environment: Environment = DEFAULT_ENVIRONMENT): Store {
  const upsertServiceStmt = db.prepare(`
    INSERT INTO services (environment, key, section, name, image_tags, active, last_deployed_at)
    VALUES (@environment, @key, @section, @name, @image_tags, 1, @lastDeployedAt)
    ON CONFLICT(environment, key) DO UPDATE SET
      section = excluded.section,
      name = excluded.name,
      image_tags = excluded.image_tags,
      last_deployed_at = COALESCE(excluded.last_deployed_at,
        CASE WHEN services.image_tags = excluded.image_tags THEN services.last_deployed_at END),
      pending_tasks = CASE WHEN services.image_tags = excluded.image_tags THEN services.pending_tasks ELSE '[]' END,
      active = 1
  `);
  const deactivateServicesStmt = db.prepare(`UPDATE services SET active = 0 WHERE environment = @environment AND active = 1`);

  const listServicesStmt = db.prepare(
    `SELECT s.key, s.section, s.name, s.image_tags, m.source_repo, s.last_refreshed_at, s.last_deployed_at, s.pending_tasks
     FROM services s LEFT JOIN service_mappings m
       ON m.service_key = CASE s.key WHEN @oldKey THEN @newKey ELSE s.key END
     WHERE s.environment = @environment AND s.active = 1 ORDER BY s.section, s.name`,
  );
  const listScope = { environment, ...SALESFORCE_MAPPING_KEYS };
  const setLastRefreshedStmt = db.prepare(
    `UPDATE services SET last_refreshed_at = @lastRefreshedAt WHERE environment = @environment AND key = @serviceKey`,
  );
  const replacePendingTasksStmt = db.prepare(
    `UPDATE services SET pending_tasks = @tasks WHERE environment = @environment AND key = @serviceKey`,
  );

  const serviceExistsStmt = db.prepare("SELECT 1 FROM services WHERE environment = @environment AND key = @serviceKey");
  const setMappingStmt = db.prepare(`
    INSERT INTO service_mappings (service_key, source_repo) VALUES (@serviceKey, @sourceRepo)
    ON CONFLICT(service_key) DO UPDATE SET source_repo = excluded.source_repo
    WHERE service_mappings.source_repo IS NOT excluded.source_repo
  `);
  const clearMappingStmt = db.prepare("DELETE FROM service_mappings WHERE service_key = ?");
  const deleteHistoryStmts = HISTORY_TABLES.map((table) => db.prepare(
    `DELETE FROM ${table} WHERE environment = @environment AND service_key = @serviceKey`,
  ));
  function deleteServiceHistory(scope: { environment: Environment; serviceKey: string }) {
    for (const stmt of deleteHistoryStmts) stmt.run(scope);
    setLastRefreshedStmt.run({ ...scope, lastRefreshedAt: null });
    replacePendingTasksStmt.run({ ...scope, tasks: "[]" });
  }
  const clearTasks = db.transaction((serviceKey: string) => deleteServiceHistory({ environment, serviceKey }));
  const changeMapping = db.transaction((serviceKey: string, sourceRepo: string | null) => {
    if (!serviceExistsStmt.get({ environment, serviceKey })) return;

    const { oldKey, newKey } = SALESFORCE_MAPPING_KEYS;
    const mappingKey = serviceKey === oldKey ? newKey : serviceKey;
    const result = sourceRepo === null
      ? clearMappingStmt.run(mappingKey)
      : setMappingStmt.run({ serviceKey: mappingKey, sourceRepo });
    if (result.changes > 0) {
      for (const env of ENVIRONMENTS) {
        deleteServiceHistory({ environment: env, serviceKey: mappingKey });
        if (mappingKey === newKey) deleteServiceHistory({ environment: env, serviceKey: oldKey });
      }
    }
  });

  const upsertTaskStmt = db.prepare(`
    INSERT INTO published_tasks
      (environment, service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at, link)
    VALUES
      (@environment, @serviceKey, @jiraKey, @commitSha, @mrIid, @deployedAt, @title, @status, @createdAt, @updatedAt, @link)
    ON CONFLICT(environment, service_key, jira_key, commit_sha) DO UPDATE SET
      mr_iid = excluded.mr_iid,
      title = COALESCE(NULLIF(excluded.title, ''), published_tasks.title),
      status = COALESCE(NULLIF(excluded.status, ''), published_tasks.status),
      created_at = COALESCE(NULLIF(excluded.created_at, ''), published_tasks.created_at),
      updated_at = COALESCE(NULLIF(excluded.updated_at, ''), published_tasks.updated_at),
      link = COALESCE(NULLIF(excluded.link, ''), published_tasks.link)
  `);

  const selectTasks = `SELECT service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at, link
                       FROM published_tasks WHERE environment = @environment AND service_key = @serviceKey`;
  const taskOrder = "ORDER BY deployed_at DESC, jira_key";
  const listTasksStmt = db.prepare(`${selectTasks} ${taskOrder}`);
  const listTasksSinceStmt = db.prepare(`${selectTasks} AND deployed_at >= @since ${taskOrder}`);
  const listTaskDeploymentsStmt = db.prepare(`
    SELECT t.*, d.gitops_ref, d.image_tag, d.deployed_at AS deployment_date
    FROM published_tasks t
    LEFT JOIN deployment_tasks d USING (environment, service_key, jira_key, commit_sha)
    WHERE t.environment = @environment AND t.service_key = @serviceKey AND COALESCE(d.deployed_at, t.deployed_at) >= @since
    ORDER BY d.gitops_ref IS NULL, julianday(COALESCE(d.deployed_at, t.deployed_at)) DESC, d.gitops_ref, t.jira_key
  `);
  const upsertDeploymentTaskStmt = db.prepare(`
    INSERT INTO deployment_tasks (environment, service_key, jira_key, commit_sha, gitops_ref, image_tag, deployed_at)
    VALUES (@environment, @serviceKey, @jiraKey, @commitSha, @id, @imageTag, @deployedAt)
    ON CONFLICT(environment, service_key, jira_key, commit_sha, gitops_ref) DO UPDATE SET
      image_tag = excluded.image_tag,
      deployed_at = excluded.deployed_at
  `);
  const copyUnlinkedDeploymentsStmt = db.prepare(`
    INSERT OR IGNORE INTO deployment_tasks
      (environment, service_key, jira_key, commit_sha, gitops_ref, image_tag, deployed_at)
    SELECT environment, service_key, @jiraKey, commit_sha, gitops_ref, image_tag, deployed_at
    FROM deployment_tasks
    WHERE environment = @environment AND service_key = @serviceKey AND commit_sha = @commitSha AND jira_key = ''
  `);
  const deleteUnlinkedDeploymentsStmt = db.prepare(`
    DELETE FROM deployment_tasks
    WHERE environment = @environment AND service_key = @serviceKey AND commit_sha = @commitSha AND jira_key = ''
  `);
  const deleteUnlinkedTaskStmt = db.prepare(`
    DELETE FROM published_tasks
    WHERE environment = @environment AND service_key = @serviceKey AND commit_sha = @commitSha AND jira_key = ''
  `);

  const getCursorStmt = db.prepare(
    `SELECT commit_sha, synced_at, scan_version, gitops_ref
     FROM sync_cursor WHERE environment = @environment AND service_key = @serviceKey`,
  );
  const setCursorStmt = db.prepare(`
    INSERT INTO sync_cursor (environment, service_key, commit_sha, synced_at, scan_version, gitops_ref)
    VALUES (@environment, @serviceKey, @commitSha, @syncedAt, @scanVersion, @gitOpsRef)
    ON CONFLICT(environment, service_key) DO UPDATE SET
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
    ...(!row.jira_key && row.link ? { commitLink: row.link } : {}),
  });

  function upsertService(service: StoredService, lastDeployedAt: string | null = null) {
    upsertServiceStmt.run({
      environment,
      key: service.key,
      section: service.section,
      name: service.name,
      image_tags: JSON.stringify(service.imageTags),
      lastDeployedAt,
    });
  }

  const upsertTasks = db.transaction((tasks: PublishedTask[]) => {
    for (const task of tasks) {
      const params = { environment, ...task, link: task.commitLink ?? "" };
      upsertTaskStmt.run(params);
      if (task.jiraKey) copyUnlinkedDeploymentsStmt.run(params);
    }
    for (const task of tasks) {
      if (!task.jiraKey) continue;
      const params = { environment, serviceKey: task.serviceKey, commitSha: task.commitSha };
      deleteUnlinkedDeploymentsStmt.run(params);
      deleteUnlinkedTaskStmt.run(params);
    }
  });

  const upsertDeploymentTasks = db.transaction((deployment: Deployment, tasks: PublishedTask[]) => {
    upsertTasks(tasks);
    for (const task of tasks) {
      upsertDeploymentTaskStmt.run({
        environment, serviceKey: task.serviceKey, jiraKey: task.jiraKey, commitSha: task.commitSha, ...deployment,
      });
    }
  });

  return {
    reconcileServices(services) {
      const tx = db.transaction((items: StoredService[]) => {
        deactivateServicesStmt.run({ environment });
        for (const service of items) upsertService(service);
      });
      tx(services);
    },

    upsertService,

    listServices() {
      return (listServicesStmt.all(listScope) as ServiceRow[]).map(toService);
    },

    listServicesWithRefreshTime() {
      return (listServicesStmt.all(listScope) as ServiceRow[]).map((row) => ({
        ...toService(row),
        lastDeployedAt: row.last_deployed_at,
        lastRefreshedAt: row.source_repo === null ? null : row.last_refreshed_at,
        pendingTasks: JSON.parse(row.pending_tasks),
      }));
    },

    setServiceRefreshedAt(serviceKey, lastRefreshedAt) {
      setLastRefreshedStmt.run({ environment, lastRefreshedAt, serviceKey });
    },
    replacePendingTasks(serviceKey, tasks) {
      replacePendingTasksStmt.run({ environment, serviceKey, tasks: JSON.stringify(tasks) });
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
      const scope = { environment, serviceKey };
      const rows = since ? listTasksSinceStmt.all({ ...scope, since }) : listTasksStmt.all(scope);
      return (rows as TaskRow[]).map(toTask);
    },
    listTaskDeployments(serviceKey, since) {
      const rows = listTaskDeploymentsStmt.all({ environment, serviceKey, since: since ?? "" }) as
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
      const row = getCursorStmt.get({ environment, serviceKey }) as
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
        environment,
        serviceKey,
        commitSha: cursor.commitSha,
        syncedAt: cursor.syncedAt,
        scanVersion: cursor.scanVersion,
        gitOpsRef: cursor.gitOpsRef ?? null,
      });
    },
  };
}
