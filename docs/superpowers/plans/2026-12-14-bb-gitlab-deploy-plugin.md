# BB-plugin: версии образов и Jira-задачи по сервисам деплой-проекта — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** bb-плагин, который по сервисам деплой-проекта `kubernetes-india-2-dev` (разделы `external-services` и `dedicated-services`, окружение `dev`) показывает актуальный тэг/хэш образа и накопленную историю «опубликованных» Jira-задач (с заголовком и ссылкой), с обновлением по кнопке и настройкой связи «сервис → исходный репозиторий» через UI.

**Architecture:** Типовой bb-плагин на TypeScript. Backend (`server.ts`) ходит напрямую в GitLab REST API и Jira REST API, кэширует в SQLite (`bb.storage.database()`), отдаёт фронту через `bb.rpc` (`defineRpcContract`). Frontend (`app.tsx`) — `navPanel` с двумя вкладками: «Сервисы» (список + задачи + кнопка «Обновить» + фильтр периода) и «Маппинг» (таблица `сервис → исходный репозиторий`). Вся чистая логика вынесена в отдельные модули и покрыта юнит-тестами Vitest.

**Tech Stack:** TypeScript; `@get-bb/plugin-sdk` (+ `/app`, `/testing`); React (shim bz); Zod для RPC-схем; better-sqlite3 (через `bb.storage.database()`); Vitest; внутренние GitLab/Jira REST API.

**Spec:** `docs/superpowers/specs/2026-12-14-bb-gitlab-deploy-plugin-design.md`

## Global Constraints

- Корень — `C:\Projects\bb-plugin-gitlab`; package name `bb-plugin-gitlab` → id плагина `gitlab`.
- Только read-only: никаких мутаций в GitLab/Jira.
- Секреты (токены GitLab/Jira) — только через `bb.settings` с `secret: true`; никогда не в UI и не в БД.
- Тэги образов бывают: sha (`687b98c9`), semver (`4.6.2`), latest (`latest`/`ind-latest`).
- Смысл «опубликованные» (Вариант A): все коммиты/MR default-ветки исходника вплоть до задеплоенного коммита; полная загрузка один раз, дальше инкремент по курсору `last_commit_sha`.
- Область v1: разделы `external-services`, `dedicated-services`; окружение `dev`.
- В конце всех правок C#/TS — прогон форматтера (на усмотрение: prettier для TS, если добавлен) и `bb plugin build` перед завершением.

## Review Focus

1. **Тэг `latest`/`-latest`** — не должен ломать resolve/sync: показываем «latest», задачи не резолвим, refresh не падает. (Task 7)
2. **Сервис без маппинга** — отображается как «не настроен», исключается из sync; `refresh` и `list` не кидают. (Task 7, Task 8)
3. **Короткий sha vs длинный sha** — `resolveDeployedCommit` принимает оба как sha; `listCommits` с `ref_name = короткий sha` работает. (Task 7)
4. **Ложные срабатывания regex ключей Jira** (например `123-456`) и дубли ключа из коммита+MR. (Task 3, Task 7)
5. **Пагинация `listCommits`** (per_page max 100) и граница `since` по дате — нет пропусков/двойного учёта коммитов. (Task 7)
6. **Jira-ключ из коммита, но задача удалена (404)** — enrich не падает, ссылку всё равно отдаём по ключу. (Task 7)

---

## Структура файлов

- `package.json` — манифест (bb.server = ./server.ts, bb.app = ./app.tsx), скрипты build/test, devDeps SDK+Vitest.
- `tsconfig.json`, `vitest.config.ts` — конфиги.
- `server.ts` — backend-фабрика: settings, rpc, realtime, background sync.
- `app.tsx` — фронт: `definePluginApp`, регистрация `navPanel`.
- `src/server/types.ts` — общие типы домена (ServiceImage, TagKind, Commit, TreeEntry, StoredService, PublishedTask, SyncCursor, JiraIssue, проектные summary).
- `src/server/images.ts` + `images.test.ts` — парсинг тэгов.
- `src/server/keys.ts` + `keys.test.ts` — извлечение ключей Jira.
- `src/server/gitlab.ts` + `gitlab.test.ts` — GitLab REST-клиент.
- `src/server/jira.ts` + `jira.test.ts` — Jira REST-клиент.
- `src/server/store.ts` + `store.test.ts` — БД/миграции/DAO.
- `src/server/sync.ts` + `sync.test.ts` — движок синхронизации.
- `src/server/rpcContract.ts` — `defineRpcContract` (общие схемы для server.ts и app.tsx).
- `src/server/server.test.ts` — тест фабрики через `createFakePluginHost`.
- `src/app/panel.tsx`, `ServicesView.tsx`, `MappingView.tsx`, `app.test.tsx` — UI.

