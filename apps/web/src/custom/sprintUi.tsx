// Personal fork, English only.
/* oxlint-disable t3code/no-untranslated-copy */
/** Custom frontend: small pieces shared by the sprint panels. */
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

import { errorMessage, fetchTransitions, type Transition, transitionIssue } from "./sprintApi";

/** A Jira write behind a second click, with its own busy and error state. */
export function ConfirmButton({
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

/**
 * The ticket's own workflow transitions that match `want`, each behind a confirm click. Loads
 * them on first click, since every ticket's workflow can differ.
 */
export function TransitionPicker({
  issueKey,
  currentStatus,
  label,
  want,
  onChanged,
}: {
  readonly issueKey: string;
  readonly currentStatus: string;
  readonly label: string;
  readonly want: (transition: Transition) => boolean;
  readonly onChanged: () => void;
}) {
  const [transitions, setTransitions] = useState<ReadonlyArray<Transition> | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (transitions === null) {
    return (
      <span className="flex flex-col gap-0.5">
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void fetchTransitions(issueKey).then(
              (data) => setTransitions(data.transitions),
              (cause: unknown) => setError(errorMessage(cause)),
            )
          }
        >
          {label}
        </Button>
        {error ? <span className="text-destructive text-xs">{error}</span> : null}
      </span>
    );
  }
  const options = transitions.filter((t) => t.to !== currentStatus && want(t));
  if (options.length === 0) {
    return <span className="text-muted-foreground text-xs">No matching transition</span>;
  }
  return (
    <span className="flex flex-wrap items-center gap-1">
      {options.map((t) => (
        <ConfirmButton
          key={t.id}
          label={t.to}
          confirmLabel={`Move to ${t.to}?`}
          run={() => transitionIssue({ issueKey, transitionId: t.id })}
          onDone={onChanged}
        />
      ))}
    </span>
  );
}

/** A ticket key that opens the ticket panel. */
export function TicketKey({
  ticketKey,
  onOpen,
}: {
  readonly ticketKey: string;
  readonly onOpen: (key: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onOpen(ticketKey)}
      className="shrink-0 font-mono text-muted-foreground text-xs hover:text-foreground hover:underline"
    >
      {ticketKey}
    </button>
  );
}

/** A small row icon that explains itself on hover (and to screen readers). */
export function IconHint({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={<span className="flex shrink-0 items-center" aria-label={label} role="img" />}
      label={label}
    >
      {children}
    </SharedTooltipTrigger>
  );
}
