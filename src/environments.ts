export const ENVIRONMENTS = ["dev", "stage", "hotfix", "prod"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

export const DEFAULT_ENVIRONMENT = "dev";

export function gitOpsProjectFor(environment: Environment): string {
  return `india-2.0/infrastructure/devops/kubernetes-india-2-${environment}`;
}
