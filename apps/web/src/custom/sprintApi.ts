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
  /** The Jira link's id, for replacing a "relates to" link with a blocker. */
  readonly linkId?: string | null;
  readonly resolvedAt?: string | null;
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
  /**
   * blocked: an open "is blocked by" ticket or a blocked status; waiting: likely on another team;
   * unblocked: another team's blockers (or a blocked status's blockers) are all done now.
   */
  readonly level: "blocked" | "waiting" | "unblocked" | null;
  /** True when the block comes from outside the team (or a dependency status). */
  readonly external: boolean;
  readonly statusSaysBlocked: boolean;
  readonly unblockedAt: string | null;
  readonly blockers: ReadonlyArray<DependencyRef>;
  readonly resolvedBlockers: ReadonlyArray<DependencyRef>;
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
  readonly delivery: DeliveryRef | null;
  /** The parent work item: an epic, or a task for a subtask. */
  readonly parent: { readonly key: string; readonly type: string; readonly summary: string } | null;
}

/** The Product Delivery a ticket implements, or else its epic. */
export interface DeliveryRef {
  readonly key: string;
  readonly kind: string;
  readonly summary: string;
}

export interface DeliveryTicket extends LinkedIssue {
  readonly assignee: string | null;
  readonly team: string | null;
  readonly ownTeam: boolean;
}

export interface DeliveryGroup extends DeliveryRef {
  readonly initiative: { readonly key: string; readonly summary: string } | null;
  readonly tickets: ReadonlyArray<DeliveryTicket>;
  readonly teams: ReadonlyArray<{
    readonly team: string;
    readonly ownTeam: boolean;
    readonly open: number;
    readonly total: number;
  }>;
  /** Some other team still has unfinished work in this delivery. */
  readonly crossTeam: boolean;
}

export interface DigestItem {
  readonly key: string;
  readonly summary: string;
  readonly status: string;
  readonly assignee: string | null;
  readonly since: string | null;
  readonly blocker: {
    readonly key: string;
    readonly summary: string;
    readonly status: string;
    readonly assignee: string | null;
    readonly linkedAs?: string;
  } | null;
}

export interface Digest {
  readonly generatedAt: string;
  readonly site: string;
  readonly blockedByTeam: ReadonlyArray<{
    readonly team: string;
    readonly items: ReadonlyArray<DigestItem>;
  }>;
  readonly waiting: ReadonlyArray<{
    readonly key: string;
    readonly summary: string;
    readonly assignee: string | null;
    readonly relatedTo: ReadonlyArray<{ readonly key: string; readonly team: string | null }>;
  }>;
  readonly unblocked: ReadonlyArray<{
    readonly key: string;
    readonly summary: string;
    readonly status: string;
    readonly assignee: string | null;
    readonly unblockedAt: string | null;
  }>;
}

export interface Transition {
  readonly id: string;
  readonly name: string;
  readonly to: string;
  readonly toCategory: string;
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
  readonly issueType: string;
  /** An epic's child work items, or the tickets implementing a Product Delivery. */
  readonly children: {
    readonly relation: string;
    readonly issues: ReadonlyArray<
      LinkedIssue & { readonly assignee: string | null; readonly team: string | null }
    >;
  } | null;
  /** Product Deliveries this ticket implements. */
  readonly implementsDeliveries: ReadonlyArray<LinkedIssue>;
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

export const fetchSprintDeliveries = (sprintId: number, refresh: boolean) =>
  get<{
    readonly deliveryByIssue: Readonly<Record<string, string>>;
    readonly groups: ReadonlyArray<DeliveryGroup>;
  }>(`/sprint-deliveries?id=${sprintId}`, refresh);

export const fetchDigest = (sprintId: number, refresh: boolean) =>
  get<Digest>(`/digest?id=${sprintId}`, refresh);

export const fetchTransitions = (key: string) =>
  get<{ readonly key: string; readonly transitions: ReadonlyArray<Transition> }>(
    `/transitions?key=${encodeURIComponent(key)}`,
    false,
  );

/** Jira writes. The custom header is what the helper requires before it changes anything. */
async function post(path: string, body: unknown): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${PROXY}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-T3-Sprint": "1" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Jira helper isn't running (tools/jira-sprint-proxy).");
  }
  if (response.status === 403) throw new Error("The Jira helper refused the change.");
  const result = (await response.json()) as { error?: string };
  if (result.error) throw new Error(result.error);
}

export const addBlocker = (input: {
  readonly issueKey: string;
  readonly blockerKey: string;
  readonly replaceLinkId?: string | null;
}) => post("/add-blocker", input);

export const transitionIssue = (input: {
  readonly issueKey: string;
  readonly transitionId: string;
}) => post("/transition", input);

export interface SprintConfig {
  readonly sprintRoomUrl: string | null;
  /** The team's GitHub repos; each should match a T3 project to start threads in. */
  readonly github: { readonly owner: string; readonly repos: ReadonlyArray<string> } | null;
}

export const fetchSprintConfig = () => get<SprintConfig>("/config", false);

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
