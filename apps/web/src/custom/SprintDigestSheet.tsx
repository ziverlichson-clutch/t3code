// Personal fork, English only.
/* oxlint-disable t3code/no-untranslated-copy */
/** Custom frontend: the cross-team blockers digest, ready to bring to a sync or paste in Slack. */
import {
  BanIcon,
  CheckIcon,
  CopyIcon,
  HourglassIcon,
  LockOpenIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "~/components/ui/button";
import { Sheet, SheetDescription, SheetPopup, SheetTitle } from "~/components/ui/sheet";

import { type Digest, errorMessage, fetchDigest } from "./sprintApi";

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly sprintId: number; readonly digest: Digest }
  | { readonly kind: "error"; readonly sprintId: number; readonly message: string };

function waitedFor(since: string | null): string {
  if (!since) return "since unknown";
  const days = Math.floor((Date.now() - Date.parse(since)) / 86_400_000);
  return days <= 0 ? "since today" : days === 1 ? "1 day" : `${days} days`;
}

function shortDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
}

/** Slack mrkdwn: one section per blocking team, then waiting and newly unblocked tickets. */
function toSlack(digest: Digest, sprintName: string): string {
  const link = (key: string) => `<${digest.site}/browse/${key}|${key}>`;
  const lines = [`*Cross-team blockers · ${sprintName}*`];
  if (digest.blockedByTeam.length === 0) lines.push("Nothing of ours is blocked by another team.");
  for (const group of digest.blockedByTeam) {
    lines.push("", `*${group.team}* (${group.items.length})`);
    for (const item of group.items) {
      const blocker = item.blocker
        ? ` ← ${link(item.blocker.key)} ${item.blocker.summary} (${item.blocker.status}, ${item.blocker.assignee ?? "unassigned"})`
        : " ← no blocker linked";
      lines.push(
        `• ${link(item.key)} ${item.summary} (${item.assignee ?? "unassigned"}, waiting ${waitedFor(item.since)})${blocker}`,
      );
    }
  }
  if (digest.waiting.length > 0) {
    lines.push("", "*Probably waiting (linked with “relates to”)*");
    for (const item of digest.waiting) {
      const related = item.relatedTo
        .map((r) => `${link(r.key)} (${r.team ?? "no team"})`)
        .join(", ");
      lines.push(
        `• ${link(item.key)} ${item.summary} (${item.assignee ?? "unassigned"}) ↔ ${related}`,
      );
    }
  }
  if (digest.unblocked.length > 0) {
    lines.push("", "*Unblocked, ready to move*");
    for (const item of digest.unblocked) {
      lines.push(
        `• ${link(item.key)} ${item.summary} (${item.assignee ?? "unassigned"}, unblocked ${shortDate(item.unblockedAt)})`,
      );
    }
  }
  return lines.join("\n");
}

function TicketLine({
  ticketKey,
  summary,
  meta,
  onOpen,
}: {
  readonly ticketKey: string;
  readonly summary: string;
  readonly meta: string;
  readonly onOpen: (key: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(ticketKey)}
      className="flex w-full flex-col rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
    >
      <span className="truncate">
        <span className="font-mono text-muted-foreground text-xs">{ticketKey}</span> {summary}
      </span>
      <span className="truncate text-muted-foreground text-xs">{meta}</span>
    </button>
  );
}

