# SDD ledger — plan: docs/superpowers/plans/2026-12-14-bb-gitlab-deploy-plugin.md

## Rulings
- Ruling: не использую bash-скрипты sdd (sdd-workspace/task-start/task-done) — они bash, на этом Windows/WSL окружении ненадёжны; лёг вручную этим файлом — цена: теряю автоматическую выгрузку brief/BASE, но запись прогресса и commit-граф дают ту же восстанавливаемость.
- Ruling: `bb plugin install .` падает с WSL-квёри пути (`/home/bb/C:\Projects\...`); верификацию делаю через `bb plugin build` (проходит) и `npx vitest run`; live-install отложен до реальной проверки UI — цена: не проверяю панель живьём на этом этапе.
- Ruling: свежий standalone-репозиторий (нет remote и pre-existing веток) — коммичу напрямую в `main`, не заводя feature-ветку — цена: нет изоляции от ветки, но здесь не от чего изолироваться.

Task 1: complete (compile via bb plugin build, tests: n/a scaffold)