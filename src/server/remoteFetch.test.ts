import { describe, expect, test } from "vitest";
import type { ExperimentalHostClient } from "@get-bb/plugin-sdk";
import { hostContract } from "./hostContract";
import { makeRemoteFetch } from "./remoteFetch";

type HostClient = ExperimentalHostClient<typeof hostContract>;

describe("makeRemoteFetch", () => {
  test("вызывает hostClient.call('httpGet') с hostId и заголовками", async () => {
    const calls: unknown[] = [];
    const hostClient = {
      call: async (method: unknown, input: unknown, opts: unknown) => {
        calls.push({ method, input, opts });
        return { status: 200, body: JSON.stringify({ a: 1 }) };
      },
    } as unknown as HostClient;

    const remote = makeRemoteFetch(hostClient, "h1", 30000);
    const res = await remote("https://gl/api/v4/x", {
      headers: { "PRIVATE-TOKEN": "tok" },
    });

    expect(calls).toEqual([
      {
        method: "httpGet",
        input: { url: "https://gl/api/v4/x", headers: { "PRIVATE-TOKEN": "tok" } },
        opts: { hostId: "h1", timeoutMs: 30000 },
      },
    ]);
    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ a: 1 });
  });

  test("text() возвращает сырое тело", async () => {
    const hostClient = {
      call: async () => ({ status: 200, body: "raw-body" }),
    } as unknown as HostClient;

    const res = await makeRemoteFetch(hostClient, "h1", 30000)("https://gl/x");
    expect(await res.text()).toBe("raw-body");
  });

  test("возвращает ok:false при 404", async () => {
    const hostClient = {
      call: async () => ({ status: 404, body: "" }),
    } as unknown as HostClient;

    const res = await makeRemoteFetch(hostClient, "h1", 30000)("u");
    expect(res.ok).toBe(false);
    expect(res.status).toBe(404);
  });
});