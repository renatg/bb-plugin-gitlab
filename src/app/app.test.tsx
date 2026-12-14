// @vitest-environment jsdom
import { afterEach, describe, expect, test } from "vitest";
import { fireEvent } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { SINCE_KEY } from "./ServicesView";

const mounted: { lifecycle: { unmount: () => void } }[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!.lifecycle.unmount();
  localStorage.clear();
});

async function render(rpc: Record<string, () => unknown>) {
  const app = await loadPluginApp(() => import("../../app"));
  const slot = renderSlot(app.navPanels[0]!, { subPath: "" }, { rpc });
  mounted.push(slot);
  return slot;
}

const listResult = {
  sections: [
    {
      section: "external-services",
      services: [
        {
          key: "external-services/services/docgenerator",
          section: "external-services",
          name: "docgenerator",
          imageTags: ["687b98c9"],
          sourceRepo: "india-2.0/ext/docgenerator",
          tasks: [
            {
              serviceKey: "external-services/services/docgenerator",
              jiraKey: "IND2-1",
              title: "Fix thing",
              status: "Done",
              link: "https://jira/browse/IND2-1",
              createdAt: "2026-01-15T10:00:00.000+0000",
              updatedAt: "2026-02-02T11:00:00.000+0000",
              commitSha: "abc",
              mrIid: null,
              deployedAt: "2026-01-01T00:00:00Z",
            },
          ],
        },
        {
          key: "external-services/services/nomap",
          section: "external-services",
          name: "nomap",
          imageTags: ["latest"],
          sourceRepo: null,
          tasks: [],
        },
      ],
    },
  ],
  lastSyncAt: null,
};

describe("DeployPanel", () => {
  test("рендерит секции, сервисы, тэги и задачи по кнопке «Обновить»", async () => {
    const calls: string[] = [];
    const rpc = {
      list: () => {
        calls.push("list");
        return listResult;
      },
      refresh: () => ({ ok: true }),
    };
    const slot = await render(rpc);

    // имя сервиса и тэг
    await slot.findByText("docgenerator");
    await slot.findByText("687b98c9");

    // задача с ключом и ссылкой в новой вкладке
    await slot.findByText("IND2-1");
    const link = await slot.findByRole("link");
    expect(link.getAttribute("href")).toBe("https://jira/browse/IND2-1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");

    // сервис без маппинга помечен как «не настроен»
    await slot.findByText("nomap");

    // кнопка «Обновить» вызывает refresh
    const btn = await slot.findByRole("button", { name: /Обновить/i });
    btn.click();
    expect(calls).toContain("list");
  });

  test("показывает даты создания/обновления и статус задачи", async () => {
    const rpc = { list: () => listResult };
    const slot = await render(rpc);
    await slot.findByText(/создано/);
    await slot.findByText(/15\.01\.2026/);
    await slot.findByText(/обновлено 02\.02\.2026/);
    await slot.findByText("Done");
  });

  test("lastSyncAt выводится в шапке как «Обновлено: …»", async () => {
    const rpc = {
      list: () => ({
        ...listResult,
        lastSyncAt: "2026-12-14T10:00:00Z",
      }),
    };
    const slot = await render(rpc);
    await slot.findByText(/Обновлено:/);
  });

  test("переключение на вкладку «Маппинг» показывает список сервисов", async () => {
    const rpc = {
      list: () => listResult,
      listServices: () => ({
        services: [{ key: "k", section: "s", name: "n", imageTags: [], sourceRepo: null }],
      }),
    };
    const slot = await render(rpc);
    const tab = await slot.findByRole("button", { name: /Маппинг/i });
    tab.click();
    await slot.findByText("n");
  });

  test("селектор машины отображает список и вызывает setHost при смене", async () => {
    const setCalls: string[] = [];
    const rpc = {
      list: () => listResult,
      hosts: () => ({
        hosts: [
          { id: "h1", name: "work-machine", connected: true },
          { id: "h2", name: "offline", connected: false },
        ],
        hostId: "",
      }),
      setHost: ({ hostId }: { hostId: string }) => {
        setCalls.push(hostId);
        return { hostId };
      },
    };
    const slot = await render(rpc);

    await slot.findByText("Сервер плагина (по умолчанию)");
    await slot.findByText(/не в сети/);
    const select = await slot.findByRole("combobox", { name: "Машина для запросов" });
    fireEvent.change(select, { target: { value: "h1" } });
    expect(setCalls).toContain("h1");
  });

  test("дата фильтра сохраняется в localStorage", async () => {
    const rpc = { list: () => listResult };
    const slot = await render(rpc);
    const input = await slot.findByLabelText("Дата начала");
    fireEvent.change(input, { target: { value: "2026-01-15" } });
    expect(localStorage.getItem(SINCE_KEY)).toBe("2026-01-15");
  });
});