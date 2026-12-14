// Personal fork, English only.
/* oxlint-disable t3code/no-untranslated-copy */
/** Custom frontend: a right-hand sheet with one Jira ticket's details. */
import { ExternalLinkIcon, MessageSquarePlusIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { Sheet, SheetDescription, SheetPopup, SheetTitle } from "~/components/ui/sheet";
import { PULL_REQUEST_STATE_PRESENTATION } from "~/components/pullRequest/pullRequestIcons";
import { m } from "~/i18n/messages";

import { openWebLinkInApp } from "./sprintRoom";

import {
  errorMessage,
  fetchIssue,
  type IssueDetails,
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
}: {
  readonly issueKey: string | null;
  readonly onOpenIssue: (key: string) => void;
  readonly onClose: () => void;
  readonly onStartThread: (prompt: string) => void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [refreshTick, setRefreshTick] = useState(0);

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
                <Button
                  size="sm"
                  onClick={() =>
                    onStartThread(`${issue.key}: ${issue.summary}\n\n${issue.url}\n\n`)
                  }
                >
                  <MessageSquarePlusIcon />
                  Start thread
                </Button>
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
