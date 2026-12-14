import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { RpcContract } from "@/src/server/rpcContract";
import type { ServiceDto } from "@/src/server/rpcContract";

export function MappingView() {
  const rpc = useRpc<RpcContract>();
  const [services, setServices] = useState<ServiceDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<{ path_with_namespace: string }[]>([]);
  const [selected, setSelected] = useState<Record<string, string>>({});

  const refetch = useCallback(() => {
    rpc
      .call("listServices")
      .then((res) => {
        setServices(res.services);
        setSelected(
          Object.fromEntries(
            res.services.filter((s) => s.sourceRepo).map((s) => [s.key, s.sourceRepo as string]),
          ),
        );
        setError(null);
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [rpc]);

  useEffect(() => {
    refetch();
  }, [refetch]);

  const search = useCallback(() => {
    if (!query.trim()) {
      setResults([]);
      return;
    }
    rpc
      .call("searchRepos", { query: query.trim() })
      .then((res) => setResults(res.projects))
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)));
  }, [rpc, query]);

  return (
    <div className="mt-4">
      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex items-center gap-2">
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Найти исходный репозиторий…"
          className="rounded-md border border-input bg-transparent px-2 py-1.5 text-sm"
        />
        <Button variant="secondary" onClick={search}>
          Найти
        </Button>
      </div>

      {results.length > 0 ? (
        <ul className="mt-2 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {results.map((p) => (
            <li
              key={p.path_with_namespace}
              className="flex items-center justify-between gap-3 px-4 py-2 text-sm"
            >
              <span className="font-mono text-xs">{p.path_with_namespace}</span>
              <span className="text-xs text-muted-foreground">
                выберите сервис ниже и нажмите «Сохранить»
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {services === null ? (
        <div role="status" className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Загрузка…
        </div>
      ) : services.length === 0 ? (
        <div role="status" className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Сервисы ещё не обнаружены — сначала нажмите «Обновить» на вкладке «Сервисы».
        </div>
      ) : (
        <div className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {services.map((svc) => (
            <div key={svc.key} className="px-4 py-3">
              <div className="text-sm font-medium">{svc.name}</div>
              <div className="mt-1 flex items-center gap-2">
                <input
                  type="text"
                  value={selected[svc.key] ?? ""}
                  onChange={(e) =>
                    setSelected((prev) => ({ ...prev, [svc.key]: e.target.value }))
                  }
                  placeholder="india-2.0/…"
                  className="min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 py-1 font-mono text-xs"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!selected[svc.key]?.trim()}
                  onClick={() =>
                    rpc
                      .call("setMapping", {
                        serviceKey: svc.key,
                        sourceRepo: selected[svc.key]!.trim(),
                      })
                      .then(() => refetch())
                      .catch((cause) =>
                        setError(cause instanceof Error ? cause.message : String(cause)),
                      )
                  }
                >
                  Сохранить
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!svc.sourceRepo}
                  onClick={() =>
                    rpc
                      .call("clearMapping", { serviceKey: svc.key })
                      .then(() => refetch())
                      .catch((cause) =>
                        setError(cause instanceof Error ? cause.message : String(cause)),
                      )
                  }
                >
                  Очистить
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}