---

### Task 1: Скелет плагина и панель-заглушка

**Files:**
- Create: `package.json`, `tsconfig.json`, `vitest.config.ts`, `server.ts`, `app.tsx`, `src/server/rpcContract.ts`, `src/app/panel.tsx`

**Interfaces:**
- Produces: работающий плагин-скелет: `server.ts` (фабрика, пока пустая), `app.tsx` с `app.slots.navPanel({ id: "deploy", title: "Deploy", icon: "Rocket", path: "deploy", component: Panel })`; `Panel` рендерит две вкладки-заглушки («Сервисы», «Маппинг») с использованием `experimental_tab`-компонентов панели или простых внутренних вкладок.

- [ ] **Step 1: Инициализировать git и создать манифест**

`git init` + создать `package.json` с `"name": "bb-plugin-gitlab"`, `"type": "module"`, блоком `bb` (`name: "Deploy"`, `description`, `branding.icon: "Rocket"`, `server: "./server.ts"`, `app: "./app.tsx"`), devDeps: `@get-bb/plugin-sdk` (точную версию взять из `bb plugin types`/скаффолда), `vitest`, `zod`. Скрипты: `"build": "bb plugin build"`, `"test": "vitest run"`.

- [ ] **Step 2: Минимальные server.ts и app.tsx**

`server.ts`: `export default async function plugin(bb: BbPluginApi) { /* пусто */ }`. `app.tsx`: `definePluginApp((app) => app.slots.navPanel({ id: "deploy", title: "Deploy", icon: "Rocket", path: "deploy", component: Panel }))`; `Panel` из `src/app/panel.tsx` выводит заголовок и две кнопки-вкладки (локальный стейт), по умолчанию «Сервисы».

- [ ] **Step 3: Проверить сборку и установку**

Run: `bb plugin build` затем `bb plugin install .`
Expected: build ok, `bb plugin list` показывает `gitlab` со статусом без ошибок.

- [ ] **Step 4: Commit**

```bash
git add .
git commit -m "chore: bb-plugin scaffold (gitlab deploy panel)"
```

---

### Task 2: Парсер тэгов образов (`images.ts`)

**Files:**
- Create: `src/server/types.ts`, `src/server/images.ts`, `src/server/images.test.ts`

**Interfaces:**
- Produces (в `types.ts` / `images.ts`):
  - `type TagKind = "sha" | "semver" | "latest" | "unknown"`
  - `interface ServiceImage { registry: string; repository: string; tag: string; full: string }`
  - `parseImages(yamlText: string): ServiceImage[]`
  - `decomposeTag(tag: string): TagKind`

- [ ] **Step 1: Написать падающий тест `parseImages` + `decomposeTag`**

```ts
// images.test.ts
import { parseImages, decomposeTag } from "./images";

test("parseImages извлекает единственный образ", () => {
  const t = `apps:\n  docgenerator:\n    containers:\n      main:\n        image: external-services-docker.nexus.2pp.dev/docgenerator.india:687b98c9\n`;
  expect(parseImages(t)).toEqual([{ registry: "external-services-docker.nexus.2pp.dev", repository: "docgenerator.india", tag: "687b98c9", full: "external-services-docker.nexus.2pp.dev/docgenerator.india:687b98c9" }]);
});

test("parseImages собирает множественные containers", () => {
  const t = `apps:\n  s:\n    containers:\n      a:\n        image: r/x:a435839d\n      b:\n        image: r/y:a435839d\n`;
  expect(parseImages(t).map(i => i.full)).toEqual(["r/x:a435839d", "r/y:a435839d"]);
});

test("decomposeTag различает sha/semver/latest", () => {
  expect(decomposeTag("687b98c9")).toBe("sha");
  expect(decomposeTag("ca59d985e08cd2d4ab32f819b433406e656d1376")).toBe("sha");
  expect(decomposeTag("4.6.2")).toBe("semver");
  expect(decomposeTag("v0.0.1-beta9")).toBe("semver");
  expect(decomposeTag("latest")).toBe("latest");
  expect(decomposeTag("ind-latest")).toBe("latest");
});
```

