// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import type { PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import { rpcContract, type RpcContract } from "../server/rpcContract";
import { SINCE_KEY } from "./ServicesView";

const mounted: { lifecycle: { unmount: () => void } }[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!.lifecycle.unmount();
  localStorage.clear();
});

async function render(rpc: Partial<PluginRpcTestHandlers<RpcContract>>) {
  const app = await loadPluginApp(() => import("../../app"));
  const slot = renderSlot<{ subPath: string }, RpcContract>(app.navPanels[0]!, { subPath: "" }, {
    experimental_rpcContract: rpcContract,
    rpc: {
      list: () => listResult,
      refresh: () => ({ ok: true }),
      clearTasks: () => ({ ok: true }),
      listServices: () => ({ services: [] }),
      setMapping: () => ({ ok: true }),
      clearMapping: () => ({ ok: true }),
      searchRepos: () => ({ projects: [] }),
      hosts: () => ({ hosts: [], hostId: "" }),
      setHost: ({ hostId }) => ({ hostId }),
      ...rpc,
    },
  });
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
          lastDeployedAt: new Date(2026, 11, 13, 9, 30).toISOString(),
          lastRefreshedAt: null,
          pendingTasks: [],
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
          lastDeployedAt: null,
          lastRefreshedAt: null,
          pendingTasks: [],
          tasks: [],
        },
      ],
    },
  ],
  lastSyncAt: null,
};

