// Personal fork, English only.
/* oxlint-disable t3code/no-untranslated-copy */
/** Custom frontend: a right-hand sheet with one Jira ticket's details. */
import {
  BanIcon,
  ExternalLinkIcon,
  HourglassIcon,
  LockOpenIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { Sheet, SheetDescription, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { PULL_REQUEST_STATE_PRESENTATION } from "~/components/pullRequest/pullRequestIcons";
import { m } from "~/i18n/messages";

import type { RepoRef } from "./repoProjects";
import { openWebLinkInApp, useSprintConfig } from "./sprintRoom";

import {
  errorMessage,
  fetchIssue,
  addBlocker,
  type DeliveryGroup,
  type DependencyRef,
  fetchTransitions,
  type IssueDetails,
  type Transition,
  transitionIssue,
  type LinkedIssue,
  type PullRequest,
  STATUS_DOT,
  type TextBlock,
} from "./sprintApi";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly key: string; readonly issue: IssueDetails }
  | { readonly kind: "error"; readonly key: string; readonly message: string };

function formatDate(iso: string | null): string {
  if (!iso) return "None";
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function Blocks({ blocks }: { readonly blocks: ReadonlyArray<TextBlock> }) {
  if (blocks.length === 0) return <p className="text-muted-foreground text-sm">No description.</p>;
  return (
    <div className="flex flex-col gap-1.5 text-sm leading-relaxed">
      {blocks.map((block) => {
        const indent = { paddingInlineStart: `${block.depth * 16}px` };
        if (block.kind === "h") {
          return (
            <p key={block.id} className="mt-2 font-semibold" style={indent}>
              {block.text}
            </p>
          );
        }
        if (block.kind === "code") {
          return (
            <pre
              key={block.id}
              className="overflow-x-auto rounded-md bg-muted px-2 py-1.5 font-mono text-xs"
              style={indent}
            >
              {block.text}
            </pre>
          );
        }
        return (
          <p
            key={block.id}
            className={cn("whitespace-pre-wrap break-words", block.kind === "li" && "ps-3")}
            style={indent}
          >
            {block.kind === "li" ? "• " : null}
            {block.text}
          </p>
        );
      })}
    </div>
  );
}

function LinkedRow({
  issue,
  label,
  onOpen,
}: {
  readonly issue: LinkedIssue;
  readonly label?: string;
  readonly onOpen: (key: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(issue.key)}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
    >
      {label ? <span className="w-24 shrink-0 text-muted-foreground text-xs">{label}</span> : null}
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          STATUS_DOT[issue.statusCategory] ?? STATUS_DOT.new,
        )}
      />
      <span className="shrink-0 font-mono text-muted-foreground text-xs">{issue.key}</span>
      <span className="min-w-0 flex-1 truncate">{issue.summary}</span>
      <span className="shrink-0 text-muted-foreground text-xs">{issue.status}</span>
    </button>
  );
}

const REVIEW_LABEL: Record<NonNullable<PullRequest["review"]>, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  REVIEW_REQUIRED: "Review required",
};

function PullRequestRow({
  pr,
  onOpen,
}: {
  readonly pr: PullRequest;
  readonly onOpen: (url: string) => void;
}) {
  const presentation = PULL_REQUEST_STATE_PRESENTATION[pr.state];
  const Icon = presentation.Icon;
  const meta = [
    m(presentation.label),
    pr.state === "open" && pr.review ? REVIEW_LABEL[pr.review] : null,
    pr.author,
    formatDate(pr.mergedAt ?? pr.updatedAt),
  ].filter(Boolean);
  return (
    <button
      type="button"
      onClick={() => onOpen(pr.url)}
      className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
    >
      <Icon className={cn("mt-0.5 size-4 shrink-0", presentation.toneClassName)} aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{pr.title}</span>
        <span className="truncate text-muted-foreground text-xs">
          {pr.repo}#{pr.number} · {meta.join(" · ")}
        </span>
      </span>
    </button>
  );
}

