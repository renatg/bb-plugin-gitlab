import { useState } from "react";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { ServicesView } from "./ServicesView";
import { MappingView } from "./MappingView";
import { useHosts } from "./useHosts";

export type DeployTab = "services" | "mapping";

export function DeployPanel() {
  const [tabId, setTabId] = useState<DeployTab>("services");
  const { hosts, hostId, changeHost } = useHosts();

  return (
    <TooltipProvider delayDuration={400} disableHoverableContent>
      <div className="h-full min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto box-border w-full max-w-4xl px-4 pb-4 pt-3 md:px-5 md:pt-4">
          <div className="flex items-center gap-2">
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
            <select
              aria-label="Машина для запросов"
              className="ml-auto rounded-md border border-input bg-transparent px-2 py-1.5 text-sm"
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

          {tabId === "services" ? <ServicesView /> : <MappingView />}
        </div>
      </div>
    </TooltipProvider>
  );
}
