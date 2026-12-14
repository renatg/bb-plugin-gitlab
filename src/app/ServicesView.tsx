import { useCallback, useEffect, useId, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { RpcContract } from "@/src/server/rpcContract";
import type { ServiceWithTasksDto } from "@/src/server/rpcContract";

type Sections = { section: string; services: ServiceWithTasksDto[] }[];

export const SINCE_KEY = "bb-plugin-gitlab.since";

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

function ServicePanel({ service }: { service: ServiceWithTasksDto }) {
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();

  return (
    <div>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((open) => !open)}
        className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-secondary/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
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
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          Задач: {service.tasks.length}
        </span>
      </button>
      <div id={panelId} hidden={!expanded}>
        {expanded && (
          service.sourceRepo === null ? (
            <p className="px-4 pb-3 text-xs text-muted-foreground">
              Исходный репозиторий не настроен («Маппинг»).
            </p>
          ) : service.tasks.length === 0 ? (
            <p className="px-4 pb-3 text-xs text-muted-foreground">Задачи не найдены за период.</p>
          ) : (
            <ul
              role="list"
              aria-label={`Задачи сервиса ${service.name}`}
              className="divide-y divide-border border-t border-border"
            >
              {service.tasks.map((task) => (
                <li key={`${task.jiraKey}-${task.commitSha}`} className="px-4 py-2 pl-8">
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm">
                    <a
                      href={task.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 font-medium text-primary hover:underline"
                    >
                      {task.jiraKey}
                    </a>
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
          )
        )}
      </div>
    </div>
  );
}

export function ServicesView() {
  const rpc = useRpc<RpcContract>();
  const [sections, setSections] = useState<Sections | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [since, setSince] = useState(loadSince);
  const [listVersion, setListVersion] = useState(0);

  const refetch = useCallback(() => setListVersion((version) => version + 1), []);

  useEffect(() => {
    let active = true;
    const input = since ? { since } : {};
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
  }, [rpc, since, listVersion]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      await rpc.call("refresh", {});
    } catch (cause) {
      setRefreshError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      refetch();
      setRefreshing(false);
    }
  }, [rpc, refetch]);

  useRealtime("progress", refetch);

  const onChangeSince = (value: string) => {
    setSince(value);
    try {
      localStorage.setItem(SINCE_KEY, value);
    } catch {
      // нет постоянного хранилища — просто игнорируем.
    }
  };

  const total = sections?.reduce((n, s) => n + s.services.length, 0) ?? 0;

  return (
    <div className="mt-4">
      <div className="flex items-center gap-3">
        <Button
          onClick={() => void refresh()}
          disabled={refreshing}
          aria-busy={refreshing}
        >
          <Icon name="RefreshCw" className={`size-4 ${refreshing ? "animate-spin" : ""}`} />
          Обновить
        </Button>
        <label className="flex items-center gap-2 text-sm text-muted-foreground">
          с
          <input
            type="date"
            value={since}
            onChange={(e) => onChangeSince(e.target.value)}
            aria-label="Дата начала"
            className="rounded-md border border-input bg-transparent px-2 py-1 text-sm"
          />
        </label>
        {total > 0 ? (
          <span className="text-xs text-muted-foreground">{total} сервисов</span>
        ) : null}
        {lastSyncAt ? (
          <span className="text-xs text-muted-foreground">
            Обновлено: {formatDateTime(lastSyncAt)}
          </span>
        ) : null}
      </div>

      {refreshError ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {refreshError}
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
                <ServicePanel key={service.key} service={service} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
