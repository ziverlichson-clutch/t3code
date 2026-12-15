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
  BanIcon,
  EyeIcon,
  EyeOffIcon,
  HourglassIcon,
  LayersIcon,
  LayoutDashboardIcon,
  TriangleAlertIcon,
  ListFilterIcon,
  LockOpenIcon,
  MegaphoneIcon,
  RefreshCwIcon,
  UsersIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { m } from "~/i18n/messages";
import { PULL_REQUEST_STATE_PRESENTATION } from "~/components/pullRequest/pullRequestIcons";

import {
  type DeliveryGroup,
  type DriftItem,
  errorMessage,
  fetchDrift,
  fetchSprintDeliveries,
  fetchSprintIssues,
  fetchSprintPullRequests,
  leadingPullRequestState,
  type PullRequestRef,
  fetchSprints,
  type SprintIssue,
  type SprintList,
  STATUS_DOT,
} from "./sprintApi";
import type { RepoRef } from "./repoProjects";
import { SprintDigestSheet } from "./SprintDigestSheet";
import { IconHint } from "./sprintUi";
import { SprintHubSheet } from "./SprintHubSheet";
import { SprintTicketSheet } from "./SprintTicketSheet";

const POLL_MS = 5 * 60_000;
const COLLAPSED_KEY = "custom:sprint-section-collapsed";
const OPEN_GROUPS_KEY = "custom:sprint-open-groups";
const SHOW_DONE_KEY = "custom:sprint-show-done";
const BLOCKED_ONLY_KEY = "custom:sprint-blocked-only";
const GROUP_BY_KEY = "custom:sprint-group-by";
const NO_DELIVERY = "no-delivery";

const isProductDelivery = (issue: { readonly type: string }) =>
  /product delivery/i.test(issue.type);

type GroupBy = "person" | "delivery";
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
  /** For delivery groups: the Product Delivery or epic, with every team's share of it. */
  readonly delivery?: DeliveryGroup | null;
}

// Open work first within a group; done keeps Jira's rank order below it.
const openFirst = (a: SprintIssue, b: SprintIssue) =>
  (a.statusCategory === "done" ? 1 : 0) - (b.statusCategory === "done" ? 1 : 0);

function groupByDelivery(
  issues: ReadonlyArray<SprintIssue>,
  deliveries: ReadonlyArray<DeliveryGroup>,
): ReadonlyArray<Group> {
  const byKey = new Map<string, SprintIssue[]>();
  for (const issue of issues) {
    const key = issue.delivery?.key ?? NO_DELIVERY;
    byKey.set(key, [...(byKey.get(key) ?? []), issue]);
  }
  return [...byKey.entries()]
    .map(([key, list]) => {
      const delivery = deliveries.find((d) => d.key === key) ?? null;
      const ref = list[0]?.delivery;
      return {
        id: key,
        name:
          key === NO_DELIVERY ? "No epic or delivery" : (delivery?.summary ?? ref?.summary ?? key),
        issues: list.toSorted(openFirst),
        openCount: list.filter((i) => i.statusCategory !== "done").length,
        delivery,
      };
    })
    .toSorted((a, b) =>
      a.id === NO_DELIVERY ? 1 : b.id === NO_DELIVERY ? -1 : b.openCount - a.openCount,
    );
}

function groupByAssignee(issues: ReadonlyArray<SprintIssue>, me: string): ReadonlyArray<Group> {
  const byId = new Map<string, { name: string; issues: SprintIssue[] }>();
  for (const issue of issues) {
    const id = issue.assignee?.id ?? UNASSIGNED;
    const group = byId.get(id) ?? { name: issue.assignee?.name ?? "Unassigned", issues: [] };
    group.issues.push(issue);
    byId.set(id, group);
  }
  return [...byId.entries()]
    .map(([id, g]) => ({
      id,
      name: g.name,
      issues: g.issues.toSorted(openFirst),
      openCount: g.issues.filter((i) => i.statusCategory !== "done").length,
    }))
    .toSorted((a, b) => (a.id === me ? -1 : b.id === me ? 1 : a.name.localeCompare(b.name)));
}

