import { describe, expect, test } from "vitest";
import { decomposeTag, parseImages } from "./images";

describe("parseImages", () => {
  test("читает теги из Helm-шаблонов реестра и значений с YAML-якорем", () => {
    const yaml = [
      'image: "{{ .Values.infrastructure.registry.urls.externalServices }}/docgenerator.india:6d144de4" # hotfix',
      "image: &salesforceImage {{- .Values.registry -}}/salesforce-crm-adapter:4.7.0",
      "image: *salesforceImage",
    ].join("\n");

    expect(parseImages(yaml)).toMatchObject([
      { registry: "{{ .Values.infrastructure.registry.urls.externalServices }}", repository: "docgenerator.india", tag: "6d144de4" },
      { registry: "{{- .Values.registry -}}", repository: "salesforce-crm-adapter", tag: "4.7.0" },
    ]);
  });

  test("извлекает единственный образ", () => {
    const t = `apps:\n  docgenerator:\n    containers:\n      main:\n        image: external-services-docker.nexus.2pp.dev/docgenerator.india:687b98c9\n`;
    expect(parseImages(t)).toEqual([
      {
        registry: "external-services-docker.nexus.2pp.dev",
        repository: "docgenerator.india",
        tag: "687b98c9",
        full: "external-services-docker.nexus.2pp.dev/docgenerator.india:687b98c9",
      },
    ]);
  });

  test("собирает множественные containers", () => {
    const t = `apps:\n  s:\n    containers:\n      a:\n        image: r/x:a435839d\n      b:\n        image: r/y:a435839d\n`;
    expect(parseImages(t).map((i) => i.full)).toEqual(["r/x:a435839d", "r/y:a435839d"]);
  });

  test("игнорирует строки без image и пустые тэги", () => {
    const t = `apps:\n  s:\n    replicas: 1\n    containers:\n      main:\n        image: "r/name" \n`;
    expect(parseImages(t)).toEqual([
      { registry: "r", repository: "name", tag: "", full: "r/name" },
    ]);
  });
});

describe("decomposeTag", () => {
  test("различает sha/semver/latest", () => {
    expect(decomposeTag("687b98c9")).toBe("sha");
    expect(decomposeTag("ca59d985e08cd2d4ab32f819b433406e656d1376")).toBe("sha");
    expect(decomposeTag("4.6.2")).toBe("semver");
    expect(decomposeTag("v0.0.1-beta9")).toBe("semver");
    expect(decomposeTag("latest")).toBe("latest");
    expect(decomposeTag("ind-latest")).toBe("latest");
  });
});
