import Database from "better-sqlite3";
import { beforeEach, describe, expect, test } from "vitest";
import { createStore, migrate } from "./store";
import type { PublishedTask, StoredService } from "./types";

let db: Database.Database;

beforeEach(() => {
  db = new Database(":memory:");
  migrate(db);
});

describe("migrate", () => {
  test("идемпотентна — повторный вызов не падает", () => {
    expect(() => migrate(db)).not.toThrow();
  });
});

describe("services", () => {
  test("переиспользует сохранённый путь Salesforce после смены имени каталога", () => {
    const oldKey = "external-services/services/salesforce-adapter";
    const newKey = "external-services/services/salesforce-crm-adapter";
    const dev = createStore(db);
    const hotfix = createStore(db, "hotfix");
    const service = { section: "external-services", name: "salesforce", imageTags: [], sourceRepo: null };
    dev.upsertService({ ...service, key: oldKey });
    hotfix.upsertService({ ...service, key: newKey });
    db.prepare("INSERT INTO service_mappings (service_key, source_repo) VALUES (?, ?)").run(oldKey, "group/salesforce");

    migrate(db);
    expect(dev.listServices()).toMatchObject([{ key: oldKey, sourceRepo: "group/salesforce" }]);
    expect(hotfix.listServices()).toMatchObject([{ key: newKey, sourceRepo: "group/salesforce" }]);

    dev.setMapping(oldKey, "group/new-salesforce");
    expect(hotfix.listServices()).toMatchObject([{ key: newKey, sourceRepo: "group/new-salesforce" }]);
    hotfix.clearMapping(newKey);
    expect(dev.listServices()).toMatchObject([{ key: oldKey, sourceRepo: null }]);
  });

  test("reconcileServices + listServices round-trip (imageTags массив)", () => {
    const store = createStore(db);
    const svc: StoredService = {
      key: "external-services/services/docgenerator",
      section: "external-services",
      name: "docgenerator",
      imageTags: ["687b98c9"],
      sourceRepo: null,
    };
    store.reconcileServices([svc]);
    expect(store.listServices()).toEqual([svc]);
  });

  test("маппинг применяется к окружениям, обнаруженным и до, и после сохранения", () => {
    const dev = createStore(db);
    const stage = createStore(db, "stage");
    const prod = createStore(db, "prod");
    const service = { key: "k1", section: "s", name: "n", imageTags: [], sourceRepo: null };
    dev.reconcileServices([service]);
    stage.reconcileServices([service]);

    stage.setMapping("k1", "india-2.0/ext/n");
    prod.reconcileServices([service]);
    for (const store of [dev, stage, prod]) {
      expect(store.listServices()[0].sourceRepo).toBe("india-2.0/ext/n");
    }

    prod.clearMapping("k1");
    migrate(db);
    for (const store of [dev, stage, prod]) {
      expect(store.listServices()[0].sourceRepo).toBeNull();
    }
  });
});

