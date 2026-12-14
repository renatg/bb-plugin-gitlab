import { useState } from "react";

export type DeployTab = "services" | "mapping";

export function DeployPanel() {
  const [tab, setTab] = useState<DeployTab>("services");
  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto box-border w-full max-w-4xl px-4 pb-4 pt-3 md:px-5 md:pt-4">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={tab === "services"}
            onClick={() => setTab("services")}
          >
            Сервисы
          </button>
          <button
            type="button"
            aria-pressed={tab === "mapping"}
            onClick={() => setTab("mapping")}
          >
            Маппинг
          </button>
        </div>
        {tab === "services" ? <div>Сервисы</div> : <div>Маппинг</div>}
      </div>
    </div>
  );
}