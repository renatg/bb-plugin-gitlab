import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ENVIRONMENTS } from "../environments";

const environment = z.enum(ENVIRONMENTS).optional();

export const serviceSchema = z.object({
  key: z.string(),
  section: z.string(),
  name: z.string(),
  imageTags: z.array(z.string()),
  sourceRepo: z.string().nullable(),
});
export type ServiceDto = z.infer<typeof serviceSchema>;

const taskDetailsSchema = z.object({
  serviceKey: z.string(),
  jiraKey: z.string().nullable(),
  title: z.string(),
  status: z.string(),
  link: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  commitSha: z.string(),
  mrIid: z.number().nullable(),
});
export type TaskDetailsDto = z.infer<typeof taskDetailsSchema>;

export const taskSchema = taskDetailsSchema.extend({
  deployedAt: z.string(),
  deployment: z.object({ id: z.string(), imageTag: z.string(), deployedAt: z.string() }).optional(),
});
export type TaskDto = z.infer<typeof taskSchema>;

export const serviceWithTasksSchema = serviceSchema.extend({
  lastDeployedAt: z.string().nullable(),
  lastRefreshedAt: z.string().nullable(),
  tasks: z.array(taskSchema),
  pendingTasks: z.array(taskDetailsSchema),
});
export type ServiceWithTasksDto = z.infer<typeof serviceWithTasksSchema>;

export const projectSummarySchema = z.object({
  id: z.number(),
  path_with_namespace: z.string(),
});
export type ProjectSummaryDto = z.infer<typeof projectSummarySchema>;

export const rpcContract = defineRpcContract({
  refresh: {
    input: z.object({ environment, section: z.string().optional(), serviceKey: z.string().min(1).optional() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  clearTasks: {
    input: z.object({ environment, serviceKey: z.string().min(1) }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  list: {
    input: z.object({ environment, section: z.string().optional(), since: z.string().optional() }).strict(),
    output: z.object({
      sections: z.array(
        z.object({
          section: z.string(),
          services: z.array(serviceWithTasksSchema),
        }),
      ),
      lastSyncAt: z.string().nullable(),
    }),
  },
  listServices: {
    input: z.object({ environment }).strict().nullable(),
    output: z.object({ services: z.array(serviceSchema) }),
  },
  setMapping: {
    input: z.object({ environment, serviceKey: z.string(), sourceRepo: z.string() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  clearMapping: {
    input: z.object({ environment, serviceKey: z.string() }).strict(),
    output: z.object({ ok: z.boolean() }),
  },
  searchRepos: {
    input: z.object({ query: z.string() }).strict(),
    output: z.object({ projects: z.array(projectSummarySchema) }),
  },
  hosts: {
    input: z.null(),
    output: z.object({
      hosts: z.array(
        z.object({ id: z.string(), name: z.string(), connected: z.boolean() }),
      ),
      hostId: z.string(),
    }),
  },
  setHost: {
    input: z.object({ hostId: z.string() }).strict(),
    output: z.object({ hostId: z.string() }),
  },
});

export type RpcContract = typeof rpcContract;
