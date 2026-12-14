import type {
  Commit,
  GitProject,
  MergeRequestSummary,
  ProjectSummary,
  TreeEntry,
} from "./types";

export interface GitLabClientOptions {
  apiUrl: string;
  token: string;
  fetch?: typeof fetch;
}

export class GitLabHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GitLabHttpError";
    this.status = status;
  }
}

export interface GitLabClient {
  getRepositoryTree(
    projectId: string,
    opts?: { path?: string; recursive?: boolean; perPage?: number },
  ): Promise<TreeEntry[]>;
  getRawFile(projectId: string, filePath: string, ref?: string): Promise<string>;
  getCommit(projectId: string, sha: string): Promise<Commit>;
  getTag(projectId: string, tag: string): Promise<{ name: string; commit: { id: string } }>;
  listCommits(
    projectId: string,
    opts: { refName?: string; path?: string; firstParent?: boolean; since?: string; perPage?: number; page?: number },
  ): Promise<Commit[]>;
  getMergeRequestsForCommit(projectId: string, sha: string): Promise<MergeRequestSummary[]>;
  searchProjects(search: string, opts?: { perPage?: number }): Promise<ProjectSummary[]>;
  getProject(projectId: string): Promise<GitProject>;
}

export function createGitLabClient(opts: GitLabClientOptions): GitLabClient {
  const apiUrl = opts.apiUrl.replace(/\/+$/, "");
  const fetchImpl = opts.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  async function request(path: string): Promise<Response> {
    const res = await fetchImpl(`${apiUrl}${path}`, {
      headers: {
        "PRIVATE-TOKEN": opts.token,
        Accept: "application/json",
      },
    });
    if (!res.ok) {
      let message = `GitLab request failed (${res.status})`;
      try {
        const body = (await res.json()) as { message?: string };
        if (body.message) message = body.message;
      } catch {
        // non-JSON error body; keep default message
      }
      throw new GitLabHttpError(res.status, message);
    }
    return res;
  }

  const enc = (projectId: string) => encodeURIComponent(projectId);

  return {
    async getRepositoryTree(projectId, opts = {}) {
      const perPage = opts.perPage ?? 100;
      const entries: TreeEntry[] = [];
      let page = 1;
      while (true) {
        const params = new URLSearchParams();
        if (opts.path) params.set("path", opts.path);
        if (opts.recursive) params.set("recursive", "true");
        params.set("per_page", String(perPage));
        params.set("page", String(page));
        const res = await request(
          `/projects/${enc(projectId)}/repository/tree?${params.toString()}`,
        );
        const batch = (await res.json()) as TreeEntry[];
        entries.push(...batch);
        if (batch.length < perPage) break;
        page += 1;
      }
      return entries;
    },

    async getRawFile(projectId, filePath, ref) {
      const params = new URLSearchParams();
      if (ref) params.set("ref", ref);
      const qs = params.toString();
      const res = await request(
        `/projects/${enc(projectId)}/repository/files/${encodeURIComponent(filePath)}/raw${qs ? `?${qs}` : ""}`,
      );
      return await res.text();
    },

    async getCommit(projectId, ref) {
      const res = await request(`/projects/${enc(projectId)}/repository/commits/${encodeURIComponent(ref)}`);
      return (await res.json()) as Commit;
    },

    async getTag(projectId, tag) {
      const res = await request(`/projects/${enc(projectId)}/repository/tags/${encodeURIComponent(tag)}`);
      return (await res.json()) as { name: string; commit: { id: string } };
    },

    async listCommits(projectId, opts) {
      const params = new URLSearchParams();
      if (opts.refName) params.set("ref_name", opts.refName);
      if (opts.path) params.set("path", opts.path);
      if (opts.firstParent) params.set("first_parent", "true");
      if (opts.since) params.set("since", opts.since);
      if (opts.perPage) params.set("per_page", String(opts.perPage));
      if (opts.page) params.set("page", String(opts.page));
      const res = await request(
        `/projects/${enc(projectId)}/repository/commits?${params.toString()}`,
      );
      return (await res.json()) as Commit[];
    },

    async getMergeRequestsForCommit(projectId, sha) {
      const res = await request(
        `/projects/${enc(projectId)}/repository/commits/${sha}/merge_requests`,
      );
      const raw = (await res.json()) as Array<{
        iid: number;
        title: string;
        description?: string | null;
      }>;
      return raw.map((mr) => ({
        iid: mr.iid,
        title: mr.title,
        description: mr.description ?? null,
      }));
    },

    async searchProjects(search, opts = {}) {
      const params = new URLSearchParams();
      params.set("search", search);
      if (opts.perPage) params.set("per_page", String(opts.perPage));
      const res = await request(`/projects?${params.toString()}`);
      return (await res.json()) as ProjectSummary[];
    },

    async getProject(projectId) {
      const res = await request(`/projects/${enc(projectId)}`);
      return (await res.json()) as GitProject;
    },
  };
}
