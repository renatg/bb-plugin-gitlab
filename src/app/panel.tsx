import { useState } from "react";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { DEFAULT_ENVIRONMENT, ENVIRONMENTS, type Environment } from "@/src/environments";
import { ServicesView } from "./ServicesView";
import { MappingView } from "./MappingView";
import { useHosts } from "./useHosts";

export type DeployTab = "services" | "mapping";

const ENVIRONMENT_KEY = "bb-plugin-gitlab.environment";

function loadEnvironment(): Environment {
  try {
    const saved = localStorage.getItem(ENVIRONMENT_KEY);
    return ENVIRONMENTS.find((item) => item === saved) ?? DEFAULT_ENVIRONMENT;
  } catch {
    return DEFAULT_ENVIRONMENT;
  }
}

export function DeployPanel() {
  const [tabId, setTabId] = useState<DeployTab>("services");
  const [environment, setEnvironment] = useState(loadEnvironment);
  const { hosts, hostId, changeHost } = useHosts();

  function changeEnvironment(value: string) {
    const next = ENVIRONMENTS.find((item) => item === value);
    if (!next) return;
    setEnvironment(next);
    try {
      localStorage.setItem(ENVIRONMENT_KEY, next);
    } catch {
      // Выбор действует до закрытия панели, если хранилище недоступно.
    }
  }

  return (
    <TooltipProvider delayDuration={400} disableHoverableContent>
      <div className="h-full min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto box-border w-full max-w-4xl px-4 pb-4 pt-3 md:px-5 md:pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <Tooltip text="Показать задачи по деплоям сервисов">
              <button
                type="button"
                className="rounded-md px-3 py-1.5 text-sm font-medium aria-pressed:bg-state-active"
                aria-pressed={tabId === "services"}
                onClick={() => setTabId("services")}
              >
                Сервисы
              </button>
            </Tooltip>
            <Tooltip text="Настроить привязку сервисов к репозиториям">
              <button
                type="button"
                className="rounded-md px-3 py-1.5 text-sm font-medium aria-pressed:bg-state-active"
                aria-pressed={tabId === "mapping"}
                onClick={() => setTabId("mapping")}
              >
                Маппинг
              </button>
            </Tooltip>
            <div className="ml-auto flex min-w-0 max-w-full items-center gap-2">
              <select
                aria-label="Окружение"
                className="rounded-md border border-input bg-transparent px-2 py-1.5 text-sm"
                value={environment}
                onChange={(e) => changeEnvironment(e.target.value)}
              >
                {ENVIRONMENTS.map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
              <select
                aria-label="Машина для запросов"
                className="min-w-0 truncate rounded-md border border-input bg-transparent px-2 py-1.5 text-sm"
                value={hostId}
                onChange={(e) => changeHost(e.target.value)}
              >
                <option value="">Сервер плагина (по умолчанию)</option>
                {(hosts ?? []).map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name || h.id}
                    {h.connected ? "" : " (не в сети)"}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {tabId === "services" ? (
            <ServicesView key={environment} environment={environment} />
          ) : (
            <MappingView key={environment} environment={environment} />
          )}
        </div>
      </div>
    </TooltipProvider>
  );
}
