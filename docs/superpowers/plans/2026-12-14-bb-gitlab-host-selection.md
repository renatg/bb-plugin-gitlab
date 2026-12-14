# Выбор машины-исполнителя запросов (GitLab/Jira) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Добавить в панель «Deploy» селектор машины bb, с которой выполняются GET-запросы к GitLab и Jira.

**Architecture:** Host entry (`host.ts`, `experimental_defineHostEntry`) из одного хэндлера `httpGet({ url, headers }) → { status, body }`, который делает `fetch` на выбранной машине. Сервер при выбранной машине передаёт клиентам `gitlab.ts`/`jira.ts` `fetch`-обёртку `remoteFetch`, которая гоняет запросы через `bb.hosts.experimental_client`. Токены остаются на сервере и уходят только в заголовках запроса.

**Tech Stack:** TypeScript, `@get-bb/plugin-sdk` 0.6.216 (host entry v1, `bb.hosts.experimental_client`, `bb.sdk.hosts.list`), zod, Vitest, React.

**Spec:** `docs/superpowers/specs/2026-12-14-bb-gitlab-host-selection-design.md`

## Global Constraints

- SDK `@get-bb/plugin-sdk` 0.6.216, `bb >= 0.51`; единственная точка входа host — `bb.host` (в манифесте `"host"`).
- Плагин read-only: host entry делает только GET, клиенты уже только GET.
- Секреты (`gitlabToken`, `jiraToken`) — только `secret: true` на сервере; никогда не попадают в RPC-выводы.
- Семантика «пустой hostId = сервер плагина» сохраняется (поведение как было до фичи).
- Коммиты напрямую в `main` (есть `origin`); без `git commit --amend`; сообщения коммитов на английском, ответы пользователю на русском.

## Review Focus

1. **Выбранная машина не в сети / host entry падает** — запрос должен завершиться ошибкой, видимой в UI, а не молча оборвать sync. Покрывает: Task 3 (`hosts` отдаёт `connected:false` для отключённой машины; `refresh` уже обёрнут в try/catch — тест, что ошибка одного сервиса не роняет `refresh`).
2. **Токены не утекают в новые RPC-выводы** (`hosts`/`setHost`). Покрывает: Task 3 («секреты не выходят в hosts»).
3. **Сброс выбора** (`setHost({ hostId: "" })`) возвращает к серверному fetch. Покрывает: Task 3 («reset на пустой hostId»).
4. **Не-2xx статус из host entry** корректно проходит проверки клиентов (GitLabHttpError / Jira 404→null). Покрывает: Task 2 (`remoteFetch` возвращает `ok:false` при 404).
5. **Не-JSON тело ошибки GitLab** не ломает разбор (клиент уже ловит). Покрывает: существующий путь `gitlab.ts`; при выбранной машине — Task 2 (remoteFetch отдаёт сырой body).

---

## Файлы

- Create: `src/server/hostContract.ts` — контракт host entry (`httpGet`) + z-схемы.
- Create: `src/server/httpGet.ts` — чистая функция `executeHttpGet` (fetch на машине).
- Create: `host.ts` — точка входа `experimental_defineHostEntry`.
- Create: `src/server/remoteFetch.ts` — `makeRemoteFetch` (host client → fetch-подобная функция).
- Modify: `src/server/rpcContract.ts` — RPC `hosts`, `setHost`.
- Modify: `server.ts` — `hostClient`, `selectedHost` (kv), роутинг `fetch`, handlers `hosts`/`setHost`.
- Modify: `package.json` — `bb.host: "./host.ts"`.
- Modify: `src/app/panel.tsx` — селектор машины в шапке.
- Create: `src/app/useHosts.ts` — хук загрузки/смены машины.
- Test: `src/server/httpGet.test.ts`, `src/server/remoteFetch.test.ts`, `src/server/server.test.ts` (доп.), `src/app/app.test.tsx` (доп.).

---

### Task 1: Host contract, `executeHttpGet`, host entry

**Files:**
- Create: `src/server/hostContract.ts`
- Create: `src/server/httpGet.ts`
- Create: `host.ts`
- Test: `src/server/httpGet.test.ts`
- Modify: `package.json`

**Interfaces:**
- Produces: `hostContract` (для `bb.hosts.experimental_client` в Task 3 и `host.ts`), тип `HttpGetInput = { url: string; headers: Record<string,string> }`; `executeHttpGet(url, headers, fetchImpl?) → Promise<{ status: number; body: string }>`.

- [ ] **Step 1: Написать падающий тест `httpGet.test.ts`**

