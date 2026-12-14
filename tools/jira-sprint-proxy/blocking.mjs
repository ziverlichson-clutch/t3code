// Works out whether a team ticket is blocked, from the signals people actually leave in Jira:
// an unfinished "is blocked by" ticket, a status like "Dependency Block", or (weaker) a
// "relates to" link to another team's unfinished ticket.
export const TEAM_FIELD = "customfield_10001";
export const LINKED_FIELDS = ["summary", "status", "assignee", "resolutiondate", TEAM_FIELD];

export const BLOCKED_STATUS = /block/i;
const WAITING_RELATIONS = new Set(["relates to", "connects to", "is connected to"]);

/** Fetches status, team and assignee of every ticket linked from `issues`. */
export async function fetchLinkedIssues(jira, config, issues) {
  const keys = new Set();
  for (const issue of issues) {
    for (const link of issue.fields.issuelinks ?? []) {
      keys.add((link.outwardIssue ?? link.inwardIssue).key);
    }
  }
  const all = [...keys];
  const byKey = {};
  for (let start = 0; start < all.length; start += 100) {
    const page = await jira(config, "/rest/api/3/search/jql", {
      jql: `key in (${all.slice(start, start + 100).join(",")})`,
      fields: LINKED_FIELDS,
      maxResults: 100,
    });
    for (const linked of page.issues ?? []) byKey[linked.key] = linked;
  }
  return byKey;
}

export function describeLinked(linked, relation, ownTeam, linkId = null) {
  const team = linked.fields[TEAM_FIELD]?.name ?? null;
  return {
    linkId,
    relation,
    key: linked.key,
    summary: linked.fields.summary ?? "",
    status: linked.fields.status?.name ?? "",
    statusCategory: linked.fields.status?.statusCategory?.key ?? "new",
    resolvedAt: linked.fields.resolutiondate ?? null,
    team,
    otherTeam: team === null || !ownTeam.test(team),
    assignee: linked.fields.assignee?.displayName ?? null,
  };
}

/**
 * level: "blocked" (a real blocker), "waiting" (likely waiting on another team), "unblocked"
 * (another team's blockers are all done now) or null. notes flag Jira hygiene.
 */
export function blockingFor(issue, linkedByKey, ownTeam) {
  const f = issue.fields;
  const statusSaysBlocked = BLOCKED_STATUS.test(f.status?.name ?? "");
  const empty = {
    level: null,
    external: false,
    statusSaysBlocked,
    unblockedAt: null,
    blockers: [],
    resolvedBlockers: [],
    waitingOn: [],
    notes: [],
  };
  if (f.status?.statusCategory?.key === "done") return empty;
  const blockers = [];
  const resolvedBlockers = [];
  const waitingOn = [];
  for (const link of f.issuelinks ?? []) {
    const other = link.outwardIssue ?? link.inwardIssue;
    const relation = link.outwardIssue ? link.type?.outward : link.type?.inward;
    const linked = linkedByKey[other.key];
    if (!linked) continue;
    const entry = describeLinked(linked, relation, ownTeam, link.id);
    const open = entry.statusCategory !== "done";
    if (relation === "is blocked by") (open ? blockers : resolvedBlockers).push(entry);
    else if (WAITING_RELATIONS.has(relation) && open && entry.otherTeam) waitingOn.push(entry);
  }
  const notes = [];
  if (statusSaysBlocked && blockers.length === 0) {
    notes.push(
      resolvedBlockers.length > 0
        ? "Status says blocked, but every linked blocker is done."
        : "Status says blocked, but no blocker is linked.",
    );
  }
  if (!statusSaysBlocked && blockers.length === 0 && waitingOn.length > 0) {
    notes.push("Linked to another team's open work with “relates to”, not “is blocked by”.");
  }
  // Another team's blockers, all done now: the ticket can move again.
  const externalResolved = resolvedBlockers.filter((b) => b.otherTeam);
  // Also a blocked status whose linked blockers (any team's) are all done.
  const unblocked =
    blockers.length === 0 &&
    (externalResolved.length > 0 || (statusSaysBlocked && resolvedBlockers.length > 0));
  const unblockedFrom = externalResolved.length > 0 ? externalResolved : resolvedBlockers;
  const unblockedAt = unblocked
    ? (unblockedFrom
        .map((b) => b.resolvedAt)
        .filter(Boolean)
        .toSorted()
        .at(-1) ?? null)
    : null;
  // A blocked status whose linked blockers are all done reads as unblocked: the status is stale.
  const level =
    blockers.length > 0 || (statusSaysBlocked && !unblocked)
      ? "blocked"
      : waitingOn.length > 0
        ? "waiting"
        : unblocked
          ? "unblocked"
          : null;
  // A dependency status, or a blocker from outside the team, is the cross-team case that matters;
  // a teammate's ticket blocking this one is ordinary sequencing.
  const external = level === "blocked" && (statusSaysBlocked || blockers.some((b) => b.otherTeam));
  return {
    level,
    external,
    statusSaysBlocked,
    unblockedAt,
    blockers,
    resolvedBlockers,
    waitingOn,
    notes,
  };
}
