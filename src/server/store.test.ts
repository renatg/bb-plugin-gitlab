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
  test("upsertServices + listServices round-trip (imageTags массив)", () => {
    const store = createStore(db);
    const svc: StoredService = {
      key: "external-services/services/docgenerator",
      section: "external-services",
      name: "docgenerator",
      imageTags: ["687b98c9"],
      sourceRepo: null,
    };
    store.upsertServices([svc]);
    expect(store.listServices()).toEqual([svc]);
  });

  test("setMapping/clearMapping обновляют sourceRepo", () => {
    const store = createStore(db);
    store.upsertServices([
      { key: "k1", section: "s", name: "n", imageTags: [], sourceRepo: null },
    ]);
    store.setMapping("k1", "india-2.0/ext/n");
    expect(store.listServices()[0].sourceRepo).toBe("india-2.0/ext/n");
    store.clearMapping("k1");
    expect(store.listServices()[0].sourceRepo).toBeNull();
  });
});

describe("published_tasks", () => {
  const task = (over: Partial<PublishedTask>): PublishedTask => ({
    serviceKey: "k1",
    jiraKey: "IND2-1",
    title: "t",
    status: "Done",
    link: "https://jira/browse/IND2-1",
    commitSha: "abc",
    mrIid: null,
    deployedAt: "2026-01-15T00:00:00Z",
    ...over,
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
});

describe("sync_cursor", () => {
  test("getSyncCursor/setSyncCursor round-trip", () => {
    const store = createStore(db);
    expect(store.getSyncCursor("k1")).toBeNull();
    store.setSyncCursor("k1", { commitSha: "abc", syncedAt: "2026-01-01T00:00:00Z" });
    expect(store.getSyncCursor("k1")).toEqual({ commitSha: "abc", syncedAt: "2026-01-01T00:00:00Z" });
  });
});