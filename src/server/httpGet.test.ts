import { describe, expect, test } from "vitest";
import { executeHttpGet } from "./httpGet";

const fetchImpl: typeof fetch = async (input, init) => {
  const url = String(input);
  const headers = (init?.headers ?? {}) as Record<string, string>;
  if (url === "ok") return new Response(JSON.stringify({ ok: 1 }), { status: 200, headers });
  return new Response("nope", { status: 404 });
};

describe("executeHttpGet", () => {
  test("вызывает fetch с заданными url и заголовками и возвращает status/body", async () => {
    const res = await executeHttpGet("ok", { "PRIVATE-TOKEN": "tok" }, fetchImpl);
    expect(res).toEqual({ status: 200, body: JSON.stringify({ ok: 1 }) });
  });

  test("возвращает не-2xx статус как есть", async () => {
    const res = await executeHttpGet("missing", {}, fetchImpl);
    expect(res.status).toBe(404);
    expect(res.body).toBe("nope");
  });

  test("пробрасывает AbortSignal в fetch", async () => {
    const controller = new AbortController();
    const seen: (RequestInit | undefined)[] = [];
    const fetchWithSignal: typeof fetch = async (_input, init) => {
      seen.push(init);
      return new Response("x", { status: 200 });
    };
    await executeHttpGet("ok", {}, fetchWithSignal, controller.signal);
    expect(seen[0]?.signal).toBe(controller.signal);
  });
});