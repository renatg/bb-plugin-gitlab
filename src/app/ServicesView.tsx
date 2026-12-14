import { useCallback, useEffect, useState } from "react";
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

export function ServicesView() {
  const rpc = useRpc<RpcContract>();
  const [sections, setSections] = useState<Sections | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [since, setSince] = useState(loadSince);

  const refetch = useCallback(() => {
    const input = since ? { since } : {};
    rpc
      .call("list", input)
      .then((res) => {
        setSections(res.sections);
        setLastSyncAt(res.lastSyncAt);
        setError(null);
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [rpc, since]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  const refresh = useCallback(async () => {
    setProgress("refresh");
    try {
      await rpc.call("refresh", {});
      refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setProgress(null);
    }
  }, [rpc, refetch]);

  useRealtime("progress", () => {
    // сервер опубликовал прогресс синхронизации — перечитываем список.
    refetch();
  });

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
          disabled={progress !== null}
          aria-busy={progress !== null}
        >
          <Icon name="RefreshCw" className={`size-4 ${progress !== null ? "animate-spin" : ""}`} />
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

      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {sections === null ? (
        <div role="status" className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Загрузка…
        </div>
      ) : sections.length === 0 ? (
        <div role="status" className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Нет сервисов. Нажмите «Обновить», чтобы обнаружить сервисы деплой-проекта.
        </div>
      ) : (
        sections.map((section) => (
          <section key={section.section} className="mt-5">
            <h2 className="text-sm font-semibold text-muted-foreground">{section.section}</h2>
            <div className="mt-2 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
              {section.services.map((svc) => (
                <div key={svc.key} className="px-4 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{svc.name}</span>
                    <div className="flex items-center gap-2">
                      {svc.imageTags.map((tag) => (
                        <code key={tag} className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs">
                          {tag}
                        </code>
                      ))}
                    </div>
                  </div>
                  {svc.sourceRepo === null ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      Исходный репозиторий не настроен ({`${"«Маппинг»"}`})
                    </p>
                  ) : (
                    <div className="mt-2">
                      {svc.tasks.length === 0 ? (
                        <p className="text-xs text-muted-foreground">Задачи не найдены за период.</p>
                      ) : (
                        <ul className="space-y-1">
                          {svc.tasks.map((t) => (
                            <li key={`${t.jiraKey}-${t.commitSha}`} className="text-sm">
                              <a
                                href={t.link}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-primary hover:underline"
                              >
                                {t.jiraKey}
                              </a>
                              <span className="mx-1 text-muted-foreground">—</span>
                              {t.title || t.jiraKey}
                              {t.status ? (
                                <span className="ml-2 rounded bg-secondary px-1.5 py-0.5 text-xs text-muted-foreground">
                                  {t.status}
                                </span>
                              ) : null}
                              {t.createdAt || t.updatedAt ? (
                                <span className="ml-2 text-xs text-muted-foreground">
                                  {t.createdAt ? `создано ${formatDate(t.createdAt)}` : null}
                                  {t.updatedAt ? ` · обновлено ${formatDate(t.updatedAt)}` : null}
                                </span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}