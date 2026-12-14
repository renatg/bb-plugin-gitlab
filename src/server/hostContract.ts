import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

/**
 * Контракт между сервером и host entry плагина. Единственный хэндлер `httpGet`
 * выполняет GET-запрос на выбранной машине bb и возвращает статус и тело как
 * текст. Разбор и проверки ошибок остаются на серверной стороне (gitlab.ts / jira.ts).
 */
export const hostContract = defineRpcContract({
  httpGet: {
    input: z.object({
      url: z.string().min(1),
      headers: z.record(z.string(), z.string()),
    }),
    output: z.object({
      status: z.number(),
      body: z.string(),
    }),
  },
});