# План реализации: полировка панели «Deploy» + исправление интеграции с Jira

Spec: `docs/superpowers/specs/2026-12-14-deploy-panel-polish-design.md`
Дата: 2026-12-14

## Контекст для исполнителя

bb-плагин `bb-plugin-gitlab` (панель «Deploy»). Бэкенд (`server.ts`) ходит в Jira/GitLab
REST, кэширует в SQLite (`bb.storage.database()`), отдаёт фронту через `bb.rpc`
(`defineRpcContract`). Фронт (`app.tsx` → `src/app/panel.tsx` → `ServicesView.tsx`) —
вкладки «Сервисы» и «Маппинг».

**Входные файлы у корня репозитория**: `server.ts`, `app.tsx` (НЕ в `src/`).

**Причина бага с пустыми заголовками**: `jira.ts` ходил на `/rest/api/3/`
(Cloud-API). У пользователя self-hosted Jira `https://jira.2pp.dev`, работает только
`/rest/api/2/`. Подтверждено: `https://jira.2pp.dev/rest/api/2/myself` OK.

Тесты — Vitest. Запуск: `npm test`. Сборка: `npm run build`. Форматирование:
CSharpier в конце (см. глобальные инструкции). Коммиты частые, после каждой задачи.

## Схема текущего потока данных (кратко)

- `syncService` (src/server/sync.ts) резолвит задеплоенный коммит, обходит новые
  коммиты, собирает Jira-ключи, обогащает `jira.getIssue`, пишет `store.upsertTasks`
  (задачи с полями `title/status/link`), двигает `sync_cursor`.
- `list` RPC (server.ts) читает `store.listTasks`, маппит в DTO со `link`.
- `ServicesView.tsx` рендерит `{t.jiraKey} — {t.title || t.jiraKey}`.

## Изменения (каждое — отдельная задача + тест)

---

### Задача 1. Jira-клиент: версия API + поля created/updated

**Файл:** `src/server/types.ts`

Изменить `JiraIssue`:

```ts
export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}
```

(удалить `url`).

**Файл:** `src/server/jira.ts`

```ts
export interface JiraClientOptions {
  baseUrl: string;
  token: string;
  apiVersion?: string; // default "2"
  fetch?: typeof fetch;
}
```

`createJiraClient`:
- `const apiVersion = opts.apiVersion ?? "2";`
- URL: `` `${baseUrl}/rest/api/${apiVersion}/issue/${encodeURIComponent(key)}?fields=summary,status,created,updated` ``
- `getIssue` возвращает:
  ```ts
  {
    key: body.key,
    summary: body.fields?.summary ?? "",
    status: body.fields?.status?.name ?? "",
    createdAt: body.fields?.created ?? "",
    updatedAt: body.fields?.updated ?? "",
  }
  ```
- убрать сборку `url`.
- тип парсинга `fields` расширить: `fields: { summary?: string; status?: { name?: string }; created?: string; updated?: string }`.

**Тест (`src/server/jira.test.ts`)** — обновить существующие:

1. `getIssue` (mock отвечает JSON с `created`/`updated`) → expect без `url`, с
   `createdAt`/`updatedAt`. Дополнительно assert, что в fetch-url входит `/rest/api/2/` и
   `fields=summary,status,created,updated`.
2. `404 → null` — без изменений.
3. `Authorization: Bearer` — без изменений.
4. **Новый тест**: `apiVersion: "3"` передан явно → fetch-url содержит `/rest/api/3/`.

---

### Задача 2. Тип задачи: убрать link, добавить created/updated

**Файл:** `src/server/types.ts` — `PublishedTask`:

```ts
export interface PublishedTask {
  serviceKey: string;
  jiraKey: string;
  title: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  commitSha: string;
  mrIid: number | null;
  deployedAt: string;
}
```

(удалить `link`).

---

### Задача 3. Хранилище: новые колонки + upsert вместо INSERT OR IGNORE

