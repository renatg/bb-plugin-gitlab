import { useCallback, useEffect, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { RpcContract } from "@/src/server/rpcContract";

export interface HostInfo {
  id: string;
  name: string;
  connected: boolean;
}

export function useHosts() {
  const rpc = useRpc<RpcContract>();
  const [hosts, setHosts] = useState<HostInfo[] | null>(null);
  const [hostId, setHostId] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await rpc.call("hosts", null);
      setHosts(res.hosts);
      setHostId(res.hostId);
    } catch {
      // список машин недоступен — не роняем панель, остаёмся на сервере
    }
  }, [rpc]);

  useEffect(() => {
    void load();
  }, [load]);

  const changeHost = useCallback(
    async (id: string) => {
      setHostId(id);
      try {
        await rpc.call("setHost", { hostId: id });
      } catch {
        // сервер не принял выбор — актуальное значение вернёт load()
      }
      // перезапрашиваем список всегда: подтверждаем выбор и статусы, а при
      // ошибке выше сервер вернёт прежнее значение и сам откатит UI.
      await load();
    },
    [rpc, load],
  );

  return { hosts, hostId, changeHost };
}