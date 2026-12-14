// Personal fork, English only.
/* oxlint-disable t3code/no-untranslated-copy */
/**
 * Custom frontend: the team lead's sprint hub. Today (since the last working day), Drift (Jira vs
 * GitHub), Health (load, carry-over, scope, hygiene, end-of-sprint triage), Reviews, Next sprint
 * pre-flight and People (1:1 prep). Two buttons hand the data to an agent thread.
 */
import {
  BanIcon,
  BotIcon,
  ExternalLinkIcon,
  HourglassIcon,
  MessageSquareTextIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Sheet, SheetDescription, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { cn } from "~/lib/utils";

import {
  type DriftItem,
  errorMessage,
  fetchDrift,
  fetchHealth,
  fetchPerson,
  fetchReviews,
  fetchSprintIssues,
  fetchToday,
  type HealthView,
  moveToSprint,
  type PersonView,
  type ReviewPr,
  type ReviewsView,
  type SprintIssue,
  type TicketBrief,
  type TodayView,
  STATUS_DOT,
} from "./sprintApi";
import { openWebLinkInApp } from "./sprintRoom";
import { ConfirmButton, TicketKey, TransitionPicker } from "./sprintUi";

type Tab = "today" | "drift" | "health" | "reviews" | "next" | "people";
const TABS: ReadonlyArray<{ readonly id: Tab; readonly label: string }> = [
  { id: "today", label: "Today" },
  { id: "drift", label: "Drift" },
  { id: "health", label: "Health" },
  { id: "reviews", label: "Reviews" },
  { id: "next", label: "Next sprint" },
  { id: "people", label: "People" },
];

type Loaded<T> =
  | { readonly key: string; readonly kind: "ready"; readonly data: T }
  | { readonly key: string; readonly kind: "error"; readonly message: string };

/** Loads `load` whenever `key` or `tick` changes; anything for another key reads as loading. */
function useLoad<T>(key: string | null, tick: number, load: (refresh: boolean) => Promise<T>) {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads a hub view from the local Jira helper
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    load(tick > 0).then(
      (data) => {
        if (!cancelled) setLoaded({ key, kind: "ready", data });
      },
      (error: unknown) => {
        if (!cancelled) setLoaded({ key, kind: "error", message: errorMessage(error) });
      },
    );
    return () => {
      cancelled = true;
    };
    // `load` is rebuilt each render; `key` names what it loads.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [key, tick]);
  return loaded !== null && loaded.key === key ? loaded : null;
}

function Pending<T>({
  loaded,
  children,
}: {
  readonly loaded: Loaded<T> | null;
  readonly children: (data: T) => ReactNode;
}) {
  if (loaded === null) return <p className="text-muted-foreground text-sm">Loading…</p>;
  if (loaded.kind === "error")
    return <p className="text-muted-foreground text-sm">{loaded.message}</p>;
  return <>{children(loaded.data)}</>;
}

const shortDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
const time = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

function Block({
  title,
  count,
  icon,
  children,
  collapsible = false,
}: {
  readonly title: string;
  readonly count?: number;
  readonly icon?: ReactNode;
  readonly children: ReactNode;
  readonly collapsible?: boolean;
}) {
  const heading = (
    <span className="flex items-center gap-2 font-medium text-sm">
      {icon}
      {title}
      {count !== undefined ? <span className="text-muted-foreground">{count}</span> : null}
    </span>
  );
  if (collapsible) {
    return (
      <details className="flex flex-col gap-1">
        <summary className="cursor-pointer list-none rounded-md py-1 hover:bg-muted">
          {heading}
        </summary>
        <div className="flex flex-col gap-0.5 pt-1">{children}</div>
      </details>
    );
  }
  return (
    <section className="flex flex-col gap-1">
      {heading}
      <div className="flex flex-col gap-0.5">{children}</div>
    </section>
  );
}

function TicketLine({
  ticket,
  meta,
  onOpen,
  trailing,
}: {
  readonly ticket: {
    readonly key: string;
    readonly summary: string;
    readonly statusCategory?: string;
  };
  readonly meta?: string;
  readonly onOpen: (key: string) => void;
  readonly trailing?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2 rounded-md px-1 py-0.5 text-sm hover:bg-muted/60">
      <span
        className={cn(
          "mt-1.5 size-1.5 shrink-0 rounded-full",
          STATUS_DOT[ticket.statusCategory ?? "new"] ?? STATUS_DOT.new,
        )}
      />
      <TicketKey ticketKey={ticket.key} onOpen={onOpen} />
      <button
        type="button"
        onClick={() => onOpen(ticket.key)}
        className="flex min-w-0 flex-1 flex-col text-left"
      >
        <span className="truncate">{ticket.summary}</span>
        {meta ? <span className="truncate text-muted-foreground text-xs">{meta}</span> : null}
      </button>
      {trailing}
    </div>
  );
}

function PrLink({
  pr,
}: {
  readonly pr: { readonly url: string; readonly repo: string; readonly number: number };
}) {
  return (
    <button
      type="button"
      onClick={() => openWebLinkInApp(pr.url)}
      className="flex shrink-0 items-center gap-1 font-mono text-muted-foreground text-xs hover:text-foreground hover:underline"
    >
      {pr.repo}#{pr.number}
      <ExternalLinkIcon className="size-3" aria-hidden />
    </button>
  );
}

const EVENT_TONE: Record<string, string> = {
  "blocker-added": "text-destructive",
  unblocked: "text-success",
  "pr-merged": "text-success",
  added: "text-warning",
};

function TodayTab({
  data,
  onOpen,
}: {
  readonly data: TodayView;
  readonly onOpen: (key: string) => void;
}) {
  const byPerson = new Map<string, TodayView["changed"][number][]>();
  for (const item of data.changed) {
    const name = item.assignee ?? "Unassigned";
    byPerson.set(name, [...(byPerson.get(name) ?? []), item]);
  }
  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted-foreground text-xs">
        Since{" "}
        {new Date(data.since).toLocaleDateString(undefined, {
          weekday: "long",
          month: "short",
          day: "numeric",
        })}
      </p>
      {data.changed.length === 0 ? (
        <p className="text-muted-foreground text-sm">Nothing changed.</p>
      ) : null}
      {[...byPerson.entries()].map(([name, items]) => (
        <Block key={name} title={name} count={items.length}>
          {items.map((item) => (
            <div key={item.key} className="flex flex-col">
              <TicketLine ticket={item} meta={item.status} onOpen={onOpen} />
              <ul className="ms-7 flex flex-col gap-0.5 border-s ps-2">
                {item.events.map((event) => (
                  <li
                    key={`${event.kind}:${event.at}:${event.text}`}
                    className="flex gap-2 text-xs"
                  >
                    <span className="shrink-0 text-muted-foreground tabular-nums">
                      {time(event.at)}
                    </span>
                    <span className={cn("min-w-0 flex-1 truncate", EVENT_TONE[event.kind])}>
                      {event.url ? (
                        <button
                          type="button"
                          className="hover:underline"
                          onClick={() => openWebLinkInApp(event.url!)}
                        >
                          {event.text}
                        </button>
                      ) : (
                        event.text
                      )}
                      {event.by ? (
                        <span className="text-muted-foreground"> · {event.by}</span>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Block>
      ))}
      {data.untouched.length > 0 ? (
        <Block title="Untouched for 3+ days" count={data.untouched.length} collapsible>
          {data.untouched.map((t) => (
            <TicketLine
              key={t.key}
              ticket={t}
              meta={`${t.assignee ?? "Unassigned"} · ${t.status} · ${t.idleDays}d idle`}
              onOpen={onOpen}
            />
          ))}
        </Block>
      ) : null}
    </div>
  );
}

const DRIFT_LABEL: Record<DriftItem["kind"], string> = {
  "merged-open": "PR merged, ticket open",
  "done-pr-open": "Ticket done, PR open",
  "stale-progress": "In progress, no PR",
  "review-waiting": "Waiting for review",
  "changes-unaddressed": "Changes requested",
  "ci-failing": "CI failing",
};

function DriftTab({
  items,
  onOpen,
  onChanged,
}: {
  readonly items: ReadonlyArray<DriftItem>;
  readonly onOpen: (key: string) => void;
  readonly onChanged: () => void;
}) {
  const [showCi, setShowCi] = useState(false);
  const ciCount = items.filter((i) => i.kind === "ci-failing").length;
  const shown = showCi ? items : items.filter((i) => i.kind !== "ci-failing");
  const kinds = [...new Set(shown.map((i) => i.kind))];
  return (
    <div className="flex flex-col gap-5">
      {ciCount > 0 ? (
        <label className="flex items-center gap-2 text-muted-foreground text-xs">
          <input type="checkbox" checked={showCi} onChange={(e) => setShowCi(e.target.checked)} />
          Include {ciCount} CI failure{ciCount === 1 ? "" : "s"} on active PRs
        </label>
      ) : null}
      {shown.length === 0 ? (
        <p className="text-muted-foreground text-sm">Jira and GitHub agree.</p>
      ) : null}
      {kinds.map((kind) => {
        const list = shown.filter((i) => i.kind === kind);
        return (
          <Block
            key={kind}
            title={DRIFT_LABEL[kind]}
            count={list.length}
            icon={<TriangleAlertIcon className="size-4 text-warning" aria-hidden />}
          >
            {list.map((item) => (
              <TicketLine
                key={`${item.key}:${item.kind}:${item.pr?.url ?? ""}`}
                ticket={item}
                meta={`${item.assignee ?? "Unassigned"} · ${item.message}`}
                onOpen={onOpen}
                trailing={
                  <span className="flex shrink-0 items-center gap-2">
                    {item.pr ? <PrLink pr={item.pr} /> : null}
                    {item.fix === "done" ? (
                      <TransitionPicker
                        issueKey={item.key}
                        currentStatus={item.status}
                        label="Move to done…"
                        want={(t) => t.toCategory === "done" && !/reject/i.test(t.to)}
                        onChanged={onChanged}
                      />
                    ) : null}
                  </span>
                }
              />
            ))}
          </Block>
        );
      })}
    </div>
  );
}

function LoadTable({ health }: { readonly health: HealthView }) {
  const max = Math.max(1, ...health.load.map((p) => p.open + p.done));
  return (
    <div className="flex flex-col gap-1.5">
      {health.load.map((p) => {
        const typical = p.typical?.tickets ?? null;
        const heavy = typical !== null && p.open > typical * 1.2;
        return (
          <div key={p.accountId} className="flex items-center gap-2 text-sm">
            <span className="w-32 shrink-0 truncate">{p.name}</span>
            <span className="flex h-2 flex-1 overflow-hidden rounded-full bg-muted">
              <span className="h-full bg-success" style={{ width: `${(p.done / max) * 100}%` }} />
              <span
                className={cn("h-full", heavy ? "bg-warning" : "bg-info")}
                style={{ width: `${(p.open / max) * 100}%` }}
              />
            </span>
            <span className="w-44 shrink-0 text-right text-muted-foreground text-xs tabular-nums">
              {p.done} done · {p.open} open
              {typical !== null ? ` · usually ${typical}` : ""}
            </span>
          </div>
        );
      })}
      <p className="text-muted-foreground text-xs">
        Green done, blue open (amber when open work is over 1.2× what they usually finish).
        “Usually” is done tickets per sprint over{" "}
        {health.throughputSprints.join(", ") || "recent sprints"}.
      </p>
    </div>
  );
}

function Triage({
  health,
  onChanged,
}: {
  readonly health: HealthView;
  readonly onChanged: () => void;
}) {
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  if (!health.nextSprint || health.unfinished.length === 0) return null;
  const keys = health.unfinished.map((t) => t.key).filter((k) => !excluded.has(k));
  return (
    <Block
      title={`Move unfinished work to ${health.nextSprint.name}`}
      count={keys.length}
      collapsible
    >
      <div className="flex flex-col gap-0.5">
        {health.unfinished.map((t) => (
          <label key={t.key} className="flex items-center gap-2 px-1 text-sm">
            <input
              type="checkbox"
              checked={!excluded.has(t.key)}
              onChange={(e) =>
                setExcluded((current) => {
                  const next = new Set(current);
                  if (e.target.checked) next.delete(t.key);
                  else next.add(t.key);
                  return next;
                })
              }
            />
            <span className="font-mono text-muted-foreground text-xs">{t.key}</span>
            <span className="min-w-0 flex-1 truncate">{t.summary}</span>
            <span className="shrink-0 text-muted-foreground text-xs">
              {t.assignee ?? "Unassigned"}
            </span>
          </label>
        ))}
      </div>
      <div className="pt-2">
        <ConfirmButton
          label={`Move ${keys.length} to ${health.nextSprint.name}`}
          confirmLabel={`Move ${keys.length} tickets?`}
          run={() => moveToSprint({ sprintId: health.nextSprint!.id, keys })}
          onDone={onChanged}
        />
      </div>
    </Block>
  );
}

function HealthTab({
  health,
  onOpen,
  onChanged,
}: {
  readonly health: HealthView;
  readonly onOpen: (key: string) => void;
  readonly onChanged: () => void;
}) {
  const c = health.counts;
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-4 gap-2">
        {(
          [
            ["Open", c.open],
            ["Done", c.done],
            ["Carried over", health.carryOver.length],
            ["Added mid-sprint", health.scopeAdded.length],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-lg border bg-muted/40 p-3">
            <div className="font-semibold text-xl tabular-nums">{value}</div>
            <div className="text-muted-foreground text-xs">{label}</div>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-xs">
        {c.rejected} rejected tickets are left out of every count.
      </p>
      <Block title="Load per person">
        <LoadTable health={health} />
      </Block>
      <Triage health={health} onChanged={onChanged} />
      <Block title="Carried over" count={health.carryOver.length} collapsible>
        {health.carryOver.map((t) => (
          <TicketLine
            key={t.key}
            ticket={t}
            meta={`${t.assignee ?? "Unassigned"} · ${t.status} · in ${t.sprints} sprints since ${t.firstSprint ?? "?"}`}
            onOpen={onOpen}
          />
        ))}
      </Block>
      <Block title="Added after the sprint started" count={health.scopeAdded.length} collapsible>
        {health.scopeAdded.map((t) => (
          <TicketLine
            key={t.key}
            ticket={t}
            meta={`${t.assignee ?? "Unassigned"} · ${shortDate(t.addedAt)}${t.by ? ` by ${t.by}` : ""}`}
            onOpen={onOpen}
          />
        ))}
      </Block>
      <Block title="Open and unestimated" count={health.hygiene.unestimated.length} collapsible>
        {health.hygiene.unestimated.map((t) => (
          <TicketLine key={t.key} ticket={t} meta={t.assignee ?? "Unassigned"} onOpen={onOpen} />
        ))}
      </Block>
      <Block title="Open with no epic" count={health.hygiene.noEpic.length} collapsible>
        {health.hygiene.noEpic.map((t) => (
          <TicketLine key={t.key} ticket={t} meta={t.assignee ?? "Unassigned"} onOpen={onOpen} />
        ))}
      </Block>
      <Block
        title="Team tickets with no assignee"
        count={health.hygiene.unassigned.length}
        collapsible
      >
        {health.hygiene.unassigned.map((t) => (
          <TicketLine key={t.key} ticket={t} meta={t.status} onOpen={onOpen} />
        ))}
      </Block>
    </div>
  );
}

function ReviewLine({ pr }: { readonly pr: ReviewPr }) {
  const waiting = pr.waitingOn.map((w) => w.name).join(", ");
  return (
    <div className="flex items-start gap-2 rounded-md px-1 py-0.5 text-sm hover:bg-muted/60">
      <PrLink pr={pr} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{pr.title}</span>
        <span className="truncate text-muted-foreground text-xs">
          {[
            pr.authorName,
            `${pr.ageDays}d old`,
            pr.idleDays > 0 ? `idle ${pr.idleDays}d` : null,
            pr.decision === "CHANGES_REQUESTED"
              ? "changes requested"
              : pr.decision === "APPROVED"
                ? "approved"
                : null,
            waiting
              ? `waiting on ${waiting}`
              : pr.reviewed.length === 0
                ? "no reviewer asked"
                : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
      {pr.ci === "FAILURE" || pr.ci === "ERROR" ? (
        <span className="shrink-0 text-destructive text-xs">CI failing</span>
      ) : null}
    </div>
  );
}

function ReviewsTab({ data }: { readonly data: ReviewsView }) {
  const open = data.prs.filter((p) => !p.isDraft);
  return (
    <div className="flex flex-col gap-5">
      <Block title="Waiting on each reviewer">
        {data.pendingByReviewer.length === 0 ? (
          <p className="text-muted-foreground text-sm">No review requests pending on the team.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {data.pendingByReviewer.map((r) => (
              <span
                key={r.name}
                className={cn(
                  "rounded-md border px-2 py-1 text-xs",
                  r.count >= 5 && "border-warning/50 bg-warning/5",
                )}
              >
                {r.name} <span className="font-semibold tabular-nums">{r.count}</span>
              </span>
            ))}
          </div>
        )}
      </Block>
      <Block title="Open team PRs, oldest first" count={open.length}>
        {open.map((pr) => (
          <ReviewLine key={pr.url} pr={pr} />
        ))}
      </Block>
      <Block title="CI failing on team PRs" count={data.failing.length} collapsible>
        {data.failing.map((pr) => (
          <ReviewLine key={pr.url} pr={pr} />
        ))}
      </Block>
    </div>
  );
}

function NextSprintTab({
  health,
  issues,
  onOpen,
}: {
  readonly health: HealthView;
  readonly issues: ReadonlyArray<SprintIssue>;
  readonly onOpen: (key: string) => void;
}) {
  const open = issues.filter((i) => i.statusCategory !== "done");
  const blocked = open.filter((i) => i.blocking.level === "blocked" && i.blocking.external);
  const waiting = open.filter((i) => i.blocking.level === "waiting");
  const meta = (
    i: SprintIssue,
    deps: ReadonlyArray<{
      readonly key: string;
      readonly team: string | null;
      readonly status: string;
    }>,
  ) =>
    `${i.assignee?.name ?? "Unassigned"} · ${deps.map((d) => `${d.key} (${d.team ?? "no team"}, ${d.status})`).join(", ") || i.status}`;
  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted-foreground text-xs">
        {health.sprint.name}: {open.length} team tickets planned. Check these before committing.
      </p>
      <Block
        title="Blocked by other teams"
        count={blocked.length}
        icon={<BanIcon className="size-4 text-destructive" aria-hidden />}
      >
        {blocked.map((i) => (
          <TicketLine key={i.key} ticket={i} meta={meta(i, i.blocking.blockers)} onOpen={onOpen} />
        ))}
      </Block>
      <Block
        title="Probably waiting on other teams"
        count={waiting.length}
        icon={<HourglassIcon className="size-4 text-warning" aria-hidden />}
      >
        {waiting.map((i) => (
          <TicketLine key={i.key} ticket={i} meta={meta(i, i.blocking.waitingOn)} onOpen={onOpen} />
        ))}
      </Block>
      <Block title="Unestimated" count={health.hygiene.unestimated.length} collapsible>
        {health.hygiene.unestimated.map((t) => (
          <TicketLine key={t.key} ticket={t} meta={t.assignee ?? "Unassigned"} onOpen={onOpen} />
        ))}
      </Block>
      <Block title="No epic" count={health.hygiene.noEpic.length} collapsible>
        {health.hygiene.noEpic.map((t) => (
          <TicketLine key={t.key} ticket={t} meta={t.assignee ?? "Unassigned"} onOpen={onOpen} />
        ))}
      </Block>
      <Block
        title="Team tickets with no assignee"
        count={health.hygiene.unassigned.length}
        collapsible
      >
        {health.hygiene.unassigned.map((t) => (
          <TicketLine key={t.key} ticket={t} meta={t.status} onOpen={onOpen} />
        ))}
      </Block>
      <Block title="Planned load per person">
        <LoadTable health={health} />
      </Block>
    </div>
  );
}

function PersonTab({
  person,
  onOpen,
}: {
  readonly person: PersonView;
  readonly onOpen: (key: string) => void;
}) {
  const blocked = person.open.filter(
    (t) => t.blocking?.level === "blocked" || t.blocking?.level === "waiting",
  );
  const carried = person.open.filter((t) => t.sprints >= 2);
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-4 gap-2">
        {(
          [
            ["Open", person.open.length],
            ["Done", person.done.length],
            ["Usually done", person.typical?.tickets ?? "?"],
            ["Reviews given (14d)", person.reviewsGiven.length],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-lg border bg-muted/40 p-3">
            <div className="font-semibold text-xl tabular-nums">{value}</div>
            <div className="text-muted-foreground text-xs">{label}</div>
          </div>
        ))}
      </div>
      {person.login === null ? (
        <p className="text-muted-foreground text-xs">
          No GitHub login matched yet (set githubLogins in team.json), so PR and review data is
          missing.
        </p>
      ) : null}
      <Block
        title="Blocked or waiting"
        count={blocked.length}
        icon={<BanIcon className="size-4 text-destructive" aria-hidden />}
      >
        {blocked.map((t) => (
          <TicketLine
            key={t.key}
            ticket={t}
            meta={`${t.status} · ${[...(t.blocking?.blockers ?? []), ...(t.blocking?.waitingOn ?? [])].map((b) => `${b.key} (${b.team ?? "no team"})`).join(", ") || "blocked status"}`}
            onOpen={onOpen}
          />
        ))}
      </Block>
      <Block title="Open tickets" count={person.open.length}>
        {person.open.map((t) => (
          <TicketLine
            key={t.key}
            ticket={t}
            meta={`${t.status}${t.sprints >= 2 ? ` · in ${t.sprints} sprints` : ""}`}
            onOpen={onOpen}
          />
        ))}
      </Block>
      <Block title="Carried over" count={carried.length} collapsible>
        {carried.map((t) => (
          <TicketLine key={t.key} ticket={t} meta={`in ${t.sprints} sprints`} onOpen={onOpen} />
        ))}
      </Block>
      <Block title="Their open PRs" count={person.prsOpen.length}>
        {person.prsOpen.map((pr) => (
          <ReviewLine key={pr.url} pr={pr} />
        ))}
      </Block>
      <Block title="Reviews waiting on them" count={person.reviewsPending.length}>
        {person.reviewsPending.map((pr) => (
          <ReviewLine key={pr.url} pr={pr} />
        ))}
      </Block>
      <Block title="Merged this sprint" count={person.prsMerged.length} collapsible>
        {person.prsMerged.map((pr) => (
          <div key={pr.url} className="flex items-center gap-2 px-1 text-sm">
            <PrLink pr={pr} />
            <span className="min-w-0 flex-1 truncate">{pr.title}</span>
            <TicketKey ticketKey={pr.key} onOpen={onOpen} />
          </div>
        ))}
      </Block>
      <Block title="Done this sprint" count={person.done.length} collapsible>
        {person.done.map((t) => (
          <TicketLine key={t.key} ticket={t} meta={t.status} onOpen={onOpen} />
        ))}
      </Block>
    </div>
  );
}

function ticketLine(t: TicketBrief, extra = "") {
  return `- ${t.key} ${t.summary} [${t.status}]${extra}`;
}

function standupPrompt(today: TodayView, health: HealthView | null): string {
  const lines = [
    `Draft my team standup summary for ${health?.sprint.name ?? "the sprint"}, from this Jira and GitHub activity since ${new Date(today.since).toDateString()}.`,
    "Group it by person: what moved, what merged, what's blocked or newly unblocked, and anything idle. Keep it short and skimmable, and end with 2-3 things I should follow up on.",
    "",
    "## Changes",
  ];
  for (const item of today.changed.slice(0, 120)) {
    lines.push(
      ticketLine(
        item,
        ` (${item.assignee ?? "unassigned"}): ${item.events.map((e) => e.text).join("; ")}`,
      ),
    );
  }
  lines.push("", "## Untouched for 3+ days");
  for (const item of today.untouched.slice(0, 40))
    lines.push(ticketLine(item, ` (${item.assignee ?? "unassigned"}, ${item.idleDays}d idle)`));
  return lines.join("\n");
}

function briefPrompt(
  health: HealthView,
  drift: ReadonlyArray<DriftItem>,
  reviews: ReviewsView | null,
): string {
  const lines = [
    `You're helping me, the team lead, manage ${health.sprint.name}${health.sprint.goal ? ` (goal: ${health.sprint.goal})` : ""}. Here's the sprint's state; read it, give me a short brief of the biggest risks, then answer my questions.`,
    "",
    `Counts: ${health.counts.open} open, ${health.counts.done} done, ${health.counts.rejected} rejected (ignore those). Ends ${shortDate(health.sprint.endDate)}.`,
    "",
    "## Load per person (done / open / usually done per sprint)",
    ...health.load.map((p) => `- ${p.name}: ${p.done} / ${p.open} / ${p.typical?.tickets ?? "?"}`),
    "",
    "## Open tickets",
    ...health.unfinished
      .slice(0, 150)
      .map((t) => ticketLine(t, ` (${t.assignee ?? "unassigned"})`)),
    "",
    "## Carried over from earlier sprints",
    ...health.carryOver
      .slice(0, 40)
      .map((t) => ticketLine(t, ` (${t.assignee ?? "unassigned"}, ${t.sprints} sprints)`)),
    "",
    "## Jira vs GitHub drift",
    ...drift
      .filter((d) => d.kind !== "ci-failing")
      .map((d) => `- ${d.key} (${d.assignee ?? "unassigned"}): ${d.message}`),
  ];
  if (reviews) {
    lines.push(
      "",
      "## Review queue",
      ...reviews.pendingByReviewer.map((r) => `- ${r.name}: ${r.count} PRs waiting`),
    );
  }
  return lines.join("\n");
}

export function SprintHubSheet({
  open,
  sprintId,
  sprintName,
  me,
  onClose,
  onOpenIssue,
  onStartThread,
  onJiraChanged,
}: {
  readonly open: boolean;
  readonly sprintId: number | null;
  readonly sprintName: string;
  readonly me: string;
  readonly onClose: () => void;
  readonly onOpenIssue: (key: string) => void;
  /** Starts an agent thread with the prompt, in the current project. */
  readonly onStartThread: (prompt: string) => void;
  readonly onJiraChanged: () => void;
}) {
  const [tab, setTab] = useState<Tab>("today");
  const [tick, setTick] = useState(0);
  const [personId, setPersonId] = useState<string | null>(null);
  const id = open ? sprintId : null;
  const today = useLoad(id === null ? null : `today:${id}`, tick, (r) => fetchToday(id!, r));
  const drift = useLoad(id === null ? null : `drift:${id}`, tick, (r) => fetchDrift(id!, r));
  const health = useLoad(id === null ? null : `health:${id}`, tick, (r) => fetchHealth(id!, r));
  const reviews = useLoad(id === null || tab !== "reviews" ? null : `reviews:${id}`, tick, (r) =>
    fetchReviews(id!, r),
  );
  const nextId = health?.kind === "ready" ? (health.data.nextSprint?.id ?? null) : null;
  const wantNext = id !== null && tab === "next" && nextId !== null;
  const nextHealth = useLoad(wantNext ? `health:${nextId}` : null, tick, (r) =>
    fetchHealth(nextId!, r),
  );
  const nextIssues = useLoad(wantNext ? `issues:${nextId}` : null, tick, (r) =>
    fetchSprintIssues(nextId!, r),
  );
  const people =
    health?.kind === "ready" ? health.data.load.filter((p) => p.accountId !== "unassigned") : [];
  const chosen =
    personId ?? (people.some((p) => p.accountId === me) ? me : (people[0]?.accountId ?? null));
  const person = useLoad(
    id === null || tab !== "people" || chosen === null ? null : `person:${id}:${chosen}`,
    tick,
    (r) => fetchPerson(id!, chosen!, r),
  );
  const changed = () => {
    setTick((n) => n + 1);
    onJiraChanged();
  };
  const openIssue = (key: string) => {
    onClose();
    onOpenIssue(key);
  };

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetPopup
        side="right"
        className="mt-(--workspace-topbar-height) h-[calc(100%-var(--workspace-topbar-height))] max-h-[calc(100%-var(--workspace-topbar-height))] max-w-3xl"
      >
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-col gap-3 border-b p-5 pe-12">
            <SheetTitle>Sprint hub</SheetTitle>
            <SheetDescription>
              {sprintName}
              {health?.kind === "ready" && health.data.sprint.goal
                ? ` · Goal: ${health.data.sprint.goal}`
                : ""}
            </SheetDescription>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={today?.kind !== "ready"}
                onClick={() => {
                  if (today?.kind !== "ready") return;
                  onClose();
                  onStartThread(
                    standupPrompt(today.data, health?.kind === "ready" ? health.data : null),
                  );
                }}
              >
                <MessageSquareTextIcon />
                Draft standup
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={health?.kind !== "ready"}
                onClick={() => {
                  if (health?.kind !== "ready") return;
                  onClose();
                  onStartThread(
                    briefPrompt(
                      health.data,
                      drift?.kind === "ready" ? drift.data.items : [],
                      reviews?.kind === "ready" ? reviews.data : null,
                    ),
                  );
                }}
              >
                <BotIcon />
                Brief me
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Refresh hub"
                onClick={() => setTick((n) => n + 1)}
              >
                <RefreshCwIcon />
              </Button>
            </div>
            <div className="flex flex-wrap gap-1" role="tablist">
              {TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.id}
                  onClick={() => setTab(t.id)}
                  className={cn(
                    "rounded-md px-2.5 py-1 text-sm",
                    tab === t.id
                      ? "bg-muted font-medium"
                      : "text-muted-foreground hover:bg-muted/60",
                  )}
                >
                  {t.label}
                  {t.id === "drift" && drift?.kind === "ready" ? (
                    <span className="ms-1 text-muted-foreground tabular-nums">
                      {drift.data.items.filter((i) => i.kind !== "ci-failing").length}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {tab === "today" ? (
              <Pending loaded={today}>
                {(data) => <TodayTab data={data} onOpen={openIssue} />}
              </Pending>
            ) : tab === "drift" ? (
              <Pending loaded={drift}>
                {(data) => <DriftTab items={data.items} onOpen={openIssue} onChanged={changed} />}
              </Pending>
            ) : tab === "health" ? (
              <Pending loaded={health}>
                {(data) => <HealthTab health={data} onOpen={openIssue} onChanged={changed} />}
              </Pending>
            ) : tab === "reviews" ? (
              <Pending loaded={reviews}>{(data) => <ReviewsTab data={data} />}</Pending>
            ) : tab === "next" ? (
              health?.kind === "ready" && health.data.nextSprint === null ? (
                <p className="text-muted-foreground text-sm">No upcoming sprint on the board.</p>
              ) : (
                <Pending loaded={nextHealth}>
                  {(nh) => (
                    <Pending loaded={nextIssues}>
                      {(ni) => <NextSprintTab health={nh} issues={ni.issues} onOpen={openIssue} />}
                    </Pending>
                  )}
                </Pending>
              )
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap gap-1">
                  {people.map((p) => (
                    <button
                      key={p.accountId}
                      type="button"
                      onClick={() => setPersonId(p.accountId)}
                      className={cn(
                        "rounded-md border px-2 py-1 text-xs",
                        chosen === p.accountId ? "bg-muted font-medium" : "hover:bg-muted/60",
                      )}
                    >
                      {p.name}
                    </button>
                  ))}
                </div>
                <Pending loaded={person}>
                  {(data) => <PersonTab person={data} onOpen={openIssue} />}
                </Pending>
              </div>
            )}
          </div>
        </div>
      </SheetPopup>
    </Sheet>
  );
}
