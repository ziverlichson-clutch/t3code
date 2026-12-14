// Personal fork, English only.
/* oxlint-disable t3code/no-untranslated-copy */
/**
 * Custom frontend: "My sprint" in the sidebar. Lists my open Jira sprint tickets from the local
 * helper in tools/jira-sprint-proxy, and starts a thread for a ticket in a new worktree.
 */
import { ChevronRightIcon, ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

const PROXY_URL = "http://127.0.0.1:47621/my-sprint";
const POLL_MS = 5 * 60_000;
const COLLAPSED_KEY = "custom:sprint-section-collapsed";

interface SprintIssue {
  readonly key: string;
  readonly summary: string;
  readonly status: string;
  readonly statusCategory: string;
  readonly type: string;
}

interface SprintPayload {
  readonly site: string;
  readonly sprint: { readonly name: string; readonly endDate: string | null } | null;
  readonly issues: ReadonlyArray<SprintIssue>;
}

type LoadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly data: SprintPayload }
  | { readonly kind: "error"; readonly message: string };

const STATUS_DOT: Record<string, string> = {
  new: "bg-muted-foreground/50",
  indeterminate: "bg-info",
  done: "bg-success",
};

export function SidebarSprintSection({
  onStartThread,
}: {
  /** Starts a thread in the current project; the prompt names the ticket. */
  readonly onStartThread: (prompt: string) => void;
}) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");
  const [refreshTick, setRefreshTick] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the local Jira helper; the list is external state
  useEffect(() => {
    let cancelled = false;
    const load = async (refresh: boolean) => {
      try {
        const response = await fetch(refresh ? `${PROXY_URL}?refresh=1` : PROXY_URL);
        const body = (await response.json()) as SprintPayload | { error: string };
        if (cancelled) return;
        if ("error" in body) setState({ kind: "error", message: body.error });
        else setState({ kind: "ready", data: body });
      } catch {
        if (!cancelled) {
          setState({
            kind: "error",
            message: "Jira helper isn't running (tools/jira-sprint-proxy).",
          });
        }
      }
    };
    void load(refreshTick > 0);
    const timer = window.setInterval(() => void load(false), POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [refreshTick]);

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
  };

  const open =
    state.kind === "ready" ? state.data.issues.filter((i) => i.statusCategory !== "done") : [];
  const title = state.kind === "ready" && state.data.sprint ? state.data.sprint.name : "My sprint";

  return (
    <div className="shrink-0 border-t border-sidebar-border px-2 pt-2 pb-1">
      <div className="flex items-center gap-1 px-1">
        <button
          type="button"
          onClick={toggle}
          className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-medium text-sidebar-muted-foreground hover:text-sidebar-foreground"
          aria-expanded={!collapsed}
        >
          <ChevronRightIcon
            className={cn("size-3.5 shrink-0 transition-transform", !collapsed && "rotate-90")}
            aria-hidden
          />
          <span className="truncate">{title}</span>
          {state.kind === "ready" ? (
            <span className="tabular-nums opacity-70">{open.length}</span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={() => setRefreshTick((n) => n + 1)}
          className="rounded p-1 text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
          aria-label="Refresh sprint tickets"
        >
          <RefreshCwIcon className="size-3" aria-hidden />
        </button>
      </div>
      {collapsed ? null : (
        <ul className="mt-1 max-h-56 overflow-y-auto">
          {state.kind === "loading" ? (
            <li className="px-2 py-1 text-xs text-sidebar-muted-foreground">Loading…</li>
          ) : state.kind === "error" ? (
            <li className="px-2 py-1 text-xs text-sidebar-muted-foreground">{state.message}</li>
          ) : open.length === 0 ? (
            <li className="px-2 py-1 text-xs text-sidebar-muted-foreground">
              Nothing open in this sprint.
            </li>
          ) : (
            open.map((issue) => {
              const url = `${state.data.site}/browse/${issue.key}`;
              return (
                <li
                  key={issue.key}
                  className="group flex items-center gap-1 rounded-md hover:bg-sidebar-row-hover"
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left text-xs"
                    aria-label={`Start a thread for ${issue.key}: ${issue.summary} (${issue.status})`}
                    onClick={() => onStartThread(`${issue.key}: ${issue.summary}\n\n${url}\n\n`)}
                  >
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        STATUS_DOT[issue.statusCategory] ?? STATUS_DOT.new,
                      )}
                      aria-label={issue.status}
                    />
                    <span className="shrink-0 font-mono text-2xs text-sidebar-muted-foreground">
                      {issue.key}
                    </span>
                    <span className="truncate text-sidebar-foreground">{issue.summary}</span>
                  </button>
                  <a
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="hidden shrink-0 p-1 text-sidebar-muted-foreground group-hover:block hover:text-sidebar-foreground"
                    aria-label={`Open ${issue.key} in Jira`}
                  >
                    <ExternalLinkIcon className="size-3" aria-hidden />
                  </a>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
}
