# SDD ledger — plan: docs/superpowers/plans/2026-12-14-bb-gitlab-deploy-plugin.md

## Rulings
- Ruling: не использую bash-скрипты sdd (sdd-workspace/task-start/task-done) — они bash, на этом Windows/WSL окружении ненадёжны; лёг вручную этим файлом — цена: теряю автоматическую выгрузку brief/BASE, но запись прогресса и commit-граф дают ту же восстанавливаемость.
- Ruling: `bb plugin install .` падает с WSL-квёри пути (`/home/bb/C:\Projects\...`); верификацию делаю через `bb plugin build` (проходит) и `npx vitest run`; live-install отложен до реальной проверки UI — цена: не проверяю панель живьём на этом этапе.
- Ruling: свежий standalone-репозиторий (нет remote и pre-existing веток) — коммичу напрямую в `main`, не заводя feature-ветку — цена: нет изоляции от ветки, но здесь не от чего изолироваться.

Task 1: complete (compile via bb plugin build, tests: n/a scaffold)

## Task status
- Task 1 (скaffold+manifest): done — commit def6c0a
- Task 2 (images.ts): done — commit a0035ce
- Task 3 (keys.ts): done — commit 781373b
- Task 4 (gitlab.ts): done — commit 759a4b5
- Task 5 (jira.ts): done — commit 03dd6bc
- Task 6 (store.ts): done — commit 1d8dcf9
- Task 7 (sync.ts): done — commit e5fdcc0
- Task 8 (rpcContract + server.ts): done — commit 685a086
- Task 9 (frontend): done — commit 51f2a51
- Task 10 (docs/skill): done — commit bb488a2

## Deviations
- RPC `searchRepos` — дополнительный метод (не в плане явно, но нужен UI маппинга для autocomplete); добавлен в контракт.
- `migrate()` — свой `CREATE TABLE IF NOT EXISTS` в store.ts (идемпотентный, протестирован), а не `bb.storage.migrate` append-only; для v1 статичной схемы достаточно.
- `list` возвращает секции с вложенными `services[].tasks` (зафиксировано формой на этапе реализации, как план разрешал «решить на этапе реализации»).

## Verification
- `npx vitest run`: 42 passed (8 файлов).
- `bb plugin build`: ok (dist/ генерируется).

## Outstanding
- Live-проверка панели (`bb plugin install .`) — WSL-path проблема; отложена. (Ruling выше.)