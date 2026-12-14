// Personal fork, English only.
/* oxlint-disable t3code/no-untranslated-copy */
/**
 * Custom frontend: the team's Jira sprint in the sidebar, grouped by assignee, with sprint
 * navigation. Data comes from the local helper in tools/jira-sprint-proxy; a ticket opens in
 * a details sheet.
 */
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { m } from "~/i18n/messages";
import { PULL_REQUEST_STATE_PRESENTATION } from "~/components/pullRequest/pullRequestIcons";

import {
  errorMessage,
  fetchSprintIssues,
  fetchSprintPullRequests,
  leadingPullRequestState,
  type PullRequestRef,
  fetchSprints,
  type SprintIssue,
  type SprintList,
  STATUS_DOT,
} from "./sprintApi";
import { SprintTicketSheet } from "./SprintTicketSheet";

const POLL_MS = 5 * 60_000;
const COLLAPSED_KEY = "custom:sprint-section-collapsed";
const OPEN_GROUPS_KEY = "custom:sprint-open-groups";
const SHOW_DONE_KEY = "custom:sprint-show-done";
const UNASSIGNED = "unassigned";

type Load<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: T }
  | { readonly kind: "error"; readonly message: string };

function readStoredGroups(): ReadonlySet<string> | null {
  try {
    const raw = localStorage.getItem(OPEN_GROUPS_KEY);
    return raw ? new Set(JSON.parse(raw) as string[]) : null;
  } catch {
    return null;
  }
}

interface Group {
  readonly id: string;
  readonly name: string;
  readonly issues: ReadonlyArray<SprintIssue>;
  readonly openCount: number;
}

function groupByAssignee(issues: ReadonlyArray<SprintIssue>, me: string): ReadonlyArray<Group> {
  const byId = new Map<string, { name: string; issues: SprintIssue[] }>();
  for (const issue of issues) {
    const id = issue.assignee?.id ?? UNASSIGNED;
    const group = byId.get(id) ?? { name: issue.assignee?.name ?? "Unassigned", issues: [] };
    group.issues.push(issue);
    byId.set(id, group);
  }
  // Open work first within a person; done keeps Jira's rank order below it.
  const rank = (i: SprintIssue) => (i.statusCategory === "done" ? 1 : 0);
  return [...byId.entries()]
    .map(([id, g]) => ({
      id,
      name: g.name,
      issues: g.issues.toSorted((a, b) => rank(a) - rank(b)),
      openCount: g.issues.filter((i) => i.statusCategory !== "done").length,
    }))
    .toSorted((a, b) => (a.id === me ? -1 : b.id === me ? 1 : a.name.localeCompare(b.name)));
}

function PullRequestBadge({ prs }: { readonly prs: ReadonlyArray<PullRequestRef> }) {
  const state = leadingPullRequestState(prs);
  if (state === null) return null;
  const presentation = PULL_REQUEST_STATE_PRESENTATION[state];
  const Icon = presentation.Icon;
  return (
    <span
      className={cn("flex shrink-0 items-center gap-0.5 text-2xs", presentation.toneClassName)}
      aria-label={`${prs.length} pull request${prs.length === 1 ? "" : "s"}, ${m(presentation.label).toLowerCase()}`}
    >
      <Icon className="size-3" aria-hidden />
      {prs.length > 1 ? <span className="tabular-nums">{prs.length}</span> : null}
    </span>
  );
}

function sprintDates(start: string | null, end: string | null): string {
  const fmt = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return start && end ? `${fmt(start)} – ${fmt(end)}` : "";
}

