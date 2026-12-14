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

  useEffect(() => {
    let cancelled = false;
    rpc
      .call("hosts", null)
      .then((res) => {
        if (cancelled) return;
        setHosts(res.hosts);
        setHostId(res.hostId);
      })
      .catch(() => {
        // список машин недоступен — не роняем панель, остаёмся на сервере
      });
    return () => {
      cancelled = true;
    };
  }, [rpc]);

  const changeHost = useCallback(
    async (id: string) => {
      setHostId(id);
      try {
        await rpc.call("setHost", { hostId: id });
      } catch {
        // сервер вернёт актуальный выбор при следующей загрузке hosts
      }
    },
    [rpc],
  );

  return { hosts, hostId, changeHost };
}