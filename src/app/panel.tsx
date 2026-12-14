import { useState } from "react";
import { ServicesView } from "./ServicesView";
import { MappingView } from "./MappingView";

export type DeployTab = "services" | "mapping";

export function DeployPanel() {
  const [tabId, setTabId] = useState<DeployTab>("services");

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-4xl px-4 pb-4 pt-3 md:px-5 md:pt-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded-md px-3 py-1.5 text-sm font-medium aria-pressed:bg-state-active"
            aria-pressed={tabId === "services"}
            onClick={() => setTabId("services")}
          >
            Сервисы
          </button>
          <button
            type="button"
            className="rounded-md px-3 py-1.5 text-sm font-medium aria-pressed:bg-state-active"
            aria-pressed={tabId === "mapping"}
            onClick={() => setTabId("mapping")}
          >
            Маппинг
          </button>
        </div>

        {tabId === "services" ? <ServicesView /> : <MappingView />}
      </div>
    </div>
  );
}