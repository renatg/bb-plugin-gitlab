import { useEffect, useId, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import type { Environment } from "@/src/environments";
import type { ProjectSummaryDto, RpcContract, ServiceDto } from "@/src/server/rpcContract";

function ServiceMapping({ service, environment }: { service: ServiceDto; environment: Environment }) {
  const rpc = useRpc<RpcContract>();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [savedRepo, setSavedRepo] = useState(service.sourceRepo);
  const [repo, setRepo] = useState(service.sourceRepo ?? "");
  const [results, setResults] = useState<ProjectSummaryDto[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchId = useRef(0);
  const query = repo.trim();
  const showSearch = query !== savedRepo;

  function changeRepo(value: string) {
    searchId.current += 1;
    setRepo(value);
    setResults(null);
    setSearching(false);
    setError(null);
  }

  async function search() {
    if (!showSearch || !query || searching || saving) return;
    const id = ++searchId.current;
    setSearching(true);
    setResults(null);
    setError(null);
    try {
      const { projects } = await rpc.call("searchRepos", { query });
      if (searchId.current === id) setResults(projects);
    } catch (cause) {
      if (searchId.current === id) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      if (searchId.current === id) setSearching(false);
    }
  }

  async function save(sourceRepo: string | null) {
    setSaving(true);
    setResults(null);
    setError(null);
    try {
      if (sourceRepo === null) {
        await rpc.call("clearMapping", { environment, serviceKey: service.key });
      } else {
        await rpc.call("setMapping", { environment, serviceKey: service.key, sourceRepo });
      }
      setSavedRepo(sourceRepo);
      setRepo(sourceRepo ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      className="px-4 py-3"
      aria-labelledby={`${inputId}-label`}
      onSubmit={(event) => {
        event.preventDefault();
        void search();
      }}
    >
      <label id={`${inputId}-label`} htmlFor={inputId} className="text-sm font-medium">
        {service.name}
      </label>
      <div className="mt-1 flex items-center gap-2">
        <input
          id={inputId}
          ref={inputRef}
          type="text"
          value={repo}
          disabled={saving}
          onChange={(event) => changeRepo(event.target.value)}
          placeholder="Название или путь репозитория"
          className="min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 py-1 font-mono text-xs"
        />
        {showSearch && (
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            className="w-24 shrink-0 aria-busy:disabled:opacity-100"
            disabled={!query || searching || saving}
            aria-busy={searching}
            hint="Найти репозиторий в GitLab"
          >
            {searching && (
              <span
                aria-hidden="true"
                className="size-3.5 shrink-0 rounded-full border-2 border-current border-r-transparent motion-safe:animate-spin"
              />
            )}
            {searching ? "Поиск…" : "Найти"}
          </Button>
        )}
      </div>

      <span role="status" className="sr-only">{searching ? "Поиск репозиториев…" : ""}</span>
      {error && <p role="alert" className="mt-2 break-words text-xs text-destructive">{error}</p>}
      {results?.length === 0 && (
        <p role="status" className="mt-2 text-xs text-muted-foreground">Репозитории не найдены.</p>
      )}
      {results && results.length > 0 && (
        <ul
          role="list"
          aria-label="Найденные репозитории"
          className="mt-2 max-h-52 divide-y divide-border overflow-auto rounded-md border border-border"
        >
          {results.map((project) => (
            <li key={project.id}>
              <Tooltip text="Выбрать этот репозиторий">
                <button
                  type="button"
                  onClick={() => {
                    changeRepo(project.path_with_namespace);
                    inputRef.current?.focus();
                  }}
                  className="w-full break-all px-2 py-2 text-left font-mono text-xs hover:bg-secondary focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                >
                  {project.path_with_namespace}
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          hint="Сохранить привязку для всех окружений"
          disabled={!query || query === savedRepo || searching || saving}
          onClick={() => void save(query)}
        >
          Сохранить
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          hint="Удалить привязку во всех окружениях"
          disabled={savedRepo === null || searching || saving}
          onClick={() => void save(null)}
        >
          Очистить
        </Button>
      </div>
    </form>
  );
}

export function MappingView({ environment }: { environment: Environment }) {
  const rpc = useRpc<RpcContract>();
  const [services, setServices] = useState<ServiceDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    rpc
      .call("listServices", { environment })
      .then((res) => {
        if (!active) return;
        setServices(res.services);
        setError(null);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      active = false;
    };
  }, [rpc, environment]);

  return (
    <div className="mt-4">
      {error ? (
        <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>
      ) : services === null ? (
        <div role="status" className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Загрузка…
        </div>
      ) : services.length === 0 ? (
        <div role="status" className="mt-4 rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Сервисы ещё не обнаружены — сначала нажмите «Обновить» на вкладке «Сервисы».
        </div>
      ) : (
        <div className="mt-4 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {services.map((service) => <ServiceMapping key={service.key} service={service} environment={environment} />)}
        </div>
      )}
    </div>
  );
}