```ts
describe("executeHttpGet", () => {
  test("вызывает fetch с заданными url и заголовками и возвращает status/body", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response("{\\\"ok\\\":1}", { status: 200 });
    }) as typeof fetch;
    const res = await executeHttpGet("https://gl/api/v4/x", { "PRIVATE-TOKEN": "tok" }, fetchImpl);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://gl/api/v4/x");
    expect(calls[0].init?.headers).toEqual({ "PRIVATE-TOKEN": "tok" });
    expect(res).toEqual({ status: 200, body: "{\\\"ok\\\":1}" });
  });

  test("возвращает не-2xx статус как есть", async () => {
    const fetchImpl = (async () => new Response("nope", { status: 404 })) as typeof fetch;
    const res = await executeHttpGet("u", {}, fetchImpl);
    expect(res.status).toBe(404);
    expect(res.body).toBe("nope");
  });
});
```

- [ ] **Step 2: Прогнать тест — ожидать FAIL** (модуль не существует).

Run: `npx vitest run src/server/httpGet.test.ts`

- [ ] **Step 3: Реализовать `executeHttpGet` в `src/server/httpGet.ts`** и `hostContract` в `src/server/hostContract.ts`

`hostContract` — `defineRpcContract({ httpGet: { input: z.object({ url: z.string().min(1), headers: z.record(z.string(), z.string()) }), output: z.object({ status: z.number(), body: z.string() }) } })`.

`executeHttpGet` — `await fetchImpl(url, { headers })`, вернуть `{ status: res.status, body: await res.text() }`.

- [ ] **Step 4: Прогнать тест — PASS**

- [ ] **Step 5: Создать `host.ts`** (корень репо) и зарегистрировать в манифесте

`host.ts`:
```ts
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "./src/server/hostContract";
import { executeHttpGet } from "./src/server/httpGet";

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: { httpGet: async ({ url, headers }) => executeHttpGet(url, headers) },
});
```

В `package.json` в блок `bb` добавить `"host": "./host.ts"`.

- [ ] **Step 6: Проверить сборку**

Run: `bb plugin build` — ожидать, что `dist/` собирается без ошибок (host entry включён).

- [ ] **Step 7: Commit**

```bash
git add src/server/hostContract.ts src/server/httpGet.ts src/server/httpGet.test.ts host.ts package.json
git commit -m "feat: host entry with httpGet proxy"
```

---

### Task 2: `remoteFetch`

**Files:**
- Create: `src/server/remoteFetch.ts`
- Test: `src/server/remoteFetch.test.ts`

**Interfaces:**
- Consumes: `hostContract` (Task 1).
- Produces: `makeRemoteFetch(hostClient: ExperimentalHostClient<typeof hostContract>, hostId: string, timeoutMs: number) => (url: string, init?: { headers?: Record<string,string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>`.

- [ ] **Step 1: Написать падающий тест `remoteFetch.test.ts`**

```ts
test("makeRemoteFetch вызывает hostClient.call('httpGet') с hostId и заголовками", async () => {
  const calls: unknown[] = [];
  const hostClient = {
    call: async (method: string, input: unknown, opts: { hostId: string; timeoutMs: number }) => {
      calls.push({ method, input, opts });
      return { status: 200, body: "{\\\"a\\\":1}" };
    },
  } as unknown as ExperimentalHostClient<typeof hostContract>;
  const remote = makeRemoteFetch(hostClient, "h1", 30000);
  const res = await remote("https://gl/api/v4/x", { headers: { "PRIVATE-TOKEN": "tok" } });
  expect(calls).toEqual([{ method: "httpGet", input: { url: "https://gl/api/v4/x", headers: { "PRIVATE-TOKEN": "tok" } }, opts: { hostId: "h1", timeoutMs: 30000 } }]);
  expect(res.ok).toBe(true);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ a: 1 });
  expect(await res.text()).toBe("{\\\"a\\\":1}");
});

test("makeRemoteFetch возвращает ok:false при 404", async () => {
  const hostClient = { call: async () => ({ status: 404, body: "" }) } as unknown as ExperimentalHostClient<typeof hostContract>;
  const res = await makeRemoteFetch(hostClient, "h1", 30000)("u", {});
  expect(res.ok).toBe(false);
  expect(res.status).toBe(404);
});
```

- [ ] **Step 2: Прогнать — FAIL**

- [ ] **Step 3: Реализовать `makeRemoteFetch` в `src/server/remoteFetch.ts`**

