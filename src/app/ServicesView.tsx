import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import type { Environment } from "@/src/environments";
import type { RpcContract, ServiceWithTasksDto, TaskDetailsDto, TaskDto } from "@/src/server/rpcContract";

type Sections = { section: string; services: ServiceWithTasksDto[] }[];
type ServiceAction =
  | { kind: "refresh"; serviceKey?: string }
  | { kind: "clearTasks"; serviceKey: string };

export const SINCE_KEY = "bb-plugin-gitlab.since";

function RefreshIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={spinning ? "size-4 shrink-0 motion-safe:animate-spin" : "size-4 shrink-0"}
    >
      <path d="M20 12a8 8 0 1 0-2.34 5.66M20 7v5h-5" />
    </svg>
  );
}

function formatDate(iso: string): string {
  if (!iso) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : iso;
}

function formatDateTime(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function loadSince(): string {
  try {
    return localStorage.getItem(SINCE_KEY) ?? "";
  } catch {
    return "";
  }
}

function TaskList({ label, tasks }: { label: string; tasks: TaskDetailsDto[] }) {
  return (
    <ul role="list" aria-label={label} className="divide-y divide-border">
      {tasks.map((task) => (
        <li key={`${task.jiraKey}-${task.commitSha}`} className="px-4 py-2 pl-8">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
            {task.link ? (
              <a
                href={task.link}
                target="_blank"
                rel="noopener noreferrer"
                className="shrink-0 font-medium text-primary hover:underline"
              >
                {task.jiraKey ?? task.commitSha.slice(0, 8)}
              </a>
            ) : (
              <code className="shrink-0 font-mono">{task.commitSha.slice(0, 8)}</code>
            )}
            {task.title && <span className="min-w-0 break-words">{task.title}</span>}
            {task.status && (
              <span className="rounded bg-secondary px-1.5 py-0.5 text-xs text-muted-foreground">
                {task.status}
              </span>
            )}
          </div>
          {(task.createdAt || task.updatedAt) && (
            <div className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              {task.createdAt && <span>создано {formatDate(task.createdAt)}</span>}
              {task.updatedAt && <span>обновлено {formatDate(task.updatedAt)}</span>}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function ServiceChanges({ service }: { service: ServiceWithTasksDto }) {
  const groups = new Map<string, { deployment: TaskDto["deployment"]; tasks: TaskDto[] }>();
  for (const task of service.tasks) {
    const id = task.deployment?.id ?? "";
    let group = groups.get(id);
    if (!group) {
      group = { deployment: task.deployment, tasks: [] };
      groups.set(id, group);
    }
    group.tasks.push(task);
  }

  return (
    <div className="divide-y divide-border border-t border-border">
      {service.pendingTasks.length > 0 && (
        <section>
          <h3 className="bg-secondary/40 px-4 py-2 text-sm font-medium">Ещё не задеплоены</h3>
          <TaskList label={`Ещё не задеплоены в сервисе ${service.name}`} tasks={service.pendingTasks} />
        </section>
      )}
      {[...groups].map(([id, { deployment, tasks }]) => (
        <section key={id}>
          <h3 className="flex flex-wrap items-baseline gap-x-3 bg-secondary/40 px-4 py-2 text-sm font-medium">
            {deployment ? (
              <>
                <code className="break-all font-mono">{deployment.imageTag}</code>
                <time dateTime={deployment.deployedAt} className="text-xs font-normal text-muted-foreground">
                  {formatDateTime(deployment.deployedAt)}
                </time>
              </>
            ) : "Версия деплоя неизвестна"}
          </h3>
          <TaskList
            label={deployment ? `Задачи версии ${deployment.imageTag}` : `Задачи сервиса ${service.name}`}
            tasks={tasks}
          />
        </section>
      ))}
    </div>
  );
}

interface ServicePanelProps {
  service: ServiceWithTasksDto;
  refreshing: boolean;
  clearing: boolean;
  actionsDisabled: boolean;
  actionError?: string;
  onRefresh: () => void;
  onClear: () => void;
}

function ServicePanel({
  service, refreshing, clearing, actionsDisabled, actionError, onRefresh, onClear,
}: ServicePanelProps) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();

  return (
    <div>
      <div className="flex items-center">
        <Tooltip text={expanded ? "Свернуть список изменений" : "Развернуть список изменений"}>
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setExpanded((open) => !open)}
            className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-4 pr-2 text-left hover:bg-secondary/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          >
            <span
              aria-hidden="true"
              className={`size-1.5 shrink-0 border-r border-t border-current text-muted-foreground ${expanded ? "rotate-[135deg]" : "rotate-45"}`}
            />
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="min-w-0 break-words text-sm font-medium">{service.name}</span>
              {service.imageTags.map((tag) => (
                <code key={tag} className="min-w-0 break-all rounded bg-secondary px-1.5 py-0.5 font-mono text-xs">
                  {tag}
                </code>
              ))}
              <span className="basis-full text-xs text-muted-foreground">
                {service.lastDeployedAt ? (
                  <>Обновлён <time dateTime={service.lastDeployedAt}>{formatDateTime(service.lastDeployedAt)}</time></>
                ) : "Дата обновления неизвестна"}
              </span>
              <span className="basis-full text-xs text-muted-foreground">
                Актуализировано{" "}
                {service.lastRefreshedAt ? (
                  <time dateTime={service.lastRefreshedAt}>{formatDateTime(service.lastRefreshedAt)}</time>
                ) : "—"}
              </span>
            </span>
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
              Задач: {service.tasks.length + service.pendingTasks.length}
            </span>
          </button>
        </Tooltip>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="w-8 shrink-0 px-0"
          aria-label={`Обновить ${service.name}`}
          hint="Найти задачи последнего деплоя и задачи, ожидающие деплоя"
          aria-busy={refreshing}
          disabled={actionsDisabled}
          onClick={onRefresh}
        >
          <RefreshIcon spinning={refreshing} />
        </Button>
        <Dialog>
          <DialogTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="mr-2 w-8 shrink-0 px-0"
              aria-label={`Очистить задачи ${service.name}`}
              hint="Очистить найденные задачи"
              aria-busy={clearing}
              disabled={actionsDisabled}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-4"
              >
                <path d="M4 7h16m-14 0 1 13h10l1-13M9 7V4h6v3m-5 4v5m4-5v5" />
              </svg>
            </Button>
          </DialogTrigger>
          <DialogContent hideCloseButton className="max-w-sm">
            <DialogHeader>
              <DialogTitle>Очистить задачи сервиса?</DialogTitle>
              <DialogDescription>
                Найденные задачи сервиса «{service.name}» будут удалены из кэша. При следующем обновлении поиск запустится заново.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild>
                <Button type="button" variant="secondary" hint="Закрыть окно подтверждения">Отмена</Button>
              </DialogClose>
              <DialogClose asChild>
                <Button
                  type="button"
                  variant="destructive"
                  hint="Удалить задачи сервиса из кэша"
                  disabled={actionsDisabled}
                  onClick={onClear}
                >
                  Очистить
                </Button>
              </DialogClose>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      {actionError && (
        <p role="alert" className="px-4 pb-2 text-xs text-destructive">{actionError}</p>
      )}
      <div id={panelId} hidden={!expanded}>
        {expanded && (
          service.sourceRepo === null ? (
            <p className="px-4 pb-3 text-xs text-muted-foreground">
              Исходный репозиторий не настроен («Маппинг»).
            </p>
          ) : service.tasks.length === 0 && service.pendingTasks.length === 0 ? (
            <p className="px-4 pb-3 text-xs text-muted-foreground">Задачи не найдены за период.</p>
          ) : (
            <ServiceChanges service={service} />
          )
        )}
      </div>
    </div>
  );
}

export function ServicesView({ environment }: { environment: Environment }) {
  const rpc = useRpc<RpcContract>();
  const [sections, setSections] = useState<Sections | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [actionErrors, setActionErrors] = useState<Record<string, string>>({});
  const [pendingAction, setPendingAction] = useState<ServiceAction | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [since, setSince] = useState(loadSince);
  const sinceInput = useRef<HTMLInputElement>(null);
  const [listVersion, setListVersion] = useState(0);

  const refetch = useCallback(() => setListVersion((version) => version + 1), []);

  useEffect(() => {
    let active = true;
    const input = { environment, ...(since && { since }) };
    rpc
      .call("list", input)
      .then((res) => {
        if (!active) return;
        setSections(res.sections);
        setLastSyncAt(res.lastSyncAt);
        setListError(null);
      })
      .catch((cause) => {
        if (active) setListError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      active = false;
    };
  }, [rpc, environment, since, listVersion]);

  const runAction = useCallback(async (action: ServiceAction) => {
    const errorKey = action.serviceKey ?? "";
    setPendingAction(action);
    setActionErrors((errors) => ({ ...errors, [errorKey]: "" }));
    try {
      if (action.kind === "clearTasks") {
        await rpc.call("clearTasks", { environment, serviceKey: action.serviceKey });
      } else {
        await rpc.call("refresh", { environment, ...(action.serviceKey && { serviceKey: action.serviceKey }) });
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setActionErrors((errors) => ({ ...errors, [errorKey]: message }));
    } finally {
      refetch();
      setPendingAction(null);
    }
  }, [rpc, environment, refetch]);

  useRealtime("progress", (payload) => {
    if (payload && typeof payload === "object" && "environment" in payload && payload.environment === environment) {
      refetch();
    }
  });

  const onChangeSince = (value: string) => {
    setSince(value);
    try {
      if (value) {
        localStorage.setItem(SINCE_KEY, value);
      } else {
        localStorage.removeItem(SINCE_KEY);
      }
    } catch {
      // нет постоянного хранилища — просто игнорируем.
    }
  };

  const total = sections?.reduce((n, s) => n + s.services.length, 0) ?? 0;
  const refreshingAll = pendingAction?.kind === "refresh" && pendingAction.serviceKey === undefined;

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={() => void runAction({ kind: "refresh" })}
          disabled={pendingAction !== null}
          aria-busy={refreshingAll}
          hint="Обновить все сервисы"
        >
          <RefreshIcon spinning={refreshingAll} />
          Обновить
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-sm text-muted-foreground">
            {since ? "С" : "За весь период"}
            <input
              ref={sinceInput}
              type="date"
              value={since}
              onChange={(e) => onChangeSince(e.target.value)}
              aria-label="Дата начала"
              className="rounded-md border border-input bg-transparent px-2 py-1 text-sm"
            />
          </label>
          {since && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              hint="Показать задачи за весь период"
              onClick={() => {
                onChangeSince("");
                sinceInput.current?.focus();
              }}
            >
              Сбросить дату
            </Button>
          )}
        </div>
        {total > 0 ? (
          <span className="text-xs text-muted-foreground">{total} сервисов</span>
        ) : null}
        {lastSyncAt ? (
          <span className="text-xs text-muted-foreground">
            Обновлено: {formatDateTime(lastSyncAt)}
          </span>
        ) : null}
      </div>

      {actionErrors[""] ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {actionErrors[""]}
        </p>
      ) : null}
      {listError ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {listError}
        </p>
      ) : null}

      {sections === null && !listError ? (
        <div role="status" className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Загрузка…
        </div>
      ) : sections?.length === 0 ? (
        <div role="status" className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Нет сервисов. Нажмите «Обновить», чтобы обнаружить сервисы деплой-проекта.
        </div>
      ) : (
        sections?.map((section) => (
          <section key={section.section} className="mt-5">
            <h2 className="text-sm font-semibold text-muted-foreground">{section.section}</h2>
            <div className="mt-2 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
              {section.services.map((service) => (
                <ServicePanel
                  key={service.key}
                  service={service}
                  refreshing={pendingAction?.kind === "refresh" && pendingAction.serviceKey === service.key}
                  clearing={pendingAction?.kind === "clearTasks" && pendingAction.serviceKey === service.key}
                  actionsDisabled={pendingAction !== null}
                  actionError={actionErrors[service.key]}
                  onRefresh={() => void runAction({ kind: "refresh", serviceKey: service.key })}
                  onClear={() => void runAction({ kind: "clearTasks", serviceKey: service.key })}
                />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