/** How a ticket's blocking shows in the list, or null for an ordinary status dot. */
function blockMarker(blocking: SprintIssue["blocking"]) {
  if (blocking.level === "blocked" && blocking.external) {
    return { Icon: BanIcon, className: "text-destructive", label: "blocked by another team" };
  }
  if (blocking.level === "blocked") {
    return {
      Icon: BanIcon,
      className: "text-sidebar-muted-foreground",
      label: "blocked by a teammate's ticket",
    };
  }
  if (blocking.level === "waiting") {
    return {
      Icon: HourglassIcon,
      className: "text-warning",
      label: "likely waiting on another team",
    };
  }
  if (blocking.level === "unblocked") {
    return {
      Icon: LockOpenIcon,
      className: "text-success",
      label: "unblocked: its blockers are done",
    };
  }
  return null;
}

/** Marks a ticket that's part of a Product Delivery or epic; blue when other teams share it. */
function DeliveryMarker({
  issue,
  group,
}: {
  readonly issue: SprintIssue;
  readonly group: DeliveryGroup | null;
}) {
  if (!issue.delivery) return null;
  const others = group?.teams.filter((t) => !t.ownTeam && t.open > 0) ?? [];
  return (
    <IconHint
      label={`Part of ${issue.delivery.kind} ${issue.delivery.key}: ${issue.delivery.summary}${
        others.length > 0
          ? `. Other teams with open work in it: ${others.map((t) => `${t.team} (${t.open})`).join(", ")}`
          : ""
      }`}
    >
      <LayersIcon
        className={cn(
          "size-3",
          others.length > 0 ? "text-info" : "text-sidebar-muted-foreground opacity-60",
        )}
        aria-hidden
      />
    </IconHint>
  );
}

function StatusMarker({ issue }: { readonly issue: SprintIssue }) {
  const marker = blockMarker(issue.blocking);
  if (marker === null) {
    return (
      <span className="flex size-3 shrink-0 items-center justify-center">
        <span
          className={cn(
            "size-1.5 rounded-full",
            STATUS_DOT[issue.statusCategory] ?? STATUS_DOT.new,
          )}
        />
      </span>
    );
  }
  const Icon = marker.Icon;
  const b = issue.blocking;
  const related =
    b.level === "unblocked" ? b.resolvedBlockers : b.blockers.length > 0 ? b.blockers : b.waitingOn;
  const detail = related.map((d) => `${d.key} (${d.team ?? "no team"}, ${d.status})`).join(", ");
  const label = `${marker.label.charAt(0).toUpperCase()}${marker.label.slice(1)}${detail ? `: ${detail}` : b.statusSaysBlocked ? `: status is ${issue.status}` : ""}`;
  return (
    <IconHint label={label}>
      <Icon className={cn("size-3", marker.className)} aria-hidden />
    </IconHint>
  );
}

const NOTIFIED_KEY = "custom:sprint-notified-unblocked";

/**
 * Notifies once per ticket that turned unblocked. The first run only remembers what's already
 * unblocked, so opening the app doesn't replay old news.
 */
function notifyUnblocked(unblocked: ReadonlyArray<SprintIssue>, open: (key: string) => void): void {
  const stored = localStorage.getItem(NOTIFIED_KEY);
  const seen = new Set<string>(stored ? (JSON.parse(stored) as string[]) : []);
  const fresh = stored === null ? [] : unblocked.filter((i) => !seen.has(i.key));
  for (const issue of unblocked) seen.add(issue.key);
  localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...seen].slice(-500)));
  if (fresh.length === 0 || typeof Notification === "undefined") return;
  const show = () => {
    for (const issue of fresh.slice(0, 5)) {
      const done = issue.blocking.resolvedBlockers.map((b) => b.key).join(", ");
      const notification = new Notification(`${issue.key} is unblocked`, {
        body: `${issue.summary}\n${issue.assignee?.name ?? "Unassigned"}${done ? ` · ${done} done` : ""}`,
        tag: `unblocked:${issue.key}`,
      });
      notification.addEventListener("click", () => {
        window.focus();
        open(issue.key);
      });
    }
  };
  if (Notification.permission === "granted") show();
  else if (Notification.permission !== "denied") {
    void Notification.requestPermission().then((permission) => {
      if (permission === "granted") show();
    });
  }
}