```ts
export function makeRemoteFetch(hostClient, hostId, timeoutMs) {
  return async (url, init) => {
    const headers = init?.headers ?? {};
    const { status, body } = await hostClient.call("httpGet", { url, headers }, { hostId, timeoutMs });
    return { ok: status >= 200 && status < 300, status, json: async () => JSON.parse(body) as unknown, text: async () => body };
  };
}
```

- [ ] **Step 4: Прогнать — PASS**

- [ ] **Step 5: Commit**

```bash
git add src/server/remoteFetch.ts src/server/remoteFetch.test.ts
git commit -m "feat: remote fetch through host client"
```

---

### Task 3: Интеграция в сервер (роутинг fetch + RPC `hosts`/`setHost`)

**Files:**
- Modify: `src/server/rpcContract.ts`
- Modify: `server.ts`
- Test: `src/server/server.test.ts`

**Interfaces:**
- Consumes: `hostContract` (Task 1), `makeRemoteFetch` (Task 2).
- Produces: RPC `hosts` (`input z.null()`) и `setHost` (`input { hostId }`) в `rpcContract`; в `server.ts` — `selectedHost` (kv-ключ `"host"`), `hostClient`, `buildClients()` передаёт клиентам `fetch` (remoteFetch при выбранной машине, `undefined` иначе).

- [ ] **Step 1: Дополнить `rpcContract.ts`** схемами `hosts` и `setHost`

```ts
hosts: {
  input: z.null(),
  output: z.object({
    hosts: z.array(z.object({ id: z.string(), name: z.string(), connected: z.boolean() })),
    hostId: z.string(),
  }),
},
setHost: {
  input: z.object({ hostId: z.string() }).strict(),
  output: z.object({ hostId: z.string() }),
},
```

- [ ] **Step 2: Написать падающие тесты в `server.test.ts`**

```ts
test("hosts возвращает список машин и текущий выбор", async () => {
  const fake = ...createFakePluginHost({ pluginId: "gitlab", settings: SETTINGS });
  fake.harness.inspection.sdk.stub("hosts.list", async () => [
    makeHostResponse({ id: "h1", name: "machine", status: "connected" }),
    makeHostResponse({ id: "h2", name: "off", status: "disconnected" }),
  ]);
  // plugin без фабрик (дефолтные клиенты), await plugin(fake.bb)
  const res = await fake.harness.behavior.callRpc("hosts", null);
  expect(res).toEqual({ hosts: [{ id: "h1", name: "machine", connected: true }, { id: "h2", name: "off", connected: false }], hostId: "" });
});

test("setHost сохраняет выбор и hosts его возвращает", async () => {
  ...await plugin(fake.bb);
  await fake.harness.behavior.callRpc("setHost", { hostId: "h1" });
  const res = await fake.harness.behavior.callRpc("hosts", null);
  expect(res.hostId).toBe("h1");
});

test("setHost('') сбрасывает на сервер", async () => {
  ...await callRpc("setHost", { hostId: "h1" }); await callRpc("setHost", { hostId: "" });
  expect((await callRpc("hosts", null)).hostId).toBe("");
});

test("выбранная машина → fetch идёт через hostClient (httpGet)", async () => {
  const calls: unknown[] = [];
  const fake = createFakePluginHost({
    pluginId: "gitlab", settings: SETTINGS,
    experimental_callHostRpc: (call) => { calls.push(call); return { status: 200, body: JSON.stringify([{ id: 7, path_with_namespace: "india-2.0/x" }]) }; },
  });
  fake.harness.inspection.sdk.stub("hosts.list", async () => [makeHostResponse({ id: "h1", name: "machine", status: "connected" })]);
  const plugin = createPlugin(); // дефолтные клиенты
  await plugin(fake.bb);
  await fake.harness.behavior.callRpc("setHost", { hostId: "h1" });
  const res = await fake.harness.behavior.callRpc("searchRepos", { query: "doc" });
  expect(res).toEqual({ projects: [{ id: 7, path_with_namespace: "india-2.0/x" }] });
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ method: "httpGet", hostId: "h1" });
  expect((calls[0].input as { headers: Record<string,string> }).headers).toMatchObject({ "PRIVATE-TOKEN": "tok" });
});

test("секреты не выходят в hosts", async () => {
  ...await plugin(fake.bb);
  const json = JSON.stringify(await fake.harness.behavior.callRpc("hosts", null));
  expect(json).not.toContain("tok");
  expect(json).not.toContain("jtok");
});
```

- [ ] **Step 3: Прогнать — FAIL** (`hosts`/`setHost` не зарегистрированы)

- [ ] **Step 4: Реализовать в `server.ts`**