function DependencyRow({
  dep,
  onOpen,
}: {
  readonly dep: DependencyRef;
  readonly onOpen: (key: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(dep.key)}
      className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted"
    >
      <span
        className={cn(
          "mt-1.5 size-1.5 shrink-0 rounded-full",
          STATUS_DOT[dep.statusCategory] ?? STATUS_DOT.new,
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">
          <span className="font-mono text-muted-foreground text-xs">{dep.key}</span> {dep.summary}
        </span>
        <span className="truncate text-muted-foreground text-xs">
          {[dep.team ?? "No team", dep.status, dep.assignee ?? "Unassigned"].join(" · ")}
        </span>
      </span>
    </button>
  );
}

const LAST_REPO_KEY = "custom:sprint-last-repo";

/**
 * One button per team repo. The repo of the ticket's most recent PR is the primary one; with
 * no PRs, the repo last picked here is.
 */
function StartThreadButtons({
  issue,
  repos,
  onStart,
}: {
  readonly issue: IssueDetails;
  readonly repos: { readonly owner: string; readonly repos: ReadonlyArray<string> } | null;
  readonly onStart: (repo: RepoRef | null) => void;
}) {
  if (repos === null || repos.repos.length === 0) {
    return (
      <Button size="sm" onClick={() => onStart(null)}>
        <MessageSquarePlusIcon />
        Start thread
      </Button>
    );
  }
  const fromPrs = issue.pullRequests.find((pr) => repos.repos.includes(pr.repo))?.repo;
  const lastPicked = localStorage.getItem(LAST_REPO_KEY);
  const suggested =
    fromPrs ?? (lastPicked && repos.repos.includes(lastPicked) ? lastPicked : repos.repos[0]);
  return (
    <>
      {repos.repos.map((repo) => (
        <Button
          key={repo}
          size="sm"
          variant={repo === suggested ? "default" : "outline"}
          aria-label={`Start a thread for ${issue.key} in ${repo}${repo === fromPrs ? ", where its pull requests are" : ""}`}
          onClick={() => {
            localStorage.setItem(LAST_REPO_KEY, repo);
            onStart({ owner: repos.owner, repo });
          }}
        >
          <MessageSquarePlusIcon />
          Thread in {repo}
        </Button>
      ))}
    </>
  );
}

/** A Jira write behind a second click, with its own busy and error state. */
function ConfirmButton({
  label,
  confirmLabel,
  run,
  onDone,
}: {
  readonly label: string;
  readonly confirmLabel: string;
  readonly run: () => Promise<void>;
  readonly onDone: () => void;
}) {
  const [phase, setPhase] = useState<"idle" | "confirm" | "busy">("idle");
  const [error, setError] = useState<string | null>(null);
  const click = () => {
    if (phase === "idle") {
      setPhase("confirm");
      setError(null);
      return;
    }
    if (phase !== "confirm") return;
    setPhase("busy");
    run().then(
      () => {
        setPhase("idle");
        onDone();
      },
      (cause: unknown) => {
        setPhase("idle");
        setError(errorMessage(cause));
      },
    );
  };
  return (
    <span className="flex shrink-0 flex-col items-end gap-0.5">
      <Button
        size="xs"
        variant={phase === "confirm" ? "default" : "outline"}
        disabled={phase === "busy"}
        onClick={click}
        onBlur={() => setPhase((p) => (p === "confirm" ? "idle" : p))}
      >
        {phase === "busy" ? "Saving…" : phase === "confirm" ? confirmLabel : label}
      </Button>
      {error ? <span className="max-w-48 text-destructive text-xs">{error}</span> : null}
    </span>
  );
}

/** Moves a ticket whose blocked status is stale, through the ticket's own workflow transitions. */
function StatusFix({
  issue,
  onChanged,
}: {
  readonly issue: IssueDetails;
  readonly onChanged: () => void;
}) {
  const [transitions, setTransitions] = useState<ReadonlyArray<Transition> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () =>
    fetchTransitions(issue.key).then(
      (data) => setTransitions(data.transitions),
      (cause: unknown) => setError(errorMessage(cause)),
    );
  if (transitions === null) {
    return (
      <div className="flex flex-col gap-1">
        <Button size="xs" variant="outline" className="self-start" onClick={() => void load()}>
          Move out of {issue.status}…
        </Button>
        {error ? <span className="text-destructive text-xs">{error}</span> : null}
      </div>
    );
  }
  const options = transitions.filter((t) => t.to !== issue.status && t.toCategory !== "done");
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground text-xs">Move to</span>
      {options.map((t) => (
        <ConfirmButton
          key={t.id}
          label={t.to}
          confirmLabel={`Move to ${t.to}?`}
          run={() => transitionIssue({ issueKey: issue.key, transitionId: t.id })}
          onDone={onChanged}
        />
      ))}
    </div>
  );
}

/** Other teams' open tickets this one may depend on: same epic, same delivery. */
function blockerCandidates(
  issue: IssueDetails,
  delivery: DeliveryGroup | null,
): ReadonlyArray<DependencyRef> {
  const seen = new Set([issue.key, ...issue.blocking.blockers.map((b) => b.key)]);
  const out: DependencyRef[] = [];
  const push = (dep: DependencyRef) => {
    if (seen.has(dep.key) || dep.statusCategory === "done") return;
    seen.add(dep.key);
    out.push(dep);
  };
  for (const dep of issue.blocking.waitingOn) push(dep);
  for (const group of issue.epicOtherTeams) {
    for (const other of group.issues) {
      push({ ...other, relation: "same epic", team: group.team, otherTeam: true });
    }
  }
  for (const ticket of delivery?.tickets ?? []) {
    if (!ticket.ownTeam) push({ ...ticket, relation: "same delivery", otherTeam: true });
  }
  return out;
}

function AddBlocker({
  issue,
  delivery,
  onOpen,
  onChanged,
}: {
  readonly issue: IssueDetails;
  readonly delivery: DeliveryGroup | null;
  readonly onOpen: (key: string) => void;
  readonly onChanged: () => void;
}) {
  const [typedKey, setTypedKey] = useState("");
  const candidates = blockerCandidates(issue, delivery);
  const typed = typedKey.trim().toUpperCase();
  const typedValid = /^[A-Z][A-Z0-9_]+-\d+$/.test(typed) && typed !== issue.key;
  return (
    <details className="-mx-2">
      <summary className="cursor-pointer list-none rounded-md px-2 py-1 text-muted-foreground text-xs hover:bg-muted">
        Add a blocker…
      </summary>
      <div className="flex flex-col gap-1 pt-1">
        <div className="flex items-center gap-2 px-2">
          <input
            value={typedKey}
            onChange={(event) => setTypedKey(event.target.value)}
            placeholder="Ticket key, e.g. CLUT-123"
            aria-label="Blocker ticket key"
            className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 font-mono text-xs"
          />
          {typedValid ? (
            <ConfirmButton
              label="Blocked by this"
              confirmLabel={`Blocked by ${typed}?`}
              run={() => addBlocker({ issueKey: issue.key, blockerKey: typed })}
              onDone={() => {
                setTypedKey("");
                onChanged();
              }}
            />
          ) : null}
        </div>
        {candidates.length === 0 ? (
          <p className="px-2 text-muted-foreground text-xs">
            No other team has open work in this epic or delivery.
          </p>
        ) : (
          <>
            <p className="px-2 text-muted-foreground text-xs">
              Other teams' open work in this epic or delivery
            </p>
            {candidates.slice(0, 15).map((dep) => (
              <div key={dep.key} className="flex items-center gap-1 pe-2">
                <div className="min-w-0 flex-1">
                  <DependencyRow dep={dep} onOpen={onOpen} />
                </div>
                <ConfirmButton
                  label="Blocked by this"
                  confirmLabel="Confirm"
                  run={() => addBlocker({ issueKey: issue.key, blockerKey: dep.key })}
                  onDone={onChanged}
                />
              </div>
            ))}
          </>
        )}
      </div>
    </details>
  );
}

/** Blockers, likely cross-team waits, Jira hygiene notes and fixes, and other teams' work. */
function Dependencies({
  issue,
  delivery,
  onOpen,
  onChanged,
}: {
  readonly issue: IssueDetails;
  readonly delivery: DeliveryGroup | null;
  readonly onOpen: (key: string) => void;
  readonly onChanged: () => void;
}) {
  const { blocking, epicOtherTeams } = issue;
  if (issue.statusCategory === "done") return null;
  const unblockedBy = blocking.resolvedBlockers.filter(
    (b) => b.otherTeam || blocking.statusSaysBlocked,
  );
  const headline =
    blocking.level === "blocked" && blocking.external
      ? {
          Icon: BanIcon,
          tone: "border-destructive/40 bg-destructive/5",
          text: "Blocked by another team",
        }
      : blocking.level === "blocked"
        ? {
            Icon: BanIcon,
            tone: "border-border bg-muted/40",
            text: "Blocked by a teammate's ticket",
          }
        : blocking.level === "waiting"
          ? {
              Icon: HourglassIcon,
              tone: "border-warning/40 bg-warning/5",
              text: "Likely waiting on another team",
            }
          : blocking.level === "unblocked"
            ? {
                Icon: LockOpenIcon,
                tone: "border-success/40 bg-success/5",
                text: `Unblocked: ${unblockedBy.map((b) => b.key).join(", ")} done${
                  blocking.unblockedAt ? ` on ${formatDate(blocking.unblockedAt)}` : ""
                }`,
              }
            : null;
  const otherTeamCount = epicOtherTeams.reduce((n, t) => n + t.issues.length, 0);
  const staleStatus = blocking.statusSaysBlocked && blocking.blockers.length === 0;
  return (
    <Section title="Dependencies">
      {headline ? (
        <div className={cn("flex flex-col gap-1.5 rounded-lg border p-3", headline.tone)}>
          <p className="flex items-center gap-2 font-medium text-sm">
            <headline.Icon className="size-4 shrink-0" aria-hidden />
            {headline.text}
          </p>
          {blocking.notes.map((note) => (
            <p key={note} className="text-muted-foreground text-xs">
              {note}
            </p>
          ))}
          {staleStatus ? <StatusFix issue={issue} onChanged={onChanged} /> : null}
        </div>
      ) : (
        blocking.notes.map((note) => (
          <p key={note} className="text-muted-foreground text-xs">
            {note}
          </p>
        ))
      )}
      {blocking.blockers.length > 0 ? (
        <div className="-mx-2 flex flex-col">
          <p className="px-2 text-muted-foreground text-xs">Is blocked by</p>
          {blocking.blockers.map((dep) => (
            <DependencyRow key={dep.key} dep={dep} onOpen={onOpen} />
          ))}
        </div>
      ) : null}
      {blocking.waitingOn.length > 0 ? (
        <div className="-mx-2 flex flex-col">
          <p className="px-2 text-muted-foreground text-xs">Related open work in other teams</p>
          {blocking.waitingOn.map((dep) => (
            <div key={dep.key} className="flex items-center gap-1 pe-2">
              <div className="min-w-0 flex-1">
                <DependencyRow dep={dep} onOpen={onOpen} />
              </div>
              <ConfirmButton
                label="Make it a blocker"
                confirmLabel={`Replace “${dep.relation}”?`}
                run={() =>
                  addBlocker({
                    issueKey: issue.key,
                    blockerKey: dep.key,
                    replaceLinkId: dep.linkId ?? null,
                  })
                }
                onDone={onChanged}
              />
            </div>
          ))}
        </div>
      ) : null}
      <AddBlocker issue={issue} delivery={delivery} onOpen={onOpen} onChanged={onChanged} />
      {otherTeamCount > 0 ? (
        <details className="group -mx-2">
          <summary className="cursor-pointer list-none rounded-md px-2 py-1 text-muted-foreground text-xs hover:bg-muted">
            Other teams in this epic:{" "}
            {epicOtherTeams.map((t) => `${t.team} (${t.issues.length})`).join(", ")}
          </summary>
          <div className="flex flex-col">
            {epicOtherTeams.flatMap((t) =>
              t.issues.slice(0, 8).map((other) => (
                <DependencyRow
                  key={other.key}
                  dep={{
                    ...other,
                    relation: "same epic",
                    team: t.team,
                    otherTeam: true,
                  }}
                  onOpen={onOpen}
                />
              )),
            )}
          </div>
        </details>
      ) : null}
    </Section>
  );
}

/** Where the ticket sits: what it belongs to, and the work items under it. */
function Hierarchy({
  issue,
  onOpen,
}: {
  readonly issue: IssueDetails;
  readonly onOpen: (key: string) => void;
}) {
  const parents = [
    ...(issue.parent ? [{ ...issue.parent, label: "Parent" }] : []),
    ...issue.implementsDeliveries.map((d) => ({ ...d, label: "Implements" })),
  ];
  const children = issue.children?.issues ?? [];
  if (parents.length === 0 && children.length === 0) return null;
  const done = children.filter((c) => c.statusCategory === "done").length;
  return (
    <Section title="Hierarchy">
      {parents.length > 0 ? (
        <div className="-mx-2 flex flex-col">
          {parents.map((p) => (
            <LinkedRow key={`${p.label}:${p.key}`} issue={p} label={p.label} onOpen={onOpen} />
          ))}
        </div>
      ) : null}
      {children.length > 0 ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 text-xs">
            <span className="text-muted-foreground">
              {issue.children?.relation} · {done}/{children.length} done
            </span>
            <span className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
              <span
                className="block h-full rounded-full bg-success"
                style={{ width: `${Math.round((done / children.length) * 100)}%` }}
              />
            </span>
          </div>
          <div className="-mx-2 flex flex-col border-s ps-1 ms-2">
            {children
              .toSorted(
                (a, b) =>
                  (a.statusCategory === "done" ? 1 : 0) - (b.statusCategory === "done" ? 1 : 0),
              )
              .map((child) => (
                <DependencyRow
                  key={child.key}
                  dep={{
                    ...child,
                    relation: issue.children?.relation ?? "child",
                    otherTeam: false,
                  }}
                  onOpen={onOpen}
                />
              ))}
          </div>
        </div>
      ) : null}
    </Section>
  );
}