describe("published_tasks", () => {
  const task = (over: Partial<PublishedTask>): PublishedTask => ({
    serviceKey: "k1",
    jiraKey: "IND2-1",
    title: "t",
    status: "Done",
    createdAt: "2026-01-15T00:00:00Z",
    updatedAt: "2026-01-16T00:00:00Z",
    commitSha: "abc",
    mrIid: null,
    deployedAt: "2026-01-15T00:00:00Z",
    ...over,
  });

  test("заменяет коммит распознанными задачами во всех его деплоях", () => {
    const store = createStore(db);
    const first = { id: "first", imageTag: "abc", deployedAt: "2026-01-16T00:00:00Z" };
    const second = { id: "second", imageTag: "def", deployedAt: "2026-01-17T00:00:00Z" };
    store.upsertDeploymentTasks(first, [task({ jiraKey: "" })]);
    store.upsertDeploymentTasks(second, [task({ jiraKey: "IND2-1" }), task({ jiraKey: "IND2-2" })]);

    expect(store.listTasks("k1").map(({ jiraKey }) => jiraKey)).toEqual(["IND2-1", "IND2-2"]);
    expect(store.listTaskDeployments("k1")).toMatchObject([
      { jiraKey: "IND2-1", deployment: second },
      { jiraKey: "IND2-2", deployment: second },
      { jiraKey: "IND2-1", deployment: first },
      { jiraKey: "IND2-2", deployment: first },
    ]);
  });

  test("смена общего пути сбрасывает историю только этого сервиса во всех окружениях", () => {
    const dev = createStore(db);
    const stage = createStore(db, "stage");
    const service = { key: "k1", section: "s", name: "n", imageTags: [], sourceRepo: null };
    const deployment = { id: "gitops-1", imageTag: "abc", deployedAt: "2026-01-16T00:00:00Z" };
    const cursor = { commitSha: "abc", syncedAt: deployment.deployedAt, scanVersion: 1 };
    dev.upsertService(service);
    stage.upsertService(service);
    dev.setMapping("k1", "group/first");
    for (const store of [dev, stage]) {
      store.upsertDeploymentTasks(deployment, [task({}), task({ serviceKey: "k2" })]);
      store.setSyncCursor("k1", cursor);
    }

    stage.setMapping("k1", "group/first");
    expect(dev.getSyncCursor("k1")).toEqual(cursor);
    expect(stage.listTaskDeployments("k1")).toHaveLength(1);

    stage.setMapping("k1", "group/second");
    for (const store of [dev, stage]) {
      expect(store.listServices()[0].sourceRepo).toBe("group/second");
      expect(store.listTaskDeployments("k1")).toEqual([]);
      expect(store.getSyncCursor("k1")).toBeNull();
      expect(store.listTaskDeployments("k2")).toHaveLength(1);
    }
  });

  test("переносит сохранённые пути и отдаёт приоритет dev при расхождении", () => {
    db.exec(`
      ALTER TABLE services ADD COLUMN source_repo TEXT;
      INSERT INTO services (environment, key, section, name, image_tags, source_repo) VALUES
        ('stage', 'k1', 's', 'n', '[]', 'group/other'),
        ('dev', 'k1', 's', 'n', '[]', 'group/main'),
        ('prod', 'k1', 's', 'n', '[]', NULL),
        ('stage', 'k2', 's', 'other', '[]', 'group/stage-only'),
        ('dev', 'k2', 's', 'other', '[]', NULL);
    `);
    const cursor = { commitSha: "abc", syncedAt: "2026-01-16T00:00:00Z", scanVersion: 1 };
    for (const environment of ["dev", "stage"] as const) {
      const store = createStore(db, environment);
      store.upsertTasks([task({})]);
      store.setSyncCursor("k1", cursor);
    }
    migrate(db);

    const dev = createStore(db);
    const stage = createStore(db, "stage");
    expect(dev.listServices()).toMatchObject([
      { key: "k1", sourceRepo: "group/main" },
      { key: "k2", sourceRepo: "group/stage-only" },
    ]);
    expect(createStore(db, "prod").listServices()).toMatchObject([{ key: "k1", sourceRepo: "group/main" }]);
    expect(dev.listTasks("k1")).toHaveLength(1);
    expect(dev.getSyncCursor("k1")).toEqual(cursor);
    expect(stage.listTasks("k1")).toEqual([]);
    expect(stage.getSyncCursor("k1")).toBeNull();
  });

  test("хранит задачи, деплои и курсоры одинакового сервиса по окружениям", () => {
    const dev = createStore(db);
    const stage = createStore(db, "stage");
    const deployment = { id: "gitops-1", imageTag: "dev-latest", deployedAt: "2026-01-16T00:00:00Z" };
    const cursor = { commitSha: "abc", syncedAt: deployment.deployedAt, scanVersion: 1 };
    dev.upsertDeploymentTasks(deployment, [task({ title: "Задача dev" })]);
    stage.upsertDeploymentTasks({ ...deployment, imageTag: "stage-latest" }, [task({ title: "Задача stage" })]);
    dev.setSyncCursor("k1", cursor);
    stage.setSyncCursor("k1", { ...cursor, commitSha: "def" });

    expect(dev.listTaskDeployments("k1")).toMatchObject([{ title: "Задача dev", deployment }]);
    expect(stage.listTaskDeployments("k1")).toMatchObject([
      { title: "Задача stage", deployment: { imageTag: "stage-latest" } },
    ]);
    stage.clearTasks("k1");
    expect(stage.listTaskDeployments("k1")).toEqual([]);
    expect(stage.getSyncCursor("k1")).toBeNull();
    expect(dev.listTaskDeployments("k1")).toHaveLength(1);
    expect(dev.getSyncCursor("k1")).toEqual(cursor);
  });

  test("upsertTasks дедуплицирует по (serviceKey, jiraKey, commitSha)", () => {
    const store = createStore(db);
    store.upsertTasks([task({}), task({})]);
    expect(store.listTasks("k1")).toHaveLength(1);
  });

  test("listTasks(since) фильтрует по deployedAt", () => {
    const store = createStore(db);
    store.upsertTasks([
      task({ deployedAt: "2026-01-01T00:00:00Z", jiraKey: "IND2-1", commitSha: "a" }),
      task({ deployedAt: "2026-02-01T00:00:00Z", jiraKey: "IND2-2", commitSha: "b" }),
    ]);
    expect(store.listTasks("k1", "2026-01-15T00:00:00Z").map((t) => t.jiraKey)).toEqual([
      "IND2-2",
    ]);
  });

  test("upsertTasks переобогащает существующую задачу (title/status/даты)", () => {
    const store = createStore(db);
    store.upsertTasks([task({ title: "", status: "" })]);
    store.upsertTasks([
      task({ title: "Fixed", status: "Done", updatedAt: "2026-02-02T00:00:00Z" }),
    ]);
    const [t] = store.listTasks("k1");
    expect(t.title).toBe("Fixed");
    expect(t.status).toBe("Done");
    expect(t.updatedAt).toBe("2026-02-02T00:00:00Z");
  });

  test("повторный обход уточняет MR и сохраняет метаданные недоступной задачи", () => {
    const store = createStore(db);
    store.upsertTasks([task({ mrIid: 10 })]);
    store.upsertTasks([task({ mrIid: 12, title: "", status: "", createdAt: "", updatedAt: "" })]);
    expect(store.listTasks("k1")).toEqual([task({ mrIid: 12 })]);
  });

  test("хранит повторные деплои одной версии по отдельности и удаляет их при очистке", () => {
    const store = createStore(db);
    const first = { id: "gitops-1", imageTag: "7f78d02d", deployedAt: "2026-01-16T00:00:00Z" };
    const redeploy = { ...first, id: "gitops-2", deployedAt: "2026-01-20T00:00:00Z" };
    store.upsertDeploymentTasks(first, [task({})]);
    store.upsertDeploymentTasks(redeploy, [task({})]);
    store.upsertDeploymentTasks(redeploy, [task({})]);

    expect(store.listTaskDeployments("k1").map(({ deployment }) => deployment)).toEqual([redeploy, first]);
    expect(store.listTasks("k1")).toHaveLength(1);
    expect(store.listTaskDeployments("k1", "2026-01-18")).toMatchObject([{ deployment: redeploy }]);

    store.clearTasks("k1");
    store.upsertTasks([task({})]);
    expect(store.listTaskDeployments("k1")).toEqual([task({})]);
  });
});