function PullRequestBadge({ prs }: { readonly prs: ReadonlyArray<PullRequestRef> }) {
  const state = leadingPullRequestState(prs);
  if (state === null) return null;
  const presentation = PULL_REQUEST_STATE_PRESENTATION[state];
  const Icon = presentation.Icon;
  const label = prs
    .map(
      (pr) =>
        `${pr.repo}#${pr.number} ${m(PULL_REQUEST_STATE_PRESENTATION[pr.state].label).toLowerCase()}`,
    )
    .join(", ");
  return (
    <IconHint label={`Pull request${prs.length === 1 ? "" : "s"}: ${label}`}>
      <span className={cn("flex items-center gap-0.5 text-2xs", presentation.toneClassName)}>
        <Icon className="size-3" aria-hidden />
        {prs.length > 1 ? <span className="tabular-nums">{prs.length}</span> : null}
      </span>
    </IconHint>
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
  /** Starts a thread for a ticket, in the repo's project when one is given. */
  readonly onStartThread: (prompt: string, repo: RepoRef | null) => void;
}) {
  const [sprints, setSprints] = useState<Load<SprintList>>({ kind: "loading" });
  const [sprintId, setSprintId] = useState<number | null>(null);
  const [loaded, setLoaded] = useState<{
    readonly sprintId: number;
    readonly result: Load<ReadonlyArray<SprintIssue>>;
  } | null>(null);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");
  const [showDone, setShowDone] = useState(() => localStorage.getItem(SHOW_DONE_KEY) === "1");
  const [blockedOnly, setBlockedOnly] = useState(
    () => localStorage.getItem(BLOCKED_ONLY_KEY) === "1",
  );
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string> | null>(readStoredGroups);
  const [refreshTick, setRefreshTick] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [digestOpen, setDigestOpen] = useState(false);
  const [hubOpen, setHubOpen] = useState(false);
  const [groupBy, setGroupBy] = useState<GroupBy>(() =>
    localStorage.getItem(GROUP_BY_KEY) === "delivery" ? "delivery" : "person",
  );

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
  // Delivery groups need every team's tickets per epic or delivery, so they load after tickets too.
  const [loadedDeliveries, setLoadedDeliveries] = useState<{
    readonly sprintId: number;
    readonly groups: ReadonlyArray<DeliveryGroup>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the sprint's delivery groups from the local helper
  useEffect(() => {
    if (sprintId === null) return;
    let cancelled = false;
    const load = (refresh: boolean) =>
      fetchSprintDeliveries(sprintId, refresh).then(
        (data) => {
          if (!cancelled) setLoadedDeliveries({ sprintId, groups: data.groups });
        },
        () => undefined,
      );
    void load(refreshTick > 0);
    const timer = window.setInterval(() => void load(false), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sprintId, refreshTick]);
  const deliveries =
    loadedDeliveries !== null && loadedDeliveries.sprintId === sprintId
      ? loadedDeliveries.groups
      : [];
  // Jira vs GitHub drift marks rows too. CI failures stay in the hub; they'd mark half the list.
  const [loadedDrift, setLoadedDrift] = useState<{
    readonly sprintId: number;
    readonly byKey: ReadonlyMap<string, ReadonlyArray<DriftItem>>;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls Jira/GitHub drift from the local helper
  useEffect(() => {
    if (sprintId === null) return;
    let cancelled = false;
    const load = (refresh: boolean) =>
      fetchDrift(sprintId, refresh).then(
        (data) => {
          if (cancelled) return;
          const byKey = new Map<string, DriftItem[]>();
          for (const item of data.items) {
            if (item.kind === "ci-failing") continue;
            byKey.set(item.key, [...(byKey.get(item.key) ?? []), item]);
          }
          setLoadedDrift({ sprintId, byKey });
        },
        () => undefined,
      );
    void load(refreshTick > 0);
    const timer = window.setInterval(() => void load(false), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sprintId, refreshTick]);
  const driftFor = (key: string): ReadonlyArray<DriftItem> =>
    loadedDrift !== null && loadedDrift.sprintId === sprintId
      ? (loadedDrift.byKey.get(key) ?? [])
      : [];

  // A desktop notification when one of the team's tickets becomes unblocked.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- notifies about Jira changes the poll just loaded
  useEffect(() => {
    if (loaded === null || loaded.result.kind !== "ready") return;
    const active =
      sprints.kind === "ready" &&
      sprints.data.sprints.find((s) => s.id === loaded.sprintId)?.state === "active";
    if (!active) return;
    const unblocked = loaded.result.data.filter((i) => i.blocking.level === "unblocked");
    notifyUnblocked(unblocked, setSelectedKey);
  }, [loaded, sprints]);

  const deliveryFor = (issue: SprintIssue) =>
    issue.delivery ? (deliveries.find((d) => d.key === issue.delivery!.key) ?? null) : null;

  const prsFor = (key: string): ReadonlyArray<PullRequestRef> =>
    loadedPrs !== null && loadedPrs.sprintId === sprintId ? (loadedPrs.byKey[key] ?? []) : [];

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
  };
  const toggleBlockedOnly = () => {
    const next = !blockedOnly;
    setBlockedOnly(next);
    localStorage.setItem(BLOCKED_ONLY_KEY, next ? "1" : "0");
  };
  const toggleGroupBy = () => {
    const next: GroupBy = groupBy === "person" ? "delivery" : "person";
    setGroupBy(next);
    localStorage.setItem(GROUP_BY_KEY, next);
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
  const groups =
    issues.kind !== "ready"
      ? []
      : groupBy === "person"
        ? groupByAssignee(issues.data, me)
        : groupByDelivery(issues.data, deliveries);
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

  const passesFilters = (i: SprintIssue) =>
    (showDone || i.statusCategory !== "done") && (!blockedOnly || i.blocking.level !== null);
  const sprintKeys = new Set(issues.kind === "ready" ? issues.data.map((i) => i.key) : []);
  /**
   * The sprint ticket this one nests under: the Product Delivery it implements, else its parent
   * (an epic, or a task for a subtask). Null when neither is in the sprint.
   */
  const nestParentOf = (i: SprintIssue): string | null => {
    if (i.delivery?.kind === "Product Delivery" && sprintKeys.has(i.delivery.key)) {
      return i.delivery.key;
    }
    return i.parent && sprintKeys.has(i.parent.key) ? i.parent.key : null;
  };
  /** Everything nested directly under a ticket, whoever it's assigned to. */
  const childrenOf = (issue: SprintIssue): ReadonlyArray<SprintIssue> =>
    issues.kind !== "ready"
      ? []
      : issues.data.filter((i) => nestParentOf(i) === issue.key && passesFilters(i));
  // Parents with a few children start open; big epics start closed. A click flips the default.
  const [toggledParents, setToggledParents] = useState<ReadonlySet<string>>(new Set());
  const isParentOpen = (key: string, childCount: number) =>
    childCount <= 6 !== toggledParents.has(key);
  const toggleParent = (key: string) =>
    setToggledParents((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const renderTree = (
    issue: SprintIssue,
    depth: number,
    ancestors: ReadonlySet<string>,
    parentAssigneeId: string | null,
  ) => {
    // Jira links can loop; a ticket never nests inside itself.
    const children =
      groupBy === "person" && depth < 4
        ? childrenOf(issue).filter((c) => !ancestors.has(c.key))
        : [];
    const expanded = children.length > 0 && isParentOpen(issue.key, children.length);
    const nextAncestors = new Set([...ancestors, issue.key]);
    return (
      <li key={issue.key}>
        <div className="relative">
          {children.length > 0 ? (
            <button
              type="button"
              onClick={() => toggleParent(issue.key)}
              className="absolute top-1/2 left-0.5 z-10 -translate-y-1/2 rounded p-0.5 text-sidebar-muted-foreground hover:text-sidebar-foreground"
              aria-expanded={expanded}
              aria-label={`${expanded ? "Hide" : "Show"} ${children.length} ticket${children.length === 1 ? "" : "s"} under ${issue.key}`}
            >
              <ChevronRightIcon
                className={cn("size-3 transition-transform", expanded && "rotate-90")}
                aria-hidden
              />
            </button>
          ) : null}
          {renderRow(issue, {
            nested: depth > 0,
            childCount: children.length,
            otherAssignee:
              depth > 0 && issue.assignee?.id !== parentAssigneeId
                ? (issue.assignee?.name ?? "Unassigned")
                : null,
          })}
        </div>
        {expanded ? (
          <ul className="ms-[1.6rem] border-s border-sidebar-border">
            {children.map((child) =>
              renderTree(child, depth + 1, nextAncestors, issue.assignee?.id ?? null),
            )}
          </ul>
        ) : null}
      </li>
    );
  };

  const renderRow = (
    issue: SprintIssue,
    options: {
      readonly nested?: boolean;
      readonly childCount?: number;
      readonly otherAssignee?: string | null;
    },
  ) => {
    const marker = blockMarker(issue.blocking);
    return (
      <button
        type="button"
        className={cn(
          "flex w-full min-w-0 items-center gap-2 rounded-md py-1 pe-2 text-left text-xs hover:bg-sidebar-row-hover",
          options.nested ? (options.childCount ? "ps-5" : "ps-2") : "ps-5",
          selectedKey === issue.key && "bg-sidebar-row-selected",
          issue.statusCategory === "done" && "opacity-60",
        )}
        aria-label={`${issue.key}: ${issue.summary} (${issue.status}${marker ? `, ${marker.label}` : ""}${
          options.nested && nestParentOf(issue) ? `, under ${nestParentOf(issue)}` : ""
        }${options.otherAssignee ? `, assigned to ${options.otherAssignee}` : ""})`}
        onClick={() => setSelectedKey(issue.key)}
      >
        <StatusMarker issue={issue} />
        <span className="shrink-0 font-mono text-2xs text-sidebar-muted-foreground">
          {issue.key}
        </span>
        <span className="min-w-0 flex-1 truncate text-sidebar-foreground">{issue.summary}</span>
        {options.otherAssignee ? (
          <span className="max-w-20 shrink-0 truncate text-2xs text-sidebar-muted-foreground">
            {options.otherAssignee}
          </span>
        ) : null}
        {options.childCount ? (
          <IconHint
            label={`${issue.type} with ${options.childCount} ${
              isProductDelivery(issue) ? "implementing ticket" : "child work item"
            }${options.childCount === 1 ? "" : "s"} in this sprint`}
          >
            <span className="flex items-center gap-0.5 rounded border border-sidebar-border px-1 text-2xs text-sidebar-muted-foreground">
              <LayersIcon className="size-2.5" aria-hidden />
              {options.childCount}
            </span>
          </IconHint>
        ) : null}
        {groupBy === "person" && !options.nested ? (
          <DeliveryMarker issue={issue} group={deliveryFor(issue)} />
        ) : null}
        {driftFor(issue.key).length > 0 ? (
          <IconHint
            label={`Jira and GitHub disagree: ${driftFor(issue.key)
              .map((d) => d.message)
              .join("; ")}`}
          >
            <TriangleAlertIcon className="size-3 text-warning" aria-hidden />
          </IconHint>
        ) : null}
        <PullRequestBadge prs={prsFor(issue.key)} />
      </button>
    );
  };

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
          onClick={() => setHubOpen(true)}
          className={iconButton}
          aria-label="Sprint hub"
        >
          <LayoutDashboardIcon className="size-3" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => setDigestOpen(true)}
          className={iconButton}
          aria-label="Cross-team blockers digest"
        >
          <MegaphoneIcon className="size-3" aria-hidden />
        </button>
        <button
          type="button"
          onClick={toggleGroupBy}
          className={iconButton}
          aria-label={groupBy === "person" ? "Group by delivery" : "Group by person"}
        >
          {groupBy === "person" ? (
            <LayersIcon className="size-3" aria-hidden />
          ) : (
            <UsersIcon className="size-3" aria-hidden />
          )}
        </button>
        <button
          type="button"
          onClick={toggleBlockedOnly}
          className={cn(
            iconButton,
            blockedOnly && "bg-sidebar-row-selected text-sidebar-foreground",
          )}
          aria-label={blockedOnly ? "Show all tickets" : "Show only blocked and waiting tickets"}
          aria-pressed={blockedOnly}
        >
          <ListFilterIcon className="size-3" aria-hidden />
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
                {sprint.goal ? (
                  <span className="w-full truncate text-2xs text-sidebar-foreground/80">
                    Goal: {sprint.goal}
                  </span>
                ) : null}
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
                const visible = group.issues.filter(passesFilters);
                // The blocked-only view hides people with nothing blocked and opens the rest.
                if (blockedOnly && visible.length === 0) return null;
                // A ticket shows under its Product Delivery or parent when both are in this group.
                const visibleKeys = new Set(visible.map((i) => i.key));
                const topLevel =
                  groupBy === "person"
                    ? visible.filter((i) => {
                        const parent = nestParentOf(i);
                        return parent === null || !visibleKeys.has(parent);
                      })
                    : visible;
                const open = blockedOnly || isGroupOpen(group.id);
                const blockedCount = group.issues.filter(
                  (i) => i.blocking.level === "blocked" && i.blocking.external,
                ).length;
                const waitingCount = group.issues.filter(
                  (i) => i.blocking.level === "waiting",
                ).length;
                const unblockedCount = group.issues.filter(
                  (i) => i.blocking.level === "unblocked",
                ).length;
                const sharedWith =
                  group.delivery?.teams.filter((t) => !t.ownTeam && t.open > 0) ?? [];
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
                      {groupBy === "delivery" && group.id !== NO_DELIVERY ? (
                        <LayersIcon
                          className={cn(
                            "size-3 shrink-0",
                            sharedWith.length > 0 ? "text-info" : "text-sidebar-muted-foreground",
                          )}
                          aria-label={
                            sharedWith.length > 0
                              ? `Shared with ${sharedWith.map((t) => `${t.team} (${t.open} open)`).join(", ")}`
                              : (group.delivery?.kind ?? "Epic")
                          }
                        />
                      ) : null}
                      <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground">
                        {group.name}
                        {groupBy === "person" && group.id === me ? " (you)" : ""}
                      </span>
                      {unblockedCount > 0 ? (
                        <span
                          className="flex shrink-0 items-center gap-0.5 tabular-nums text-success"
                          aria-label={`${unblockedCount} unblocked`}
                        >
                          <LockOpenIcon className="size-3" aria-hidden />
                          {unblockedCount}
                        </span>
                      ) : null}
                      {blockedCount > 0 ? (
                        <span
                          className="flex shrink-0 items-center gap-0.5 tabular-nums text-destructive"
                          aria-label={`${blockedCount} blocked by another team`}
                        >
                          <BanIcon className="size-3" aria-hidden />
                          {blockedCount}
                        </span>
                      ) : null}
                      {waitingCount > 0 ? (
                        <span
                          className="flex shrink-0 items-center gap-0.5 tabular-nums text-warning"
                          aria-label={`${waitingCount} likely waiting on another team`}
                        >
                          <HourglassIcon className="size-3" aria-hidden />
                          {waitingCount}
                        </span>
                      ) : null}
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
                          topLevel.map((issue) =>
                            renderTree(issue, 0, new Set(), issue.assignee?.id ?? null),
                          )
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
        onStartThread={(prompt, repo) => {
          setSelectedKey(null);
          onStartThread(prompt, repo);
        }}
        deliveries={deliveries}
        onJiraChanged={() => setRefreshTick((n) => n + 1)}
      />
      <SprintHubSheet
        open={hubOpen}
        sprintId={sprintId}
        sprintName={sprint?.name ?? "Sprint"}
        me={me}
        onClose={() => setHubOpen(false)}
        onOpenIssue={setSelectedKey}
        onStartThread={(prompt) => onStartThread(prompt, null)}
        onJiraChanged={() => setRefreshTick((n) => n + 1)}
      />
      <SprintDigestSheet
        sprintId={sprintId}
        sprintName={sprint?.name ?? "Sprint"}
        open={digestOpen}
        onClose={() => setDigestOpen(false)}
        onOpenIssue={(key) => {
          setDigestOpen(false);
          setSelectedKey(key);
        }}
      />
    </div>
  );
}