**Файл:** `src/server/store.ts`

1. В `migrate` — в `CREATE TABLE IF NOT EXISTS published_tasks` добавить две колонки:
   ```sql
   created_at TEXT NOT NULL DEFAULT '',
   updated_at TEXT NOT NULL DEFAULT '',
   ```
   (колонку `link` оставить как есть — не дропаем, чтобы не ломать существующие БД).

2. Append-only миграция для существующих БД (где таблица уже без новых колонок).
   Добавить helper:
   ```ts
   function hasColumn(db: Database.Database, table: string, column: string): boolean {
     const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
     return cols.some((c) => c.name === column);
   }
   ```
   После `db.exec(...)` (тела `migrate`) добавить guarded `ALTER TABLE`:
   ```ts
   if (!hasColumn(db, "published_tasks", "created_at"))
     db.exec(`ALTER TABLE published_tasks ADD COLUMN created_at TEXT NOT NULL DEFAULT ''`);
   if (!hasColumn(db, "published_tasks", "updated_at"))
     db.exec(`ALTER TABLE published_tasks ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''`);
   ```

3. `TaskRow`: убрать `link`, добавить `created_at: string; updated_at: string;`.

4. `upsertTaskStmt` — заменить `INSERT OR IGNORE` на upsert по PK (чтобы повторная
   запись переобогащала устаревшие строки — это и есть «починка старых данных»):
   ```sql
   INSERT INTO published_tasks
     (service_key, jira_key, commit_sha, mr_iid, deployed_at, title, status, created_at, updated_at)
   VALUES
     (@serviceKey, @jiraKey, @commitSha, @mrIid, @deployedAt, @title, @status, @createdAt, @updatedAt)
   ON CONFLICT(service_key, jira_key, commit_sha) DO UPDATE SET
     title = excluded.title,
     status = excluded.status,
     created_at = excluded.created_at,
     updated_at = excluded.updated_at
   ```
   (убрать `link` из списка колонок — колонка в БД остаётся с `DEFAULT ''`).

5. `listTasksStmt` (обе ветки) — в `SELECT` заменить `link` на `created_at, updated_at`.

6. `toTask` — убрать `link`, добавить `createdAt: row.created_at, updatedAt: row.updated_at`.

**Тесты (`src/server/store.test.ts`)**:

1. Обновить существующий round-trip задач (если есть) на поля `createdAt/updatedAt`.
2. **Новый тест**: upsert переобогащает — записать задачу с `title: ""`, затем снова
   `upsertTasks` той же задачи с `title: "Fixed"` → `listTasks` возвращает `title: "Fixed"`.
3. **Новый тест миграции**: создать БД, вручную `CREATE TABLE published_tasks` без
   новых колонок + строку, вызвать `migrate` → колонки появились, старые данные на месте
   (`created_at = ''`).

---

### Задача 4. sync: less ссылок, created/updated, переобогащение

**Файл:** `src/server/sync.ts`

1. `SyncOpts` — убрать `jiraBaseUrl: string;`.

2. В `syncService`, в цикле обогащения — вместо `link: ...` писать:
   ```ts
   title: issue?.summary ?? "",
   status: issue?.status ?? "",
   createdAt: issue?.createdAt ?? "",
   updatedAt: issue?.updatedAt ?? "",
   ```
   (убрать строчку `link: issue?.url ?? ...`).

3. Новая экспортируемая функция переобогащения задач с пустым заголовком:
   ```ts
   export async function enrichMissingTitles(
     jira: JiraClient,
     store: Store,
     serviceKey: string,
   ): Promise<{ enriched: number }> {
     const missing = store.listTasks(serviceKey).filter((t) => t.title === "");
     for (const t of missing) {
       const issue = await jira.getIssue(t.jiraKey);
       store.upsertTasks([{
         ...t,
         title: issue?.summary ?? "",
         status: issue?.status ?? "",
         createdAt: issue?.createdAt ?? t.createdAt,
         updatedAt: issue?.updatedAt ?? t.updatedAt,
       }]);
     }
     return { enriched: missing.length };
   }
   ```