export function SprintDigestSheet({
  sprintId,
  sprintName,
  open,
  onClose,
  onOpenIssue,
}: {
  readonly sprintId: number | null;
  readonly sprintName: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onOpenIssue: (key: string) => void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [refreshTick, setRefreshTick] = useState(0);
  const [copied, setCopied] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the digest from the local Jira helper while open
  useEffect(() => {
    if (!open || sprintId === null) return;
    let cancelled = false;
    fetchDigest(sprintId, refreshTick > 0).then(
      (digest) => {
        if (!cancelled) setState({ kind: "ready", sprintId, digest });
      },
      (error: unknown) => {
        if (!cancelled) setState({ kind: "error", sprintId, message: errorMessage(error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, sprintId, refreshTick]);

  const current = state.kind !== "loading" && state.sprintId === sprintId ? state : null;
  const digest = current?.kind === "ready" ? current.digest : null;

  const copy = () => {
    if (!digest) return;
    void navigator.clipboard.writeText(toSlack(digest, sprintName)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <Sheet open={open} onOpenChange={(next) => (next ? undefined : onClose())}>
      <SheetPopup
        side="right"
        className="mt-(--workspace-topbar-height) h-[calc(100%-var(--workspace-topbar-height))] max-h-[calc(100%-var(--workspace-topbar-height))] max-w-xl"
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          <div className="flex flex-col gap-3 border-b p-5 pe-12">
            <SheetTitle>Cross-team blockers</SheetTitle>
            <SheetDescription>
              {sprintName}: our tickets held up by other teams, grouped by the team that holds them.
            </SheetDescription>
            <div className="flex items-center gap-2">
              <Button size="sm" onClick={copy} disabled={!digest}>
                {copied ? <CheckIcon /> : <CopyIcon />}
                {copied ? "Copied" : "Copy for Slack"}
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Refresh digest"
                onClick={() => setRefreshTick((n) => n + 1)}
              >
                <RefreshCwIcon />
              </Button>
            </div>
          </div>
          {current?.kind === "error" ? (
            <p className="p-5 text-muted-foreground text-sm">{current.message}</p>
          ) : digest === null ? (
            <p className="p-5 text-muted-foreground text-sm">Loading…</p>
          ) : (
            <div className="flex flex-col gap-6 p-5">
              {digest.blockedByTeam.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  Nothing of ours is blocked by another team.
                </p>
              ) : (
                digest.blockedByTeam.map((group) => (
                  <section key={group.team} className="flex flex-col gap-1">
                    <h3 className="flex items-center gap-2 font-medium text-sm">
                      <BanIcon className="size-4 text-destructive" aria-hidden />
                      {group.team}
                      <span className="text-muted-foreground">{group.items.length}</span>
                    </h3>
                    <div className="-mx-2 flex flex-col">
                      {group.items.map((item) => (
                        <div
                          key={`${item.key}:${item.blocker?.key ?? "none"}`}
                          className="flex flex-col"
                        >
                          <TicketLine
                            ticketKey={item.key}
                            summary={item.summary}
                            meta={`${item.assignee ?? "Unassigned"} · ${item.status} · waiting ${waitedFor(item.since)}`}
                            onOpen={onOpenIssue}
                          />
                          {item.blocker ? (
                            <div className="ms-4 border-s ps-2">
                              <TicketLine
                                ticketKey={item.blocker.key}
                                summary={item.blocker.summary}
                                meta={`${item.blocker.linkedAs ? `${item.blocker.linkedAs} · ` : "blocker · "}${item.blocker.assignee ?? "Unassigned"} · ${item.blocker.status}`}
                                onOpen={onOpenIssue}
                              />
                            </div>
                          ) : (
                            <p className="ms-6 text-muted-foreground text-xs">No blocker linked</p>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                ))
              )}
              {digest.waiting.length > 0 ? (
                <section className="flex flex-col gap-1">
                  <h3 className="flex items-center gap-2 font-medium text-sm">
                    <HourglassIcon className="size-4 text-warning" aria-hidden />
                    Probably waiting
                    <span className="text-muted-foreground">{digest.waiting.length}</span>
                  </h3>
                  <div className="-mx-2 flex flex-col">
                    {digest.waiting.map((item) => (
                      <TicketLine
                        key={item.key}
                        ticketKey={item.key}
                        summary={item.summary}
                        meta={`${item.assignee ?? "Unassigned"} · relates to ${item.relatedTo
                          .map((r) => `${r.key} (${r.team ?? "no team"})`)
                          .join(", ")}`}
                        onOpen={onOpenIssue}
                      />
                    ))}
                  </div>
                </section>
              ) : null}
              {digest.unblocked.length > 0 ? (
                <section className="flex flex-col gap-1">
                  <h3 className="flex items-center gap-2 font-medium text-sm">
                    <LockOpenIcon className="size-4 text-success" aria-hidden />
                    Unblocked, ready to move
                    <span className="text-muted-foreground">{digest.unblocked.length}</span>
                  </h3>
                  <div className="-mx-2 flex flex-col">
                    {digest.unblocked.map((item) => (
                      <TicketLine
                        key={item.key}
                        ticketKey={item.key}
                        summary={item.summary}
                        meta={`${item.assignee ?? "Unassigned"} · ${item.status} · unblocked ${shortDate(item.unblockedAt)}`}
                        onOpen={onOpenIssue}
                      />
                    ))}
                  </div>
                </section>
              ) : null}
            </div>
          )}
        </div>
      </SheetPopup>
    </Sheet>
  );
}
