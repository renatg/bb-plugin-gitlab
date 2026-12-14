import { describe, expect, test } from "vitest";
import { extractJiraKeys } from "./keys";

const DEFAULT = /(?:IND|IND2)-\d+/g;

describe("extractJiraKeys", () => {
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