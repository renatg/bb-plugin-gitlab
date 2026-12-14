import { describe, expect, test } from "vitest";
import { createJiraKeyPattern, DEFAULT_JIRA_KEY_PATTERN, extractJiraKeys } from "./keys";

const DEFAULT = /(?:IND|IND2)-\d+/g;

describe("extractJiraKeys", () => {
  test.each([DEFAULT_JIRA_KEY_PATTERN, "(?:IND|IND2)-\\d+"])(
    "находит EXS-1489 с текущей и сохранённой старой настройкой (%s)",
    (configured) => {
      expect(extractJiraKeys(
        "EXS-1489 Add AGENTS.md and CHANGELOG.md, related IND2-2 and TEAM_1-3",
        createJiraKeyPattern(configured),
      )).toEqual(["EXS-1489", "IND2-2", "TEAM_1-3"]);
    },
  );

  test("сохраняет явно заданный фильтр проектов", () => {
    expect(extractJiraKeys("EXS-1489 and OPS-17", createJiraKeyPattern("OPS-\\d+"))).toEqual(["OPS-17"]);
  });

  test("распознаёт ключ в названии ветки и сохраняет фильтр проектов", () => {
    const text = "Feat/ind2 7965, feature/ops-17, IND2-7965, версия build 123";
    expect(extractJiraKeys(text, createJiraKeyPattern(DEFAULT_JIRA_KEY_PATTERN))).toEqual(["IND2-7965", "OPS-17"]);
    expect(extractJiraKeys(text, createJiraKeyPattern("OPS-\\d+"))).toEqual(["OPS-17"]);
  });

  test("находит ключи в тексте", () => {
    expect(extractJiraKeys("fix IND2-1234 and IND-99", DEFAULT)).toEqual([
      "IND2-1234",
      "IND-99",
    ]);
  });

  test("убирает дубли и сохраняет порядок", () => {
    expect(extractJiraKeys("IND2-1, IND2-1, IND-2, IND2-1", DEFAULT)).toEqual([
      "IND2-1",
      "IND-2",
    ]);
  });

  test("не цепляет подстроки без дефиса", () => {
    expect(extractJiraKeys("call 123-456 here", DEFAULT)).toEqual([]);
  });

  test("вернёт пустой массив на пустую строку", () => {
    expect(extractJiraKeys("", DEFAULT)).toEqual([]);
    expect(extractJiraKeys((null as unknown) as string, DEFAULT)).toEqual([]);
  });
});
