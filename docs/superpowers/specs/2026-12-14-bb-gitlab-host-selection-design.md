# Design: выбор машины-исполнителя запросов (GitLab/Jira)

Дата: 2026-12-14
Статус: на одобрении

## Intent / почему

GitLab (`gl-1.2pp.dev`) и Jira доступны только из внутренней сети (ВПН на рабочей
машине); bb-сервер их не видит. Плагин должен выполнять REST-запросы к GitLab и Jira
с **выбранной пользователем машины bb**, а не из процесса сервера. Токены остаются
на сервере (единственная точка истины) и передаются вместе с запросом на машину.

## Goals / non-goals / anti-goals

- **Goal**: селектор машины в панели; GET-запросы к GitLab и Jira идут с выбранной
  машины; значение по умолчанию — сервер плагина (поведение как сейчас).
- **Non-goals**: не переносить токены/конфиг на машину (пользователь не просил,
  случай A); не раздельные селекторы для GitLab/Jira (v1 — один общий); не мутации
  в GitLab/Jira (плагин read-only, как раньше).
- **Anti-goal**: поломка текущего «сервер по умолчанию», когда машина не выбрана.

## Constraints

- SDK `@get-bb/plugin-sdk` 0.6.216 — host entry `experimental_defineHostEntry` (v1),
  `bb.hosts.experimental_client`, `bb.sdk.hosts.list()` доступны (проверено по типам).
- Все наши клиентские запросы — GET (gitlab.ts и jira.ts), тела запроса нет. Значит
  host entry достаточно GET-прокси.
- Токены (`PRIVATE-TOKEN`, `Authorization: Bearer`) и так уходят в заголовках
  запроса; при проксировании они уходят в host entry в тех же заголовках.

## Approach (единственный разумный)

Host entry как универсальный HTTP-прокси; сервер роутит `fetch` клиентов через него.
Альтернативы отклонены:

- встроенного «fetch с машины X» в SDK нет (`bb.http` ходит с сервера);
- выносить всю логику синка в host entry — лишнее, клиенты уже изолированы за `fetch`;
- раздельные селекторы — не нужны в случае A.

## Контракт host entry

`host.ts` — `experimental_defineHostEntry` с контрактом из одного хэндлера:

```
httpGet: input  { url: string; headers: Record<string,string> }
         output { status: number; body: string }
```

Хэндлер выполняет `fetch(url, { headers })` на машине и возвращает статус и тело
(текст) как есть. Разбор/проверки ошибок остаются на серверной стороне (в
`gitlab.ts`/`jira.ts` логика `res.ok`/`res.status` не меняется).

## Роутинг на сервере

- `selectedHost` — строка хоста, хранится в `bb.storage.kv` (`"host"`); пусто =
  сервер. До первого выбора — сервер.
- `hostClient = bb.hosts.experimental_client({ contract: hostContract })`.
- `buildClients()`: если `selectedHost !== ""`, клиентам передаётся `fetch`-обёртка
  `remoteFetch`, которая на каждый вызов делает
  `hostClient.call("httpGet", { url, headers }, { hostId: selectedHost, timeoutMs })`
  и отдаёт объект `{ ok, status, json(), text() }`, совместимый с текущими клиентами.
  Иначе — нативный `fetch` (как сейчас).
- Клиенты уже создаются на каждый `refresh`/`searchRepos`, так что смена хоста
  подхватывается без перезагрузки; в `setHost` — дополнительно сброс не нужен.

## RPC

```
hosts:   input z.null() → { hosts: [{id,name,connected}], hostId }
setHost: input { hostId } → { hostId }
```

`hosts` берёт список из `bb.sdk.hosts.list()` (активные), `hostId` — текущий выбор.

## Frontend

Селектор `<select>` в шапке панели (`panel.tsx`), хук `useHosts()` (по образцу
`useExecutionHost` в graylog): пункт «Сервер плагина (по умолчанию)» + список машин
(`name`, пометка «не в сети», если `connected: false`). Смена вызывает `setHost`.

## Манифест

В `package.json` → `bb` добавить `"host": "./host.ts"`.

## Тесты

- `host.test.ts`: `httpGet` вызывает fetch с заданными url/headers и возвращает
  status/body.
- `server.test.ts`: (a) при пустом `selectedHost` используется нативный fetch;
  (b) при выбранном хосте `fetch` идёт через `hostClient.call("httpGet", …)` с
  правильным `hostId` и заголовками; (c) RPC `hosts`/`setHost` (список, сохранение
  выбора в kv).
- `app.test.tsx`: селектор рендерится, выбор машины вызывает `setHost`.

## Оставлено строителю

- Точные имена модулей (`src/server/hostContract.ts`, `host.ts`) и сигнатуры фабрик
  для инъекции host client в `createPlugin` (тестируемость).
- `timeoutMs` для host-вызовов (по образцу graylog, разумный максимум для одного
  REST-запроса).
- Обработка ошибки, если выбранная машина недоступна/не в сети — пробросить ошибку
  в UI (как сейчас пробрасывается ошибка синка), не падать молча.