/** The Product Delivery or epic this ticket is part of, with every team's share of it. */
function DeliverySection({
  delivery,
  selfKey,
  onOpen,
}: {
  readonly delivery: DeliveryGroup;
  readonly selfKey: string;
  readonly onOpen: (key: string) => void;
}) {
  const others = delivery.tickets.filter((t) => t.key !== selfKey && t.statusCategory !== "done");
  return (
    <Section title={delivery.kind}>
      <button
        type="button"
        onClick={() => onOpen(delivery.key)}
        className="-mx-2 flex flex-col rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
      >
        <span className="truncate">
          <span className="font-mono text-muted-foreground text-xs">{delivery.key}</span>{" "}
          {delivery.summary}
        </span>
        {delivery.initiative ? (
          <span className="truncate text-muted-foreground text-xs">
            Initiative: {delivery.initiative.summary || delivery.initiative.key}
          </span>
        ) : null}
      </button>
      <div className="flex flex-wrap gap-1.5">
        {delivery.teams.map((team) => (
          <span
            key={team.team}
            className={cn(
              "rounded-md border px-1.5 py-0.5 text-xs",
              team.ownTeam ? "bg-muted/40" : team.open > 0 ? "border-info/40 bg-info/5" : "",
            )}
          >
            {team.team} {team.open} open / {team.total}
          </span>
        ))}
      </div>
      {others.length > 0 ? (
        <details className="-mx-2">
          <summary className="cursor-pointer list-none rounded-md px-2 py-1 text-muted-foreground text-xs hover:bg-muted">
            {others.length} other open ticket{others.length === 1 ? "" : "s"} in this{" "}
            {delivery.kind.toLowerCase()}
          </summary>
          <div className="flex flex-col">
            {others.slice(0, 30).map((t) => (
              <DependencyRow
                key={t.key}
                dep={{ ...t, relation: "same delivery", otherTeam: !t.ownTeam }}
                onOpen={onOpen}
              />
            ))}
          </div>
        </details>
      ) : null}
    </Section>
  );
}