describe("DeployPanel", () => {
  test("переключает окружение в обеих вкладках и запоминает выбор", async () => {
    const list = vi.fn(({ environment }: { environment?: string }) => (
      environment === "stage" ? { ...listResult, sections: [] } : listResult
    ));
    const listServices = vi.fn(() => ({ services: [] }));
    const refresh = vi.fn(() => ({ ok: true }));
    const slot = await render({ list, listServices, refresh });
    await slot.findByText("docgenerator");

    const select = slot.getByRole("combobox", { name: "Окружение" });
    expect(within(select).getAllByRole("option").map((option) => option.textContent))
      .toEqual(["dev", "stage", "hotfix", "prod"]);
    expect(select).toHaveProperty("value", "dev");
    fireEvent.change(select, { target: { value: "stage" } });
    await slot.findByText(/Нет сервисов/);
    expect(slot.queryByText("docgenerator")).toBeNull();
    expect(list).toHaveBeenLastCalledWith({ environment: "stage" });
    fireEvent.click(slot.getByRole("button", { name: "Обновить" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledWith({ environment: "stage" }));

    fireEvent.click(slot.getByRole("button", { name: "Маппинг" }));
    await waitFor(() => expect(listServices).toHaveBeenLastCalledWith({ environment: "stage" }));

    mounted.pop()?.lifecycle.unmount();
    const reopened = await render({ list });
    expect(reopened.getByRole("combobox", { name: "Окружение" })).toHaveProperty("value", "stage");
    await reopened.findByText(/Нет сервисов/);
  });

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
    fireEvent.click(await slot.findByRole("button", { name: /^docgenerator/ }));

    // задача с ключом и ссылкой в новой вкладке
    await slot.findByText("IND2-1");
    const link = await slot.findByRole("link");
    expect(link.getAttribute("href")).toBe("https://jira/browse/IND2-1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");

    // сервис без маппинга помечен как «не настроен»
    await slot.findByText("nomap");

    // кнопка «Обновить» вызывает refresh
    const btn = await slot.findByRole("button", { name: "Обновить" });
    expect(btn.querySelector("svg[aria-hidden=true] path")).toBeTruthy();
    btn.click();
    expect(calls).toContain("list");
  });

  test("показывает даты создания/обновления и статус задачи", async () => {
    const rpc = { list: () => listResult };
    const slot = await render(rpc);
    fireEvent.click(await slot.findByRole("button", { name: /^docgenerator/ }));
    await slot.findByText(/создано/);
    await slot.findByText(/15\.01\.2026/);
    await slot.findByText(/обновлено 02\.02\.2026/);
    await slot.findByText("Done");
  });

  test("показывает тег или хэш и дату отдельно для каждой группы изменений", async () => {
    const service = listResult.sections[0].services[0];
    const task = service.tasks[0];
    const latestDate = new Date(2026, 11, 12, 16, 0).toISOString();
    const previousDate = new Date(2026, 11, 9, 11, 15).toISOString();
    const slot = await render({
      list: () => ({
        ...listResult,
        sections: [{
          ...listResult.sections[0],
          services: [{
            ...service,
            pendingTasks: [
              { ...task, jiraKey: "IND2-3", link: "https://jira/browse/IND2-3" },
              {
                ...task,
                jiraKey: null,
                title: "Уточнить конфигурацию",
                commitSha: "1234567890abcdef",
                link: "https://gitlab/repo/-/commit/1234567890abcdef",
              },
            ],
            tasks: [
              { ...task, deployment: { id: "gitops-2", imageTag: "7f78d02d", deployedAt: latestDate } },
              { ...task, jiraKey: "IND2-2", deployment: { id: "gitops-1", imageTag: "2.4.0", deployedAt: previousDate } },
            ],
          }],
        }],
      }),
    });
    fireEvent.click(await slot.findByRole("button", { name: /^docgenerator.*Задач: 4/ }));
    expect(slot.getByRole("heading", { name: "Ещё не задеплоены" })).toBeTruthy();
    const pending = slot.getByRole("list", { name: "Ещё не задеплоены в сервисе docgenerator" });
    expect(within(pending).getByRole("link", { name: "IND2-3" }).getAttribute("href")).toBe("https://jira/browse/IND2-3");
    expect(within(pending).getByRole("link", { name: "12345678" }).getAttribute("href"))
      .toBe("https://gitlab/repo/-/commit/1234567890abcdef");
    expect(within(pending).getByText("Уточнить конфигурацию")).toBeTruthy();
    const latest = slot.getByRole("heading", { name: "7f78d02d 12.12.2026 16:00" });
    expect(within(latest).getByText("12.12.2026 16:00").getAttribute("datetime")).toBe(latestDate);
    expect(slot.getByRole("heading", { name: "2.4.0 09.12.2026 11:15" })).toBeTruthy();
    expect(within(slot.getByRole("list", { name: "Задачи версии 7f78d02d" })).getByText("IND2-1")).toBeTruthy();
    expect(within(slot.getByRole("list", { name: "Задачи версии 2.4.0" })).getByText("IND2-2")).toBeTruthy();
  });

  test("сервисы изначально свёрнуты и раскрываются независимо", async () => {
    const slot = await render({});
    const service = await slot.findByRole("button", { name: /docgenerator.*687b98c9.*Задач: 1/ });
    const unmapped = slot.getByRole("button", { name: /^nomap/ });
    expect(service.getAttribute("aria-expanded")).toBe("false");
    expect(slot.queryByRole("list", { name: /Задачи сервиса/ })).toBeNull();

    fireEvent.click(service);
    const list = slot.getByRole("list", { name: "Задачи сервиса docgenerator" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    expect(within(rows[0]).getByRole("link", { name: "IND2-1" })).toBeTruthy();
    expect(unmapped.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(unmapped);
    expect(service.getAttribute("aria-expanded")).toBe("true");
    await slot.findByText(/Исходный репозиторий не настроен/);

    fireEvent.click(service);
    expect(service.getAttribute("aria-expanded")).toBe("false");
    expect(slot.queryByRole("list", { name: /Задачи сервиса/ })).toBeNull();
    expect(unmapped.getAttribute("aria-expanded")).toBe("true");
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

  test("кнопка возле сервиса обновляет только его и сохраняет состояние карточки", async () => {
    let updated = false;
    const refreshedAt = new Date(2026, 11, 14, 10, 5).toISOString();
    let finishRefresh!: (value: { ok: boolean }) => void;
    const pending = new Promise<{ ok: boolean }>((resolve) => { finishRefresh = resolve; });
    const refresh = vi.fn(() => pending);
    const list = vi.fn(() => updated ? {
      ...listResult,
      sections: listResult.sections.map((section) => ({
        ...section,
        services: section.services.map((service) => (
          service.name === "docgenerator" ? { ...service, lastRefreshedAt: refreshedAt } : service
        )),
      })),
    } : listResult);
    const slot = await render({ refresh, list });
    const toggle = await slot.findByRole("button", { name: /^docgenerator/ });
    const button = slot.getByRole("button", { name: "Обновить docgenerator" });
    const other = slot.getByRole("button", { name: "Обновить nomap" });
    const icon = button.querySelector("svg[aria-hidden=true]");
    expect(icon?.querySelector("path")).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() => expect(refresh).toHaveBeenCalledExactlyOnceWith({
      environment: "dev",
      serviceKey: "external-services/services/docgenerator",
    }));
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(icon?.classList.contains("motion-safe:animate-spin")).toBe(true);
    expect(other.getAttribute("aria-busy")).toBe("false");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    updated = true;
    await act(async () => finishRefresh({ ok: true }));
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(list).toHaveBeenCalledTimes(2);
    const updatedAt = within(toggle).getByText("14.12.2026 10:05");
    expect(updatedAt.getAttribute("datetime")).toBe(refreshedAt);
    expect(updatedAt.parentElement?.textContent).toBe("Актуализировано 14.12.2026 10:05");
    expect(within(toggle).getByText("13.12.2026 09:30").parentElement?.textContent)
      .toBe("Обновлён 13.12.2026 09:30");
    expect(within(slot.getByRole("button", { name: /^nomap/ })).getByText("Дата обновления неизвестна")).toBeTruthy();
  });

  test("очищает задачи выбранного сервиса и перечитывает список", async () => {
    let cleared = false;
    const clearTasks = vi.fn(() => {
      cleared = true;
      return { ok: true };
    });
    const slot = await render({
      clearTasks,
      list: () => cleared ? {
        ...listResult,
        sections: listResult.sections.map((section) => ({
          ...section,
          services: section.services.map((service) => (
            service.name === "docgenerator" ? { ...service, tasks: [] } : service
          )),
        })),
      } : listResult,
    });
    fireEvent.click(await slot.findByRole("button", { name: /^docgenerator/ }));
    await slot.findByRole("link", { name: "IND2-1" });
    const clearButton = slot.getByRole("button", { name: "Очистить задачи docgenerator" });
    fireEvent.click(clearButton);
    const dialogName = "Очистить задачи сервиса?";
    const dialog = within(await slot.findByRole("dialog", { name: dialogName }));
    expect(dialog.getByText(/docgenerator/)).toBeTruthy();
    expect(clearTasks).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Отмена" }));
    await waitFor(() => expect(slot.queryByRole("dialog", { name: dialogName })).toBeNull());
    expect(clearTasks).not.toHaveBeenCalled();
    expect(slot.getByRole("link", { name: "IND2-1" })).toBeTruthy();

    fireEvent.click(clearButton);
    const confirmation = within(await slot.findByRole("dialog", { name: dialogName }));
    fireEvent.click(confirmation.getByRole("button", { name: "Очистить" }));
    await slot.findByText("Задачи не найдены за период.");
    expect(clearTasks).toHaveBeenCalledExactlyOnceWith({
      environment: "dev",
      serviceKey: "external-services/services/docgenerator",
    });
    expect(slot.queryByRole("link", { name: "IND2-1" })).toBeNull();
  });

  test("у иконки очистки есть доступное имя и подсказка при фокусе", async () => {
    const slot = await render({});
    const clearButton = await slot.findByRole("button", { name: "Очистить задачи docgenerator" });
    expect(clearButton.querySelector("svg[aria-hidden=true]")).toBeTruthy();
    expect(clearButton.textContent).toBe("");

    await act(async () => clearButton.focus());
    const tooltip = await slot.findByRole("tooltip");
    expect(tooltip.textContent).toBe("Очистить найденные задачи");
    expect(clearButton.getAttribute("aria-describedby")).toBe(tooltip.id);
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

  test("поиск, выбор и сохранение репозитория работают в строке нужного сервиса", async () => {
    const searchRepos = vi.fn(() => ({
      projects: [
        { id: 1, path_with_namespace: "group/catalog" },
        { id: 2, path_with_namespace: "group/catalog-api" },
      ],
    }));
    const setMapping = vi.fn(() => ({ ok: true }));
    const slot = await render({
      listServices: () => ({ services: listResult.sections[0].services }),
      searchRepos,
      setMapping,
    });
    fireEvent.click(await slot.findByRole("button", { name: "Маппинг" }));
    const mappedForm = await slot.findByRole("form", { name: "docgenerator" });
    const first = within(mappedForm);
    const second = within(slot.getByRole("form", { name: "nomap" }));
    const firstInput = first.getByRole<HTMLInputElement>("textbox");
    const secondInput = second.getByRole<HTMLInputElement>("textbox");

    expect(first.queryByRole("button", { name: "Найти" })).toBeNull();
    expect(second.getByRole<HTMLButtonElement>("button", { name: "Найти" }).disabled).toBe(true);
    fireEvent.submit(mappedForm);
    expect(searchRepos).not.toHaveBeenCalled();

    fireEvent.change(secondInput, { target: { value: "draft" } });
    fireEvent.change(firstInput, { target: { value: " catalog " } });
    fireEvent.click(first.getByRole("button", { name: "Найти" }));
    const results = within(await first.findByRole("list", { name: "Найденные репозитории" }));
    expect(results.getAllByRole("listitem")).toHaveLength(2);
    expect(searchRepos).toHaveBeenCalledWith({ query: "catalog" });
    expect(second.queryByRole("list")).toBeNull();

    fireEvent.click(results.getByRole("button", { name: "group/catalog-api" }));
    expect(firstInput.value).toBe("group/catalog-api");
    expect(first.queryByRole("list")).toBeNull();
    expect(setMapping).not.toHaveBeenCalled();

    fireEvent.click(first.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(setMapping).toHaveBeenCalledWith({
      environment: "dev",
      serviceKey: "external-services/services/docgenerator",
      sourceRepo: "group/catalog-api",
    }));
    await waitFor(() => expect(first.queryByRole("button", { name: "Найти" })).toBeNull());
    expect(secondInput.value).toBe("draft");
  });

  test("изменение поля отменяет показ запоздавших результатов поиска", async () => {
    let finishSearch!: (result: { projects: { id: number; path_with_namespace: string }[] }) => void;
    const pending = new Promise<Parameters<typeof finishSearch>[0]>((resolve) => { finishSearch = resolve; });
    const slot = await render({
      listServices: () => ({ services: listResult.sections[0].services }),
      searchRepos: () => pending,
    });
    fireEvent.click(await slot.findByRole("button", { name: "Маппинг" }));
    const row = within(await slot.findByRole("form", { name: "nomap" }));
    const input = row.getByRole("textbox");
    fireEvent.change(input, { target: { value: "old" } });
    fireEvent.click(row.getByRole("button", { name: "Найти" }));
    const searchButton = row.getByRole<HTMLButtonElement>("button", { name: "Поиск…" });
    expect(searchButton.getAttribute("aria-busy")).toBe("true");
    expect(searchButton.disabled).toBe(true);
    expect(row.getByRole("status").textContent).toBe("Поиск репозиториев…");

    fireEvent.change(input, { target: { value: "new" } });
    expect(row.getByRole("button", { name: "Найти" }).getAttribute("aria-busy")).toBe("false");
    await act(async () => finishSearch({ projects: [{ id: 1, path_with_namespace: "group/old" }] }));
    expect(row.queryByRole("list")).toBeNull();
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
    await waitFor(() => expect(setCalls).toContain("h1"));
  });

  test("дата фильтра сохраняется в localStorage", async () => {
    const rpc = { list: () => listResult };
    const slot = await render(rpc);
    const input = await slot.findByLabelText("Дата начала");
    fireEvent.change(input, { target: { value: "2026-01-15" } });
    expect(localStorage.getItem(SINCE_KEY)).toBe("2026-01-15");
  });

  test("сброс сохранённой даты загружает задачи за весь период", async () => {
    localStorage.setItem(SINCE_KEY, "2026-02-01");
    const list = vi.fn(({ since }: { since?: string }) => (
      since ? { ...listResult, sections: [] } : listResult
    ));
    const slot = await render({ list });
    await slot.findByText(/Нет сервисов/);
    expect(list).toHaveBeenLastCalledWith({ environment: "dev", since: "2026-02-01" });

    fireEvent.click(slot.getByRole("button", { name: "Сбросить дату" }));
    await slot.findByText("docgenerator");
    expect(list).toHaveBeenLastCalledWith({ environment: "dev" });
    expect(localStorage.getItem(SINCE_KEY)).toBeNull();
    expect(slot.getByLabelText("Дата начала")).toHaveProperty("value", "");
    expect(slot.getByText("За весь период")).toBeTruthy();
  });

  test("завершение refresh запрашивает актуальный фильтр и игнорирует запоздавший ответ", async () => {
    let finishOldList!: (value: typeof listResult) => void;
    const oldList = new Promise<typeof listResult>((resolve) => { finishOldList = resolve; });
    let finishRefresh!: (value: { ok: boolean }) => void;
    const pendingRefresh = new Promise<{ ok: boolean }>((resolve) => { finishRefresh = resolve; });
    const list = vi.fn(({ since }: { since?: string }) => (
      since ? { ...listResult, sections: [] } : oldList
    ));
    const slot = await render({ list, refresh: () => pendingRefresh });
    await waitFor(() => expect(list).toHaveBeenCalledWith({ environment: "dev" }));

    fireEvent.click(await slot.findByRole("button", { name: "Обновить" }));
    fireEvent.change(await slot.findByLabelText("Дата начала"), { target: { value: "2026-02-01" } });
    await slot.findByText(/Нет сервисов/);

    await act(async () => finishRefresh({ ok: true }));
    expect(list).toHaveBeenCalledTimes(3);
    expect(list).toHaveBeenLastCalledWith({ environment: "dev", since: "2026-02-01" });

    await act(async () => finishOldList(listResult));
    expect(slot.queryByText("docgenerator")).toBeNull();
  });

  test("ошибка refresh остаётся видимой после успешного чтения списка", async () => {
    const list = vi.fn(() => listResult);
    const slot = await render({
      list,
      refresh: () => { throw new Error("Jira request failed (401)"); },
    });
    fireEvent.click(await slot.findByRole("button", { name: "Обновить" }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect((await slot.findByRole("alert")).textContent).toContain("Jira request failed (401)");
  });
});
