// The cross-team blockers digest: team tickets blocked by other teams, grouped by the team that
// holds them up, with each blocker's owner and how long the team ticket has been waiting.
import { BLOCKED_STATUS } from "./blocking.mjs";

/** When the ticket became blocked by `blockerKey` (link added or blocked status), from history. */
async function blockedSince(jira, config, key, blockerKey) {
  const first = await jira(config, `/rest/api/3/issue/${key}/changelog?maxResults=100`);
  let histories = first.values ?? [];
  if ((first.total ?? 0) > histories.length) {
    const last = await jira(
      config,
      `/rest/api/3/issue/${key}/changelog?startAt=${Math.max(0, first.total - 100)}&maxResults=100`,
    );
    histories = last.values ?? histories;
  }
  let since = null;
  for (const history of histories) {
    for (const item of history.items ?? []) {
      const linked = item.field === "Link" && blockerKey && (item.to ?? "") === blockerKey;
      const status = item.field === "status" && BLOCKED_STATUS.test(item.toString ?? "");
      if (linked || status) since = history.created;
    }
  }
  return since;
}

export async function buildDigest(jira, config, sprint) {
  const groups = new Map();
  const add = (team, item) => {
    const list = groups.get(team) ?? [];
    list.push(item);
    groups.set(team, list);
  };
  const pending = [];
  for (const issue of sprint.issues) {
    const b = issue.blocking;
    if (b.level !== "blocked" || !b.external) continue;
    const base = {
      key: issue.key,
      summary: issue.summary,
      status: issue.status,
      assignee: issue.assignee?.name ?? null,
    };
    const external = b.blockers.filter((x) => x.otherTeam);
    // A blocked status with no blocker linked: its "relates to" other-team work is the best guess.
    if (external.length === 0 && b.waitingOn.length > 0) {
      for (const related of b.waitingOn) {
        pending.push(
          blockedSince(jira, config, issue.key, null).then((since) =>
            add(related.team ?? "No team", {
              ...base,
              blocker: {
                key: related.key,
                summary: related.summary,
                status: related.status,
                assignee: related.assignee,
                linkedAs: related.relation,
              },
              since,
            }),
          ),
        );
      }
      continue;
    }
    if (external.length === 0) {
      pending.push(
        blockedSince(jira, config, issue.key, null).then((since) =>
          add("No blocker linked", { ...base, blocker: null, since }),
        ),
      );
      continue;
    }
    for (const blocker of external) {
      pending.push(
        blockedSince(jira, config, issue.key, blocker.key).then((since) =>
          add(blocker.team ?? "No team", {
            ...base,
            blocker: {
              key: blocker.key,
              summary: blocker.summary,
              status: blocker.status,
              assignee: blocker.assignee,
            },
            since,
          }),
        ),
      );
    }
  }
  await Promise.all(pending);
  const pick = (level) =>
    sprint.issues
      .filter((i) => i.blocking.level === level)
      .map((i) => ({
        key: i.key,
        summary: i.summary,
        status: i.status,
        assignee: i.assignee?.name ?? null,
        unblockedAt: i.blocking.unblockedAt,
        relatedTo: i.blocking.waitingOn.map((w) => ({ key: w.key, team: w.team })),
      }));
  return {
    generatedAt: new Date().toISOString(),
    site: config.site,
    blockedByTeam: [...groups.entries()]
      .map(([team, items]) => ({
        team,
        items: items.toSorted((a, b) => (a.since ?? "").localeCompare(b.since ?? "")),
      }))
      .toSorted((a, b) => b.items.length - a.items.length),
    waiting: pick("waiting"),
    unblocked: pick("unblocked"),
  };
}