- [ ] **Step 2: Запустить тест — убедиться, что падает**

Run: `npx vitest run src/server/images.test.ts`
Expected: FAIL (module not found / `parseImages is not a function`).

- [ ] **Step 3: Реализовать `parseImages` и `decomposeTag`**

Подход: регэксп по строкам `^\s*image:\s*(\S+)\s*$` (без разбора YAML целиком — тэги в values вводятся литеральными строками); `full` сплитить по последнему `:` и первому `/` для registry/repository/tag. `decomposeTag`: `/^[0-9a-f]{7,40}$/i` → `sha`; `latest` или оканчивается на `-latest` → `latest`; иначе если похоже на семантическую версию (`/^\d+(\.\d+){1,}/` или начинается с `v\d`) → `semver`; иначе `unknown`.

- [ ] **Step 4: Запустить тест — убедиться, что проходит**

Run: `npx vitest run src/server/images.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/types.ts src/server/images.ts src/server/images.test.ts
git commit -m "feat: parse image tags and decompose tag kind"
```

---

### Task 3: Извлечение ключей Jira (`keys.ts`)

**Files:**
- Create: `src/server/keys.ts`, `src/server/keys.test.ts`

**Interfaces:**
- Produces: `extractJiraKeys(text: string, pattern: RegExp): string[]` — уникальные ключи в порядке появления, без дублей.

- [ ] **Step 1: Написать падающий тест**

```ts
import { extractJiraKeys } from "./keys";
const DEFAULT = /(?:IND|IND2)-\d+/g;

test("находит ключи в тексте", () => {
  expect(extractJiraKeys("fix IND2-1234 and IND-99", DEFAULT)).toEqual(["IND2-1234", "IND-99"]);
});

test("убирает дубли и сохраняет порядок", () => {
  expect(extractJiraKeys("IND2-1, IND2-1, IND-2, IND2-1", DEFAULT)).toEqual(["IND2-1", "IND-2"]);
});

test("не цепляет подстроки без дефиса", () => {
  expect(extractJiraKeys("call 123-456 here", DEFAULT)).toEqual([]);
});

test("вернёт пустой массив на null/пустую строку", () => {
  expect(extractJiraKeys("", DEFAULT)).toEqual([]);
  expect(extractJiraKeys((null as unknown) as string, DEFAULT)).toEqual([]);
});
```

- [ ] **Step 2: Запустить — убедиться, что падает** (`npx vitest run src/server/keys.test.ts`, FAIL)

- [ ] **Step 3: Реализовать `extractJiraKeys`** — `text.matchAll(pattern)` → собрать `Set` с сохранением порядка; защита от null/undefined.

- [ ] **Step 4: Запустить — PASS**

- [ ] **Step 5: Commit** (`git commit -m "feat: extract jira keys from text"`)

---

### Task 4: GitLab REST-клиент (`gitlab.ts`)

**Files:**
- Modify: `src/server/types.ts` (добавить `Commit`, `TreeEntry`, `MergeRequestSummary`, `ProjectSummary`)
- Create: `src/server/gitlab.ts`, `src/server/gitlab.test.ts`

**Interfaces:**
- Produces:
  - `GitLabClientOptions { apiUrl: string; token: string; fetch?: typeof fetch }`
  - `createGitLabClient(opts): GitLabClient`
  - `interface GitLabClient` с методами:
    - `getRepositoryTree(projectId: string, opts: { path?: string; recursive?: boolean }): Promise<TreeEntry[]>`
    - `getRawFile(projectId: string, filePath: string, ref?: string): Promise<string>`
    - `getCommit(projectId: string, sha: string): Promise<Commit>`
    - `getTag(projectId: string, tag: string): Promise<{ name: string; commit: { id: string } }>`
    - `listCommits(projectId: string, opts: { refName: string; since?: string; perPage?: number; page?: number }): Promise<Commit[]>`
    - `getMergeRequestsForCommit(projectId: string, sha: string): Promise<MergeRequestSummary[]>`
    - `searchProjects(search: string, opts?: { perPage?: number }): Promise<ProjectSummary[]>`
    - `getProject(projectId: string): Promise<{ id: number; path_with_namespace: string; default_branch: string }>`
  - `Commit { id: string; short_id: string; title: string; message: string; parent_ids: string[]; created_at: string }`
  - `TreeEntry { type: "tree" | "blob"; path: string; name: string }`
  - `MergeRequestSummary { iid: number; title: string; description: string | null }`
  - `ProjectSummary { id: number; path_with_namespace: string }`

