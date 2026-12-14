/** Custom frontend: finds the T3 project that holds a GitHub repo, to start ticket threads in. */
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";

export interface RepoRef {
  readonly owner: string;
  readonly repo: string;
}

const basename = (path: string) => path.replace(/\/+$/, "").split("/").at(-1) ?? "";

/**
 * Prefers the project whose git remote is owner/repo; falls back to a project named after the
 * repo (title or folder), for projects whose remote T3 hasn't read yet.
 */
export function findProjectForRepo(
  projects: ReadonlyArray<EnvironmentProject>,
  { owner, repo }: RepoRef,
): EnvironmentProject | null {
  const live = projects.filter((p) => !p.archivedAt);
  const want = `/${owner}/${repo}`.toLowerCase();
  const byRemote = live.find((p) => {
    const identity = p.repositoryIdentity;
    if (!identity) return false;
    if (
      identity.owner?.toLowerCase() === owner.toLowerCase() &&
      identity.name?.toLowerCase() === repo.toLowerCase()
    ) {
      return true;
    }
    return [identity.canonicalKey, identity.origin?.canonicalKey].some((key) =>
      key?.toLowerCase().endsWith(want),
    );
  });
  if (byRemote) return byRemote;
  const name = repo.toLowerCase();
  return (
    live.find(
      (p) => p.title.toLowerCase() === name || basename(p.workspaceRoot).toLowerCase() === name,
    ) ?? null
  );
}
