# bb-plugin-gitlab

BB-плагин, который по сервисам деплой-проекта
`india-2.0/infrastructure/devops/kubernetes-india-2-dev` показывает актуальный
тэг/хэш образа и накопленную историю «опубликованных» Jira-задач (заголовок,
статус, ссылка).

## Возможности

- Панель **Deploy** в сайдбаре bb с двумя вкладками:
  - **Сервисы** — обнаружение сервисов (разделы `external-services` и
    `dedicated-services`, окружение `dev`), тэги образов, список задач с
    ссылками на Jira, кнопка «Обновить» и фильтр периода.
  - **Маппинг** — настройка связи «сервис → исходный репозиторий» через
    поиск в GitLab.
- Только чтение: плагин не изменяет данные в GitLab и Jira.
- Кэш в SQLite (`bb.storage.database()`), инкрементальная синхронизация.

## Установка

```
npm install
bb plugin install .
```

После правок: `bb plugin dev` (автопересборка) или `bb plugin build` +
`bb plugin reload gitlab`.

## Настройка

Настройки — в Settings → Installed plugins → Deploy, или через
`bb plugin config gitlab`. Требуются токены GitLab и Jira (секреты хранятся
только сервером):

- `gitlabApiUrl` (по умолчанию `https://gl-1.2pp.dev/api/v4`)
- `gitlabToken` (secret)
- `gitopsProject` (по умолчанию `india-2.0/infrastructure/devops/kubernetes-india-2-dev`)
- `jiraBaseUrl`
- `jiraToken` (secret)
- `jiraKeyPattern` (по умолчанию `(?:IND|IND2)-\d+`)
- `periodDays` (по умолчанию 90)

## Ограничения v1

- Только окружение `dev`, разделы `external-services` и `dedicated-services`.
- Репозиторий источника не резолвится автоматически — задаётся вручную на
  вкладке «Маппинг».
- Тэг `latest`/`...-latest` показывается как есть, задачи по нему не считаются.

## Разработка

```
npm test            # Vitest (backend + frontend)
bb plugin build     # сборка dist/
```