- [ ] **Step 1: Написать падающие тесты** (мок `fetch`): `getRawFile` возвращает содержимое; `listCommits` собирает `https://<host>/api/v4/projects/ENC/repository/commits?ref_name=...&page=...&per_page=...` с заголовком `PRIVATE-TOKEN`; `getCommit`/`getTag`/`getMergeRequestsForCommit`/`searchProjects` мапят нужные эндпоинты; ошибка 404 → ошибка с кодом.

```ts
import { createGitLabClient } from "./gitlab";

test("listCommits формирует endpoint и заголовок токена", async () => {
  const calls: string[] = [];
  const fetch = async (url: string, init: any) => { calls.push(url); return jsonResponse([]); };
  const c = createGitLabClient({ apiUrl: "https://gl.example/api/v4", token: "t", fetch });
  await c.listCommits("g%2Fp", { refName: "abc", since: "2026-01-01T00:00:00Z", perPage: 100, page: 1 });
  expect(calls[0]).toContain("/projects/g%2Fp/repository/commits");
  expect(calls[0]).toContain("ref_name=abc");
});
```

- [ ] **Step 2: Run — FAIL**

- [ ] **Step 3: Реализовать `createGitLabClient`** — тонкая обёртка над `fetch`: base URL + `PRIVATE-TOKEN`, urlencode `projectId`, `qs`-сборка параметров; encoding тела `ref` через `?ref=`; не-GET не используется.

- [ ] **Step 4: Run — PASS**

- [ ] **Step 5: Commit** (`git commit -m "feat: gitlab rest client"`)

---

### Task 5: Jira REST-клиент (`jira.ts`)

**Files:**
- Modify: `src/server/types.ts` (добавить `JiraIssue { key, summary, status, url }`)
- Create: `src/server/jira.ts`, `src/server/jira.test.ts`

**Interfaces:**
- Produces: `createJiraClient({ baseUrl, token, fetch? }): { getIssue(key): Promise<JiraIssue | null> }` — `null`, если 404; `url = {baseUrl}/browse/{key}`.

- [ ] **Step 1: Тест** (`getIssue` возвращает `{key,summary,status,url}` из `/rest/api/3/issue/{key}?fields=summary,status`; 404 → `null`).

- [ ] **Step 2: Run — FAIL**

- [ ] **Step 3: Реализовать** — `Authorization: Bearer`, `Accept: application/json`, прочитать `fields.summary`, `fields.status.name`.

- [ ] **Step 4: Run — PASS**

- [ ] **Step 5: Commit** (`git commit -m "feat: jira rest client"`)

---

### Task 6: Хранилище (`store.ts`)

**Files:**
- Modify: `src/server/types.ts` (добавить `StoredService`, `PublishedTask`, `SyncCursor`)
- Create: `src/server/store.ts`, `src/server/store.test.ts`

**Interfaces:**
- Produces:
  - `interface StoredService { key: string; section: string; name: string; imageTags: string[]; sourceRepo: string | null }`
  - `interface PublishedTask { serviceKey: string; jiraKey: string; title: string; status: string; link: string; commitSha: string; mrIid: number | null; deployedAt: string }`
  - `interface SyncCursor { commitSha: string; syncedAt: string }`
  - `migrate(db: Database.Database): void` (через `bb.storage.migrate`)
  - `createStore(db): Store` с методами:
    - `upsertServices(services: StoredService[]): void`
    - `listServices(): StoredService[]`
    - `setMapping(serviceKey: string, sourceRepo: string): void`
    - `clearMapping(serviceKey: string): void`
    - `upsertTasks(tasks: PublishedTask[]): void`
    - `listTasks(serviceKey: string, since?: string): PublishedTask[]`
    - `getSyncCursor(serviceKey: string): SyncCursor | null`
    - `setSyncCursor(serviceKey: string, cursor: SyncCursor): void`

- [ ] **Step 1: Тесты** на временной better-sqlite3 БД: `migrate` идемпотентна; `upsertServices`+`listServices`; `setMapping`/`clearMapping`; `upsertTasks` дедуплицирует по `(serviceKey, jiraKey, commitSha)`; `listTasks(since)` фильтрует по `deployedAt`; `getSyncCursor`/`setSyncCursor`.

- [ ] **Step 2: Run — FAIL**