`HOST_KEY = "host"`; `HOST_CALL_TIMEOUT_MS = 60000`. После `bb.settings.define`:

```ts
const storedHost: unknown = await bb.storage.kv.get(HOST_KEY);
let selectedHost = typeof storedHost === "string" ? storedHost : "";
const hostClient = bb.hosts.experimental_client({ contract: hostContract });
```

В `buildClients()`: `const fetchImpl = selectedHost === "" ? undefined : makeRemoteFetch(hostClient, selectedHost, HOST_CALL_TIMEOUT_MS);` и передавать `...(fetchImpl ? { fetch: fetchImpl } : {})` в `createGitLab`/`createJira`. Расширить сигнатуру `ClientFactories.createGitLab`/`createJira` полем `fetch?`.

Добавить handlers в `bb.rpc.register`:

```ts
hosts: async () => {
  const list = await bb.sdk.hosts.list();
  return {
    hosts: list.filter((h) => h.lifecycle.phase === "active")
      .map((h) => ({ id: h.id, name: h.name, connected: h.status === "connected" })),
    hostId: selectedHost,
  };
},
setHost: async ({ hostId }) => {
  selectedHost = hostId;
  await bb.storage.kv.set(HOST_KEY, hostId);
  return { hostId };
},
```

- [ ] **Step 5: Прогнать — PASS**

- [ ] **Step 6: Проверить сборку** — `bb plugin build`

- [ ] **Step 7: Commit**

```bash
git add src/server/rpcContract.ts server.ts src/server/server.test.ts
git commit -m "feat: route gitlab/jira fetches through selected host"
```

---

### Task 4: Селектор машины в панели

**Files:**
- Create: `src/app/useHosts.ts`
- Modify: `src/app/panel.tsx`
- Test: `src/app/app.test.tsx`

**Interfaces:**
- Consumes: RPC `hosts`/`setHost` (Task 3).
- Produces: `useHosts()` → `{ hosts: { id: string; name: string; connected: boolean }[] | null, hostId: string, setHostId(id: string): Promise<void> }`.

- [ ] **Step 1: Написать падающий тест в `app.test.tsx`**

```ts
test("селектор машины отображает список и вызывает setHost при смене", async () => {
  const setCalls: string[] = [];
  const rpc = {
    list: () => listResult,
    hosts: () => ({ hosts: [{ id: "h1", name: "machine", connected: true }], hostId: "" }),
    setHost: ({ hostId }: { hostId: string }) => { setCalls.push(hostId); return { hostId }; },
  };
  const slot = await render(rpc);
  await slot.findByText("Сервер плагина (по умолчанию)");
  const select = await slot.findByRole("combobox");
  // fireEvent.change(select, { target: { value: "h1" } });
  expect(setCalls).toContain("h1");
});
```

- [ ] **Step 2: Прогнать — FAIL** (нет комбобокса)

- [ ] **Step 3: Реализовать `useHosts` и селектор**

`useHosts()` — грузит `rpc.call("hosts")` в `useEffect`, держит `hosts`/`hostId`; `setHostId(id)` оптимистично ставит `hostId` и вызывает `rpc.call("setHost", { hostId: id })`.

В `panel.tsx` в шапке (`div.flex.items-center.gap-2`) добавить `<select>` справа (`ml-auto`), пункт `<option value="">Сервер плагина (по умолчанию)</option>` + машины (`host.name || host.id`, « (не в сети)» если `!connected`). `onChange` → `setHostId`.

- [ ] **Step 4: Прогнать — PASS**

- [ ] **Step 5: Commit**

```bash
git add src/app/useHosts.ts src/app/panel.tsx src/app/app.test.tsx
git commit -m "feat: host selector in panel header"
```

---

### Task 5: Документация и финальная верификация

**Files:**
- Modify: `README.md`
- Modify: `skills/gitlab/SKILL.md`

- [ ] **Step 1: Обновить `README.md` и `skills/gitlab/SKILL.md`** — добавить раздел «Выбор машины»: селектор в шапке, пусто = сервер, запросы идут с выбранной машины, токены остаются на сервере.

- [ ] **Step 2: Полный прогон тестов**

Run: `npx vitest run` — ожидать все тесты зелёные (существующие 43 + новые).

- [ ] **Step 3: Сборка**

Run: `bb plugin build` — ожидать успех.

- [ ] **Step 4: Commit**

```bash
git add README.md skills/gitlab/SKILL.md
git commit -m "docs: host selection"
```

- [ ] **Step 5: Запросить свежий ревью всей ветки** (после всех задач).