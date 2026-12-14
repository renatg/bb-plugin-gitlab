import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const rpcContract = defineRpcContract({
  status: {
    input: z.null(),
    output: z.object({ ready: z.boolean() }),
  },
});

export type RpcContract = typeof rpcContract;