- [ ] **Step 3: Реализовать** — таблицы `services(key PK, section, name, image_tags, source_repo)`, `published_tasks(service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, link, PRIMARY KEY(service_key, jira_key, commit_sha))`, `sync_cursor(service_key PK, commit_sha, synced_at)`.

- [ ] **Step 4: Run — PASS**

- [ ] **Step 5: Commit** (`git commit -m "feat: sqlite store and dao"`)

---

### Task 7: Движок синхронизации (`sync.ts`)

**Files:**
- Create: `src/server/sync.ts`, `src/server/sync.test.ts`

**Interfaces:**
- Consumes: `GitLabClient` (Task 4), `createJiraClient` (Task 5), `Store` (Task 6), `parseImages`/`decomposeTag` (Task 2), `extractJiraKeys` (Task 3).
- Produces:
  - `discoverServices(gitlab, gitopsProject): Promise<{ section, key, name, imageTags: string[] }[]>` — обходит `external-services` и `dedicated-services` через `getRepositoryTree(recursive)`, отбирает каталоги с `values.yaml.gotmpl`, парсит тэги.
  - `resolveDeployedCommit(gitlab, sourceRepo, tag): Promise<{ kind: "sha" | "semver"; sha: string } | { kind: "latest" | "unknown" } | null>`
  - `collectTasksFromCommits(gitlab, sourceRepo, commits, keyPattern): Promise<{ jiraKey, commitSha, mrIid, deployedAt }[]>`
  - `syncService(gitlab, jira, store, opts: { service, sourceRepo, periodDays, keyPattern }): Promise<{ added: number }>` — полная загрузка при пустом курсоре, инкремент иначе; в конце обогащает Jira (`getIssue`) и пишет задачи в store.

- [ ] **Step 1: Тесты `discoverServices`** — мок gitlab с деревом: каталоги с/без `values.yaml.gotmpl`, section из первого сегмента пути (`external-services/...`, `dedicated-services/...`); другие разделы игнорируются.

- [ ] **Step 2: Тесты `resolveDeployedCommit`** — sha → `{kind:"sha", sha}`; semver → `getTag` → `{kind:"semver", sha: commit.id}`; `latest` → `{kind:"latest"}`; `getTag` 404 → `null`.

- [ ] **Step 3: Тесты `collectTasksFromCommits`** — для merge-коммита (`parent_ids.length > 1`) тянет MR через `getMergeRequestsForCommit` и берёт title+description; для всех берёт `message`; достаёт ключи, `deployedAt = created_at`, ключи дедуплицируются.

- [ ] **Step 4: Тесты `syncService`** — (a) пустой курсор → полный обход от задеплоенного коммита до `since = now - periodDays`, все коммиты обработаны, курсор выставлен; (b) существующий курсор → обрабатываются только коммиты до достижения `last_commit_sha`, старые не дублируются; (c) сервис без sourceRepo → `syncService` не вызывается (это проверяет `refresh`, Task 8); (d) `getIssue` 404 → задача пишется с пустым title/status и ссылкой по ключу.

- [ ] **Step 5: Run — FAIL → реализовать → PASS** (реализация: обход `listCommits` постранично с `perPage=100`, останов по `since` дате или по курсору; `resolveDeployedCommit` по `decomposeTag`.)

- [ ] **Step 6: Commit** (`git commit -m "feat: sync engine (discover, resolve, collect, sync)"`)

---

### Task 8: RPC-контракт и фабрика (`rpcContract.ts`, `server.ts`)

**Files:**
- Modify: `src/server/rpcContract.ts` (заполнить), `server.ts` (realtime + rpc + settings + background), 
- Create: `src/server/server.test.ts`

**Interfaces:**
- Produces (`rpcContract` через `defineRpcContract`, Zod):
  - `refresh`: in `{ section?: string }` → out `{ ok: boolean }` — запускает sync всех смаппленных сервисов, публикует прогресс в `bb.realtime`.
  - `list`: in `{ section?: string, since?: string }` → out `{ sections: { section: string; services: StoredService[] }[] }` (сервисы + задачи объединены на фронте через отдельный вызов или вложены — решить на этапе реализации; контракт фиксирует форму).
  - `listServices`: in `null` → out `{ services: StoredService[] }`.
  - `setMapping`: in `{ serviceKey, sourceRepo }` → out `{ ok }`; `clearMapping`: in `{ serviceKey }` → out `{ ok }`.
  - `searchRepos`: in `{ query }` → out `{ projects: ProjectSummary[] }`.