function Section({
  title,
  children,
}: {
  readonly title: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">{title}</h3>
      {children}
    </section>
  );
}

export function SprintTicketSheet({
  issueKey,
  onOpenIssue,
  onClose,
  onStartThread,
  deliveries,
  onJiraChanged,
}: {
  readonly issueKey: string | null;
  readonly onOpenIssue: (key: string) => void;
  readonly onClose: () => void;
  readonly onStartThread: (prompt: string, repo: RepoRef | null) => void;
  /** The sprint's delivery groups, to place this ticket in its Product Delivery or epic. */
  readonly deliveries: ReadonlyArray<DeliveryGroup>;
  /** Called after a Jira write here, so the sprint list can reload. */
  readonly onJiraChanged: () => void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [refreshTick, setRefreshTick] = useState(0);
  const config = useSprintConfig();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the ticket from the local Jira helper
  useEffect(() => {
    if (issueKey === null) return;
    let cancelled = false;
    fetchIssue(issueKey, refreshTick > 0).then(
      (issue) => {
        if (!cancelled) setState({ kind: "ready", key: issueKey, issue });
      },
      (error: unknown) => {
        if (!cancelled) setState({ kind: "error", key: issueKey, message: errorMessage(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [issueKey, refreshTick]);

  // A ticket that hasn't answered yet reads as loading, even while the previous one is shown.
  const current = state.kind !== "loading" && state.key === issueKey ? state : null;
  const issue = current?.kind === "ready" ? current.issue : null;
  const loadError = current?.kind === "error" ? current.message : null;
  const delivery =
    issue === null
      ? null
      : (deliveries.find((d) => d.tickets.some((t) => t.key === issue.key)) ??
        deliveries.find((d) => d.key === issue.parent?.key) ??
        null);

  return (
    <Sheet open={issueKey !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetPopup
        side="right"
        // Starts below T3's top bar (on every platform), so the bar's buttons don't cover the close button.
        className="mt-(--workspace-topbar-height) h-[calc(100%-var(--workspace-topbar-height))] max-h-[calc(100%-var(--workspace-topbar-height))] max-w-xl"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex flex-col gap-3 border-b p-5 pe-12">
            <div className="flex items-center gap-2 text-muted-foreground text-xs">
              <span className="font-mono">{issueKey}</span>
              {issue ? (
                <>
                  <span>·</span>
                  <span>{issue.type}</span>
                  {issue.parent ? (
                    <>
                      <span>·</span>
                      <button
                        type="button"
                        className="truncate hover:text-foreground hover:underline"
                        onClick={() => onOpenIssue(issue.parent!.key)}
                      >
                        {issue.parent.summary || issue.parent.key}
                      </button>
                    </>
                  ) : null}
                </>
              ) : null}
            </div>
            <SheetTitle>
              {issue ? issue.summary : loadError !== null ? "Couldn't load ticket" : "Loading…"}
            </SheetTitle>
            <SheetDescription className="sr-only">Jira ticket details</SheetDescription>
            {issue ? (
              <div className="flex flex-wrap items-center gap-2">
                <StartThreadButtons
                  issue={issue}
                  repos={config?.github ?? null}
                  onStart={(repo) =>
                    onStartThread(`${issue.key}: ${issue.summary}\n\n${issue.url}\n\n`, repo)
                  }
                />
                <Button
                  size="sm"
                  variant="outline"
                  render={<a href={issue.url} target="_blank" rel="noreferrer" />}
                >
                  <ExternalLinkIcon />
                  Open in Jira
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Refresh ticket"
                  onClick={() => setRefreshTick((n) => n + 1)}
                >
                  <RefreshCwIcon />
                </Button>
              </div>
            ) : null}
          </div>
          {loadError !== null ? (
            <p className="p-5 text-muted-foreground text-sm">{loadError}</p>
          ) : issue === null ? null : (
            <div className="flex flex-col gap-6 p-5">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border bg-muted/40 p-4 text-sm">
                {(
                  [
                    [
                      "Status",
                      <span key="s" className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            STATUS_DOT[issue.statusCategory] ?? STATUS_DOT.new,
                          )}
                        />
                        {issue.status}
                      </span>,
                    ],
                    ["Assignee", issue.assignee?.name ?? "Unassigned"],
                    ["Priority", issue.priority ?? "None"],
                    ["Story points", issue.points ?? "None"],
                    ["Reporter", issue.reporter?.name ?? "None"],
                    ["Updated", formatDate(issue.updated)],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="flex min-w-0 flex-col gap-0.5">
                    <dt className="text-muted-foreground text-xs">{label}</dt>
                    <dd className="truncate">{value}</dd>
                  </div>
                ))}
                {issue.labels.length > 0 ? (
                  <div className="col-span-2 flex flex-wrap gap-1">
                    {issue.labels.map((label) => (
                      <span key={label} className="rounded bg-muted px-1.5 py-0.5 text-xs">
                        {label}
                      </span>
                    ))}
                  </div>
                ) : null}
              </dl>
              <Hierarchy issue={issue} onOpen={onOpenIssue} />
              <Dependencies
                issue={issue}
                delivery={delivery}
                onOpen={onOpenIssue}
                onChanged={() => {
                  setRefreshTick((n) => n + 1);
                  onJiraChanged();
                }}
              />
              {delivery ? (
                <DeliverySection delivery={delivery} selfKey={issue.key} onOpen={onOpenIssue} />
              ) : null}
              <Section title="Description">
                <Blocks blocks={issue.description} />
              </Section>
              <Section title={`Pull requests (${issue.pullRequests.length})`}>
                {issue.pullRequestsError !== null ? (
                  <p className="text-muted-foreground text-sm">{issue.pullRequestsError}</p>
                ) : issue.pullRequests.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    No PR mentions {issue.key} in its title or description.
                  </p>
                ) : (
                  <div className="-mx-2 flex flex-col">
                    {issue.pullRequests.map((pr) => (
                      <PullRequestRow
                        key={pr.url}
                        pr={pr}
                        onOpen={(url) => {
                          onClose();
                          openWebLinkInApp(url);
                        }}
                      />
                    ))}
                  </div>
                )}
              </Section>
              {issue.subtasks.length > 0 ? (
                <Section title={`Subtasks (${issue.subtasks.length})`}>
                  <div className="-mx-2 flex flex-col">
                    {issue.subtasks.map((sub) => (
                      <LinkedRow key={sub.key} issue={sub} onOpen={onOpenIssue} />
                    ))}
                  </div>
                </Section>
              ) : null}
              {issue.links.length > 0 ? (
                <Section title={`Linked work (${issue.links.length})`}>
                  <div className="-mx-2 flex flex-col">
                    {issue.links.map((link) => (
                      <LinkedRow
                        key={`${link.relation}:${link.key}`}
                        issue={link}
                        label={link.relation}
                        onOpen={onOpenIssue}
                      />
                    ))}
                  </div>
                </Section>
              ) : null}
              <Section title={`Comments (${issue.comments.length})`}>
                {issue.comments.length === 0 ? (
                  <p className="text-muted-foreground text-sm">No comments.</p>
                ) : (
                  <div className="flex flex-col gap-4">
                    {issue.comments.map((comment) => (
                      <div key={comment.id} className="flex flex-col gap-1">
                        <div className="flex items-baseline gap-2 text-xs">
                          <span className="font-medium">{comment.author}</span>
                          <span className="text-muted-foreground">
                            {formatDate(comment.created)}
                          </span>
                        </div>
                        <Blocks blocks={comment.body} />
                      </div>
                    ))}
                  </div>
                )}
              </Section>
            </div>
          )}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