describe("migrate добавление колонок", () => {
  test("существующая таблица published_tasks без created_at/updated_at дополняется", () => {
    const raw = new Database(":memory:");
    raw.exec(`
      CREATE TABLE services (
        key TEXT PRIMARY KEY,
        section TEXT NOT NULL,
        name TEXT NOT NULL,
        image_tags TEXT NOT NULL,
        source_repo TEXT
      );
      INSERT INTO services VALUES ('k1', 's', 'n', '[]', 'group/repo');
      CREATE TABLE sync_cursor (
        service_key TEXT PRIMARY KEY,
        commit_sha TEXT NOT NULL,
        synced_at TEXT NOT NULL
      );
      INSERT INTO sync_cursor VALUES ('k1', 'abc', '2026-01-01T00:00:00Z');
      CREATE TABLE published_tasks (
        service_key TEXT NOT NULL,
        jira_key TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        mr_iid INTEGER,
        deployed_at TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '',
        link TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (service_key, jira_key, commit_sha)
      );
      INSERT INTO published_tasks
        (service_key, jira_key, commit_sha, deployed_at)
        VALUES ('k1', 'IND2-1', 'abc', '2026-01-15T00:00:00Z');
      CREATE TABLE deployment_tasks (
        service_key TEXT NOT NULL,
        jira_key TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        gitops_ref TEXT NOT NULL,
        image_tag TEXT NOT NULL,
        deployed_at TEXT NOT NULL,
        PRIMARY KEY (service_key, jira_key, commit_sha, gitops_ref)
      );
      INSERT INTO deployment_tasks VALUES ('k1', 'IND2-1', 'abc', 'gitops-1', 'abc', '2026-01-15T00:00:00Z');
    `);
    migrate(raw);

    const cols = (raw.prepare(`PRAGMA table_info(published_tasks)`).all() as { name: string }[])
      .map((c) => c.name);
    expect(cols).toContain("created_at");
    expect(cols).toContain("updated_at");

    const row = raw
      .prepare(`SELECT title, status, created_at, updated_at FROM published_tasks`)
      .get() as { title: string; status: string; created_at: string; updated_at: string };
    expect(row.created_at).toBe("");
    expect(row.updated_at).toBe("");
    expect(createStore(raw).listServices()).toMatchObject([{ key: "k1", sourceRepo: "group/repo" }]);
    expect(createStore(raw).listServicesWithRefreshTime()).toMatchObject([{ key: "k1", lastRefreshedAt: null }]);
    expect(createStore(raw).getSyncCursor("k1")).toMatchObject({ commitSha: "abc", scanVersion: 0 });
    expect(createStore(raw).listTaskDeployments("k1")).toMatchObject([{ deployment: { id: "gitops-1" } }]);
    expect(createStore(raw, "stage").listServices()).toEqual([]);
    expect(createStore(raw, "stage").listTaskDeployments("k1")).toEqual([]);
  });
});

describe("sync_cursor", () => {
  test("getSyncCursor/setSyncCursor round-trip", () => {
    const store = createStore(db);
    expect(store.getSyncCursor("k1")).toBeNull();
    const cursor = { commitSha: "abc", syncedAt: "2026-01-01T00:00:00Z", scanVersion: 1 };
    store.setSyncCursor("k1", cursor);
    expect(store.getSyncCursor("k1")).toEqual(cursor);
  });
});