- Настройки (`bb.settings.define`): `gitlabApiUrl` (default `https://gl-1.2pp.dev/api/v4`), `gitlabToken` (secret), `gitopsProject` (default `india-2.0/infrastructure/devops/kubernetes-india-2-dev`), `jiraBaseUrl`, `jiraToken` (secret), `jiraKeyPattern` (default `(?:IND|IND2)-\d+`), `periodDays` (number, default 90).

- [ ] **Step 1: Тест фабрики (`createFakePluginHost`)** — `callRpc("listServices")` возвращает `[]`; `callRpc("refresh")` возвращает `{ok:true}`; `callRpc("setMapping", {...})` и `listServices` отражают маппинг; `callRpc("searchRepos")` зовёт клиент (stub через заинжектированный клиент). Проверить, что секреты не выходят в `list`/`listServices`.

- [ ] **Step 2: Run — FAIL**

- [ ] **Step 3: Реализовать** — собрать в `server.ts` фабрику: инициализация клиентов из настроек, `bb.storage.database()` + `migrate`, `bb.rpc.register(rpcContract, {...})`, `bb.realtime.publish("progress", ...)` по ходу `refresh`; sync сервисов последовательно, пропуская сервисы без `sourceRepo`.

- [ ] **Step 4: Run — PASS**

- [ ] **Step 5: Commit** (`git commit -m "feat: rpc contract and backend factory"`)

---

### Task 9: Фронтенд — панель, вкладки, refresh, фильтр, маппинг

**Files:**
- Modify: `app.tsx`, `src/app/panel.tsx`
- Create: `src/app/ServicesView.tsx`, `src/app/MappingView.tsx`, `src/app/app.test.tsx`

**Interfaces:**
- Consumes: `useRpc<typeof rpcContract>()`, `useRealtime("progress", ...)`.
- Produces: панель `navPanel` с вкладками «Сервисы» и «Маппинг».

- [ ] **Step 1: Тест рендера (`@get-bb/plugin-sdk/testing/app`)** — `renderSlot(app.navPanels[0], { subPath: "" }, { rpc: { list: ..., listServices: ..., setMapping: ..., searchRepos: ... } })`; assert: заголовок; на вкладке «Сервисы» рендерятся секции и строки сервисов с тэгами и задачами (ключ, ссылка); кнопка «Обновить» вызывает `refresh`; фильтр периода вызывает `list` с `since`.

- [ ] **Step 2: Run — FAIL**

- [ ] **Step 3: Реализовать `ServicesView`** — список секций → сервисы (тэги, «не настроен» если нет sourceRepo), таблица задач; кнопка «Обновить» → `refresh` + подписка `useRealtime("progress")` для индикатора; фильтр даты «с».

- [ ] **Step 4: Реализовать `MappingView`** — таблица сервисов (`listServices`), у каждого поиск исходника через `searchRepos` (autocomplete) и кнопки «Сохранить» (`setMapping`) / «Очистить» (`clearMapping`).

- [ ] **Step 5: Run — PASS**

- [ ] **Step 6: Commit** (`git commit -m "feat: panel UI (services + mapping)"`)

---

### Task 10: Документация, skill, финальная проверка

**Files:**
- Modify: `package.json` (`bb.skills` при необходимости), `skills/gitlab/SKILL.md`
- Create: `README.md`

**Interfaces:** нет новых кода.

- [ ] **Step 1: Написать `skills/gitlab/SKILL.md`** — как пользоваться панелью, что означает «опубликованные» (Вариант A), как задать маппинг, где настройки/токены.

- [ ] **Step 2: Написать `README.md`** — описание, установка, настройка, ограничения v1 (`dev`, два раздела, read-only).

- [ ] **Step 3: Финальная проверка**

Run: `npx vitest run` (все PASS) и `bb plugin build` (build ok). Прогнать live-проверку при необходимости (`bb plugin dev`).

- [ ] **Step 4: Commit** (`git commit -m "docs: plugin skill and readme"`)

---

## Self-Review (сжато)

- **Покрытие спека:** тэги (Task 2), ключи (Task 3), GitLab/Jira доступ (Task 4–5), кэш/инкремент (Task 6–7), RPC (Task 8), UI с кнопкой/фильтром/маппингом (Task 9), read-only и секреты (Task 8), docs (Task 10). Разделы/окружение v1 фиксированы константами в `discoverServices` (Task 7).
- **Review Focus:** 6 пунктов закреплены тестами в Task 2–8 как указано в разделе Review Focus.