export function SidebarSprintSection({
  onStartThread,
}: {
  /** Starts a thread in the current project; the prompt names the ticket. */
  readonly onStartThread: (prompt: string) => void;
}) {
  const [sprints, setSprints] = useState<Load<SprintList>>({ kind: "loading" });
  const [sprintId, setSprintId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<{
    readonly sprintId: number;
    readonly result: Load<ReadonlyArray<SprintIssue>>;
  } | null>(null);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");
  const [showDone, setShowDone] = useState(() => localStorage.getItem(SHOW_DONE_KEY) === "1");
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string> | null>(readStoredGroups);
  const [refreshTick, setRefreshTick] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the board's sprints from the local Jira helper
  useEffect(() => {
    let cancelled = false;
    fetchSprints(refreshTick > 0).then(
      (data) => {
        if (cancelled) return;
        setSprints({ kind: "ready", data });
        setSprintId(
          (current) =>
            current ??
            data.sprints.find((s) => s.state === "active")?.id ??
            data.sprints.at(-1)?.id ??
            null,
        );
      },
      (error: unknown) => {
        if (!cancelled) setSprints({ kind: "error", message: errorMessage(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the chosen sprint's tickets from the local Jira helper
  useEffect(() => {
    if (sprintId === null) return;
    let cancelled = false;
    const load = (refresh: boolean) =>
      fetchSprintIssues(sprintId, refresh).then(
        (data) => {
          if (!cancelled) setLoaded({ sprintId, result: { kind: "ready", data: data.issues } });
        },
        (error: unknown) => {
          if (!cancelled) {
            setLoaded({ sprintId, result: { kind: "error", message: errorMessage(error) } });
          }
        },
      );
    void load(refreshTick > 0);
    const timer = window.setInterval(() => void load(false), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sprintId, refreshTick]);

  // PRs come from a slower GitHub search, so tickets show first and PR badges fill in after.
  const [loadedPrs, setLoadedPrs] = useState<{
    readonly sprintId: number;
    readonly byKey: Readonly<Record<string, ReadonlyArray<PullRequestRef>>>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the sprint's GitHub PRs from the local helper
  useEffect(() => {
    if (sprintId === null) return;
    let cancelled = false;
    const load = (refresh: boolean) =>
      fetchSprintPullRequests(sprintId, refresh).then(
        (data) => {
          if (!cancelled) setLoadedPrs({ sprintId, byKey: data.byKey });
        },
        // A GitHub outage only hides the badges; the ticket list stays useful.
        () => undefined,
      );
    void load(refreshTick > 0);
    const timer = window.setInterval(() => void load(false), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sprintId, refreshTick]);
  const prsFor = (key: string): ReadonlyArray<PullRequestRef> =>
    loadedPrs !== null && loadedPrs.sprintId === sprintId ? (loadedPrs.byKey[key] ?? []) : [];

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
  };
  const toggleShowDone = () => {
    const next = !showDone;
    setShowDone(next);
    localStorage.setItem(SHOW_DONE_KEY, next ? "1" : "0");
  };

  // Another sprint's tickets read as loading until the chosen sprint answers.
  const issues: Load<ReadonlyArray<SprintIssue>> =
    loaded !== null && loaded.sprintId === sprintId ? loaded.result : { kind: "loading" };
  const list = sprints.kind === "ready" ? sprints.data : null;
  const me = list?.me ?? "";
  const index = list ? list.sprints.findIndex((s) => s.id === sprintId) : -1;
  const sprint = list && index >= 0 ? list.sprints[index] : undefined;
  const groups = issues.kind === "ready" ? groupByAssignee(issues.data, me) : [];
  // Until the user opens or closes a group, only their own starts open.
  const isGroupOpen = (id: string) => (openGroups ? openGroups.has(id) : id === me);
  const toggleGroup = (id: string) => {
    const next = new Set(openGroups ?? (me ? [me] : []));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setOpenGroups(next);
    localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify([...next]));
  };
  const openTotal = groups.reduce((sum, g) => sum + g.openCount, 0);

  const iconButton =
    "rounded p-1 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground disabled:opacity-40 disabled:hover:bg-transparent";

  return (
    <div className="flex max-h-[45vh] shrink-0 flex-col border-t border-sidebar-border px-2 pt-2 pb-1">
      <div className="flex items-center gap-1 px-1">
        <button
          type="button"
          onClick={toggleCollapsed}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-medium text-sidebar-muted-foreground hover:text-sidebar-foreground"
          aria-expanded={!collapsed}
        >
          <ChevronRightIcon
            className={cn("size-3.5 shrink-0 transition-transform", !collapsed && "rotate-90")}
            aria-hidden
          />
          <span className="truncate">{list ? `${list.team} sprint` : "Sprint"}</span>
          {issues.kind === "ready" ? (
            <span className="tabular-nums opacity-70">{openTotal} open</span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={toggleShowDone}
          className={iconButton}
          aria-label={showDone ? "Hide done tickets" : "Show done tickets"}
          aria-pressed={showDone}
        >
          {showDone ? (
            <EyeIcon className="size-3" aria-hidden />
          ) : (
            <EyeOffIcon className="size-3" aria-hidden />
          )}
        </button>
        <button
          type="button"
          onClick={() => setRefreshTick((n) => n + 1)}
          className={iconButton}
          aria-label="Refresh from Jira"
        >
          <RefreshCwIcon className="size-3" aria-hidden />
        </button>
      </div>
      {collapsed ? null : (
        <>
          {list && sprint ? (
            <div className="mt-1 flex items-center gap-1 px-1">
              <button
                type="button"
                className={iconButton}
                disabled={index <= 0}
                onClick={() => setSprintId(list.sprints[index - 1]?.id ?? sprintId)}
                aria-label="Previous sprint"
              >
                <ChevronLeftIcon className="size-3.5" aria-hidden />
              </button>
              <div className="flex min-w-0 flex-1 flex-col items-center text-center">
                <span className="w-full truncate text-xs text-sidebar-foreground">
                  {sprint.name}
                </span>
                <span className="text-2xs text-sidebar-muted-foreground">
                  {sprint.state === "active"
                    ? "Active"
                    : sprint.state === "future"
                      ? "Upcoming"
                      : "Closed"}
                  {sprintDates(sprint.startDate, sprint.endDate)
                    ? ` · ${sprintDates(sprint.startDate, sprint.endDate)}`
                    : ""}
                </span>
              </div>
              <button
                type="button"
                className={iconButton}
                disabled={index >= list.sprints.length - 1}
                onClick={() => setSprintId(list.sprints[index + 1]?.id ?? sprintId)}
                aria-label="Next sprint"
              >
                <ChevronRightIcon className="size-3.5" aria-hidden />
              </button>
            </div>
          ) : null}
          <div className="mt-1 min-h-0 flex-1 overflow-y-auto">
            {sprints.kind === "error" ? (
              <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">{sprints.message}</p>
            ) : issues.kind === "error" ? (
              <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">{issues.message}</p>
            ) : issues.kind === "loading" ? (
              <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">Loading…</p>
            ) : groups.length === 0 ? (
              <p className="px-2 py-1 text-xs text-sidebar-muted-foreground">
                No team tickets in this sprint.
              </p>
            ) : (
              groups.map((group) => {
                const visible = showDone
                  ? group.issues
                  : group.issues.filter((i) => i.statusCategory !== "done");
                const open = isGroupOpen(group.id);
                return (
                  <div key={group.id}>
                    <button
                      type="button"
                      onClick={() => toggleGroup(group.id)}
                      className="flex w-full items-center gap-1 rounded-md px-1 py-1 text-left text-xs hover:bg-sidebar-row-hover"
                      aria-expanded={open}
                    >
                      <ChevronRightIcon
                        className={cn(
                          "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
                          open && "rotate-90",
                        )}
                        aria-hidden
                      />
                      <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground">
                        {group.name}
                        {group.id === me ? " (you)" : ""}
                      </span>
                      <span className="shrink-0 tabular-nums text-sidebar-muted-foreground">
                        {group.openCount}
                        <span className="opacity-60">/{group.issues.length}</span>
                      </span>
                    </button>
                    {open ? (
                      <ul className="mb-1">
                        {visible.length === 0 ? (
                          <li className="py-1 ps-6 text-xs text-sidebar-muted-foreground">
                            All done.
                          </li>
                        ) : (
                          visible.map((issue) => (
                            <li key={issue.key}>
                              <button
                                type="button"
                                className={cn(
                                  "flex w-full min-w-0 items-center gap-2 rounded-md py-1 ps-5 pe-2 text-left text-xs hover:bg-sidebar-row-hover",
                                  selectedKey === issue.key && "bg-sidebar-row-selected",
                                  issue.statusCategory === "done" && "opacity-60",
                                )}
                                aria-label={`${issue.key}: ${issue.summary} (${issue.status})`}
                                onClick={() => setSelectedKey(issue.key)}
                              >
                                <span
                                  className={cn(
                                    "size-1.5 shrink-0 rounded-full",
                                    STATUS_DOT[issue.statusCategory] ?? STATUS_DOT.new,
                                  )}
                                />
                                <span className="shrink-0 font-mono text-2xs text-sidebar-muted-foreground">
                                  {issue.key}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-sidebar-foreground">
                                  {issue.summary}
                                </span>
                                <PullRequestBadge prs={prsFor(issue.key)} />
                              </button>
                            </li>
                          ))
                        )}
                      </ul>
                    ) : null}
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
      <SprintTicketSheet
        issueKey={selectedKey}
        onOpenIssue={setSelectedKey}
        onClose={() => setSelectedKey(null)}
        onStartThread={(prompt) => {
          setSelectedKey(null);
          onStartThread(prompt);
        }}
      />
    </div>
  );
}
