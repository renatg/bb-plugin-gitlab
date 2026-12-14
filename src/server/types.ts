export type TagKind = "sha" | "semver" | "latest" | "unknown";

export interface ServiceImage {
  registry: string;
  repository: string;
  tag: string;
  full: string;
}