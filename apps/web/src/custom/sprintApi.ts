/** Custom frontend: types and fetches for the local Jira helper (tools/jira-sprint-proxy). */
const PROXY = "http://127.0.0.1:47621";

export interface Person {
  readonly id: string;
  readonly name: string;
}

export interface Sprint {
  readonly id: number;
  readonly name: string;
  readonly state: "closed" | "active" | "future";
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly goal: string | null;
}

export interface SprintList {
  readonly site: string;
  readonly me: string;
  readonly team: string;
  readonly sprints: ReadonlyArray<Sprint>;
}

export interface DependencyRef {
  readonly relation: string;
  readonly key: string;
  readonly summary: string;
  readonly status: string;
  readonly statusCategory: string;
  readonly team: string | null;
  readonly otherTeam: boolean;
  readonly assignee: string | null;
}

export interface Blocking {
  /** blocked: an open "is blocked by" ticket or a blocked status; waiting: likely on another team. */
  readonly level: "blocked" | "waiting" | null;
  /** True when the block comes from outside the team (or a dependency status). */
  readonly external: boolean;
  readonly blockers: ReadonlyArray<DependencyRef>;
  readonly waitingOn: ReadonlyArray<DependencyRef>;
  readonly notes: ReadonlyArray<string>;
}

export interface SprintIssue {
  readonly key: string;
  readonly summary: string;
  readonly status: string;
  readonly statusCategory: string;
  readonly type: string;
  readonly priority: string | null;
  readonly points: number | null;
  readonly assignee: Person | null;
  readonly blocking: Blocking;
}

export type PullRequestState = "open" | "draft" | "merged" | "closed";

export interface PullRequestRef {
  readonly repo: string;
  readonly number: number;
  readonly state: PullRequestState;
  readonly url: string;
}

export interface PullRequest extends PullRequestRef {
  readonly title: string;
  readonly review: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  readonly author: string | null;
  readonly updatedAt: string;
  readonly mergedAt: string | null;
}

export interface TextBlock {
  readonly id: number;
  readonly kind: "p" | "h" | "li" | "code";
  readonly depth: number;
  readonly text: string;
}

export interface LinkedIssue {
  readonly key: string;
  readonly summary: string;
  readonly status: string;
  readonly statusCategory: string;
}

export interface IssueDetails {
  readonly key: string;
  readonly url: string;
  readonly summary: string;
  readonly status: string;
  readonly statusCategory: string;
  readonly type: string;
  readonly priority: string | null;
  readonly points: number | null;
  readonly assignee: Person | null;
  readonly reporter: Person | null;
  readonly parent: LinkedIssue | null;
  readonly labels: ReadonlyArray<string>;
  readonly created: string | null;
  readonly updated: string | null;
  readonly description: ReadonlyArray<TextBlock>;
  readonly links: ReadonlyArray<
    LinkedIssue & { readonly relation: string; readonly team: string | null }
  >;
  readonly blocking: Blocking;
  readonly epicOtherTeams: ReadonlyArray<{
    readonly team: string;
    readonly issues: ReadonlyArray<LinkedIssue & { readonly assignee: string | null }>;
  }>;
  readonly subtasks: ReadonlyArray<LinkedIssue>;
  readonly pullRequests: ReadonlyArray<PullRequest>;
  readonly pullRequestsError: string | null;
  readonly comments: ReadonlyArray<{
    readonly id: string;
    readonly author: string;
    readonly created: string;
    readonly body: ReadonlyArray<TextBlock>;
  }>;
}

async function get<T>(path: string, refresh: boolean): Promise<T> {
  const sep = path.includes("?") ? "&" : "?";
  let response: Response;
  try {
    response = await fetch(`${PROXY}${path}${refresh ? `${sep}refresh=1` : ""}`);
  } catch {
    throw new Error("Jira helper isn't running (tools/jira-sprint-proxy).");
  }
  const body = (await response.json()) as T | { error: string };
  if (typeof body === "object" && body !== null && "error" in body) {
    throw new Error(body.error);
  }
  return body as T;
}

export const fetchSprints = (refresh: boolean) => get<SprintList>("/sprints", refresh);

export const fetchSprintIssues = (sprintId: number, refresh: boolean) =>
  get<{ readonly sprintId: number; readonly issues: ReadonlyArray<SprintIssue> }>(
    `/sprint?id=${sprintId}`,
    refresh,
  );

export const fetchSprintPullRequests = (sprintId: number, refresh: boolean) =>
  get<{
    readonly sprintId: number;
    readonly byKey: Readonly<Record<string, ReadonlyArray<PullRequestRef>>>;
  }>(`/sprint-prs?id=${sprintId}`, refresh);

export const fetchSprintRoomUrl = () =>
  get<{ readonly sprintRoomUrl: string | null }>("/config", false).then(
    (config) => config.sprintRoomUrl,
  );

export const fetchIssue = (key: string, refresh: boolean) =>
  get<IssueDetails>(`/issue?key=${encodeURIComponent(key)}`, refresh);

export const STATUS_DOT: Record<string, string> = {
  new: "bg-muted-foreground/50",
  indeterminate: "bg-info",
  done: "bg-success",
};

/** The state that best describes a ticket's PRs: open work first, then merged. */
export function leadingPullRequestState(
  prs: ReadonlyArray<PullRequestRef>,
): PullRequestState | null {
  for (const state of ["open", "draft", "merged", "closed"] as const) {
    if (prs.some((pr) => pr.state === state)) return state;
  }
  return null;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