**Тесты (`src/server/sync.test.ts`)**:

1. Обновить mock `jira.getIssue` (убрать `url`, добавить `createdAt/updatedAt`).
2. Обновить тест «getIssue 404 → задача пишется с пустыми title/status и ссылкой» →
   теперь без ссылки, с пустыми `createdAt/updatedAt`.
3. Убрать `jiraBaseUrl` из всех вызовов `syncService` в тестах.
4. **Новый тест** `enrichMissingTitles`: store с задачами (одна `title:""`, одна
   заполненная) → только пустая переобогащается (повторный `getIssue`), возвращает
   `{ enriched: 1 }`.

---

### Задача 5. RPC-контракт: created/updated + lastSyncAt

**Файл:** `src/server/rpcContract.ts`

1. `taskSchema` — добавить `createdAt: z.string()`, `updatedAt: z.string()`;
   `link` оставить (заполняется в `list` динамически).

2. `list` output — добавить `lastSyncAt: z.string().nullable()`:
   ```ts
   output: z.object({
     sections: z.array(...),
     lastSyncAt: z.string().nullable(),
   }),
   ```

---

### Задача 6. server.ts: настройки, версия API, link на лету, lastSyncAt, переобогащение

**Файл:** `server.ts`

1. `Settings` — добавить `jiraApiVersion: string;`.

2. `bb.settings.define`:
   - `jiraBaseUrl.default` → `"https://jira.2pp.dev"`.
   - добавить `jiraApiVersion: { type: "string", label: "Jira API version", default: "2" }`.

3. `ClientFactories.createJira` opts — добавить `apiVersion?: string;`.

4. `buildClients` — передать в `createJira` `apiVersion: s.jiraApiVersion`.

5. Новая константа `const LAST_SYNC_KEY = "lastSyncAt";`.

6. `syncService` вызов в `refresh` — убрать `jiraBaseUrl` из opts.

7. В `refresh`, после цикла по сервисам (после `for`), добавить переобогащение и
   запись `lastSyncAt`:
   ```ts
   for (const svc of services) {
     if (!svc.sourceRepo) continue;
     try {
       await enrichMissingTitles(jira, store, svc.key);
     } catch (err) {
       bb.log.error(`enrich failed for ${svc.key}: ${(err as Error).message}`);
     }
   }
   await bb.storage.kv.set(LAST_SYNC_KEY, new Date().toISOString());
   ```
   (импортировать `enrichMissingTitles` из `./src/server/sync`).

8. `list` handler — сделать `async`, читать `currentSettings()` для `jiraBaseUrl`,
   строить link на лету и добавлять `lastSyncAt`:
   ```ts
   async list({ section, since }) {
     const s = await currentSettings();
     const browse = s.jiraBaseUrl.replace(/\/+$/, "");
     ...
     tasks: store.listTasks(svc.key, since).map((t) => ({
       serviceKey: t.serviceKey,
       jiraKey: t.jiraKey,
       title: t.title,
       status: t.status,
       link: `${browse}/browse/${t.jiraKey}`,
       createdAt: t.createdAt,
       updatedAt: t.updatedAt,
       commitSha: t.commitSha,
       mrIid: t.mrIid,
       deployedAt: t.deployedAt,
     })),
     ...
     return { sections: ..., lastSyncAt: (await bb.storage.kv.get<string>(LAST_SYNC_KEY)) ?? null };
   }
   ```

**Тесты (`src/server/server.test.ts`)**:

1. `SETTINGS` — добавить `jiraApiVersion: "2"`, `jiraKeyPattern`, `periodDays`,
   `jiraBaseUrl: "https://jira.2pp.dev"`.
