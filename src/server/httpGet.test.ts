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
});