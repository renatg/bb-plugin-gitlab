import type { ExperimentalHostClient } from "@get-bb/plugin-sdk";
import type { hostContract } from "./hostContract";

type HostClient = ExperimentalHostClient<typeof hostContract>;

function headersToRecord(init?: HeadersInit): Record<string, string> {
  if (!init) return {};
  if (Array.isArray(init)) {
    return Object.fromEntries(init.map(([k, v]) => [k, String(v)]));
  }
  if (init instanceof Headers) {
    const out: Record<string, string> = {};
    init.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  return { ...init };
}

/**
 * Возвращает `fetch`-совместимую функцию, которая вместо локального запроса
 * гоняет его через host entry плагина на выбранной машине bb. Результат —
 * настоящий `Response`, так что клиенты gitlab.ts/jira.ts работают без изменений.
 *
 * Контракт — только GET без тела ответа-заголовков: метод/body/statusText
 * осознанно не прокидываются, так как плагин read-only и оба клиента ходят
 * исключительно GET (JSON/текст). Любой будущий не-GET-запрос здесь молча
 * превратится в GET — расширять контракт нужно явно.
 */
export function makeRemoteFetch(
  hostClient: HostClient,
  hostId: string,
  timeoutMs: number,
): typeof fetch {
  return async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers = headersToRecord(init?.headers);
    const { status, body } = await hostClient.call(
      "httpGet",
      { url, headers },
      { hostId, timeoutMs },
    );
    return new Response(body, { status });
  };
}