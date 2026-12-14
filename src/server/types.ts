export type TagKind = "sha" | "semver" | "latest" | "unknown";

export interface ServiceImage {
  registry: string;
  repository: string;
  tag: string;
  full: string;
}

export interface TreeEntry {
  type: "tree" | "blob";
  path: string;
  name: string;
}

export interface Commit {
  id: string;
  short_id: string;
  title: string;
  message: string;
  parent_ids: string[];
  created_at: string;
  web_url?: string;
}

export interface MergeRequestSummary {
  iid: number;
  title: string;
  description: string | null;
}

export interface ProjectSummary {
  id: number;
  path_with_namespace: string;
}

export interface GitProject {
  id: number;
  path_with_namespace: string;
  default_branch: string;
}

export interface JiraIssue {
  key: string;
  summary: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoredService {
  key: string;
  section: string;
  name: string;
  imageTags: string[];
  sourceRepo: string | null;
}

export interface TaskDetails {
  serviceKey: string;
  jiraKey: string;
  title: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  commitSha: string;
  mrIid: number | null;
  commitLink?: string;
}

export interface PublishedTask extends TaskDetails {
  deployedAt: string;
}

export interface Deployment {
  id: string;
  imageTag: string;
  deployedAt: string;
}

export interface SyncCursor {
  commitSha: string;
  syncedAt: string;
  scanVersion: number;
  gitOpsRef?: string;
}
