See the deploy state of the kubernetes deployment project at a glance: the
current image tag or hash for every service, and the Jira tasks that have
shipped into it.

## What you get

- A **Deploy** page in the left sidebar with two tabs:
  - **Services** — the services of the selected GitOps project (the
    `external-services` and `dedicated-services` sections),
    their image tags, and the list of published Jira tasks with a title,
    status, and link. A **Refresh** button and a period filter re-fetch on
    demand.
  - **Mapping** — map each service in the selected environment to its source
    repository through GitLab search, so its tasks can be resolved.
- Choose `dev`, `stage`, `hotfix`, or `prod` next to the host selector.
- Read-only: the plugin never mutates anything in GitLab or Jira.
- Incremental sync over a SQLite cache, so refreshes stay quick.

## How it works

The plugin talks to the GitLab REST API and the Jira REST API directly. It
discovers services from the deploy project's `values.yaml.gotmpl` files, parses
image tags (a git hash, a semantic version, or `latest`), and resolves each
deployed tag to a commit. A Jira task counts as *published* when its key appears
in the source repository's history up to that deployed commit, within the
configured period.

## For agents

The bundled skill explains how to read the panel, set a mapping, and what
settings and tokens are required.