2. **Новый тест**: `list` возвращает `lastSyncAt: null` до refresh, и после `refresh`
   `lastSyncAt` не null (строка ISO).
3. **Новый тест**: задача в БД → `list` возвращает `link` построенный из текущего
   `jiraBaseUrl` (`https://jira.2pp.dev/browse/IND2-1`), даже без сохранённого `link`.
4. Обновить существующие тесты, если ссылаются на `link`/старые поля.

---

### Задача 7. Фронт ServicesView: спиннер, target, даты, lastSyncAt, since

**Файл:** `src/app/ServicesView.tsx`

1. Спиннер на «Обновить»: кнопка уже имеет `disabled={progress !== null}`. Добавить
   `aria-busy={progress !== null}` и, когда идёт refresh, значок крутится:
   ```tsx
   <Icon name="RefreshCw" className={`size-4 ${progress !== null ? "animate-spin" : ""}`} />
   ```

2. Ссылка в новой вкладке:
   ```tsx
   <a href={t.link} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
     {t.jiraKey}
   </a>
   ```

3. Доп. поля задачи (дата создания, обновления, статус). Формат дат — читаемый
   локальный (`new Date(t.createdAt).toLocaleDateString("ru-RU")`), пустые не
   показываем. Порядок: `JIRAKEY — title [status]`, ниже строкой `создано X · обновлено Y`.
   (точную разметку выбрать на своё усмотрение, консистентно с текущим `text-xs text-muted-foreground`.)

4. Глобальная дата «Обновлено: …» в шапке (рядом с кнопкой «Обновить»/счётчиком),
   из `lastSyncAt` (пустое → не показывать). Формат `toLocaleString("ru-RU")`.

5. `since` сохраняется в localStorage:
   ```ts
   const SINCE_KEY = "bb-plugin-gitlab.since";
   const [since, setSince] = useState(() => {
     try { return localStorage.getItem(SINCE_KEY) ?? ""; } catch { return ""; }
   });
   ```
   в `onChange` дата-инпута — `setSince(v)` + `localStorage.setItem(SINCE_KEY, v)`.
   (обернуть localStorage в try/catch — в некешируемых окружениях не кидать.)

6. `refetch` теперь читает и `lastSyncAt`:
   ```ts
   .then((res) => { setSections(res.sections); setLastSyncAt(res.lastSyncAt); setError(null); })
   ```
   и добавить `const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);`.

**Тесты (`src/app/app.test.tsx`)**:

1. Обновить фикстуру `listResult`: убрать из task `link`-зависимость не нужна — наоборот,
   добавить `createdAt`, `updatedAt`; `list` возвращает `{ sections, lastSyncAt }`.
2. **Обновить** тест рендера: `link.getAttribute("target") === "_blank"` и
   `rel === "noopener noreferrer"`.
3. **Новый тест**: в строке задачи видны `создано`/`обновлено`/статус.
4. **Новый тест**: `lastSyncAt` из ответа → в шапке «Обновлено: …».
5. **Новый тест**: дата-инпут сохраняет в `localStorage` (после `fireEvent.change`
   `localStorage.getItem(SINCE_KEY)` равен значению).

---

### Задача 8. Иконка UploadCloud

**Файлы:** `package.json` (блок `bb.branding.icon`) и `app.tsx` (`icon: "UploadCloud"`).

Заменить оба `"Rocket"` → `"UploadCloud"`.

---

## Порядок и коммиты

TDD: тест → impl → проверить `npm test` → коммит. Порядок задач 1→8 (зависимости
сверху вниз по типам/хранилищу/RPC/серверу/фронту). Коммиты по одной задаче
(или логическим парам) с описанием на русском.

После всех задач: `npm test` (все зелёные), `npm run build`, CSharpier, финальное
само-ревью (`verification-before-completion`), затем push (`finishing-a-development-branch`).

**Не делать**: `git commit --amend`, изменение версии в коде/CI (за CI делает CI).