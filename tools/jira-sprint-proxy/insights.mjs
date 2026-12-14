// Team-lead views over one sprint: what changed since the last working day, where Jira and GitHub
// disagree, sprint health, review bottlenecks, next-sprint pre-flight, and 1:1 prep.
import { openPullRequestsRich, reviewsBy } from "./github.mjs";

const SPRINT_FIELD = "customfield_10020";
const REJECTED = /reject/i;
const DAY = 86_400_000;
const STALE_DAYS = 3;
const REVIEW_WAIT_HOURS = 24;
const ACTIVE_PR_DAYS = 14;
const OPEN_PRS_CACHE_MS = 5 * 60_000;
const HISTORY_CACHE_MS = 30 * 60_000;
const BOT = /\[bot\]$|^dependabot|^renovate/i;

const isRejected = (raw) => REJECTED.test(raw.fields.status?.name ?? "");
const isDone = (raw) => raw.fields.status?.statusCategory?.key === "done";
const isOpen = (raw) => !isDone(raw);
const daysSince = (iso) => (iso ? (Date.now() - Date.parse(iso)) / DAY : Infinity);
// The bulk changelog API reports times as epoch milliseconds; the rest of Jira as ISO strings.
const isoOf = (value) => (typeof value === "number" ? new Date(value).toISOString() : value);

/** Start of the previous working day. The team works Sunday to Thursday. */
export function previousWorkdayStart(now = new Date()) {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  do {
    day.setDate(day.getDate() - 1);
  } while (day.getDay() === 5 || day.getDay() === 6);
  return day;
}

function brief(raw, config) {
  return {
    key: raw.key,
    summary: raw.fields.summary ?? "",
    status: raw.fields.status?.name ?? "",
    statusCategory: raw.fields.status?.statusCategory?.key ?? "new",
    assignee: raw.fields.assignee?.displayName ?? null,
    assigneeId: raw.fields.assignee?.accountId ?? null,
    points: raw.fields[config.pointsField] ?? null,
    updated: raw.fields.updated ?? null,
  };
}

export function makeInsights({
  jira,
  config,
  cached,
  sprintIssuesRaw,
  sprintIssues,
  prIndex,
  listSprints,
}) {
  const raw = (id) => cached(`raw:${id}`, false, () => sprintIssuesRaw(config, id));
  const sprintInfo = (id) =>
    cached(`sprintinfo:${id}`, false, () => jira(config, `/rest/agile/1.0/sprint/${Number(id)}`));
  const openPrs = () =>
    config.github
      ? cached(
          "openprs",
          false,
          () => openPullRequestsRich(config.github, config.project),
          OPEN_PRS_CACHE_MS,
        )
      : Promise.resolve([]);

  /** Status, assignee, sprint and link history for many tickets at once. */
  async function changelogs(issues) {
    const keyById = new Map(issues.map((i) => [i.id, i.key]));
    const byKey = {};
    for (let start = 0; start < issues.length; start += 1000) {
      const ids = issues.slice(start, start + 1000).map((i) => i.key);
      let nextPageToken;
      do {
        const page = await jira(config, "/rest/api/3/changelog/bulkfetch", {
          issueIdsOrKeys: ids,
          fieldIds: ["status", "assignee", SPRINT_FIELD, "issuelinks"],
          maxResults: 1000,
          ...(nextPageToken ? { nextPageToken } : {}),
        });
        for (const log of page.issueChangeLogs ?? []) {
          const key = keyById.get(log.issueId) ?? log.issueId;
          (byKey[key] ??= []).push(
            ...(log.changeHistories ?? []).map((h) => ({ ...h, created: isoOf(h.created) })),
          );
        }
        nextPageToken = page.nextPageToken;
      } while (nextPageToken);
    }
    return byKey;
  }
  const sprintChangelogs = async (id) =>
    cached(`changelog:${id}`, false, async () => changelogs(await raw(id)));

  /** Jira account → GitHub login, learned from who authors the PRs for whose tickets. */
  async function githubLogins(id) {
    const [issues, index] = await Promise.all([raw(id), prIndex(id).catch(() => ({}))]);
    const votes = new Map();
    for (const issue of issues) {
      const account = issue.fields.assignee?.accountId;
      if (!account) continue;
      for (const pr of index[issue.key] ?? []) {
        if (!pr.author || BOT.test(pr.author)) continue;
        const tally = votes.get(account) ?? new Map();
        tally.set(pr.author, (tally.get(pr.author) ?? 0) + 1);
        votes.set(account, tally);
      }
    }
    const logins = {};
    for (const [account, tally] of votes) {
      logins[account] = [...tally.entries()].toSorted((a, b) => b[1] - a[1])[0][0];
    }
    return { ...logins, ...config.team.githubLogins };
  }

  async function today(id) {
    const since = previousWorkdayStart();
    const sinceIso = since.toISOString();
    const [issues, data, logs, index] = await Promise.all([
      raw(id),
      sprintIssues(config, id),
      sprintChangelogs(id),
      prIndex(id).catch(() => ({})),
    ]);
    const blockingByKey = new Map(data.issues.map((i) => [i.key, i.blocking]));
    const sprintName = (await sprintInfo(id)).name;
    const changed = [];
    for (const issue of issues) {
      const events = [];
      for (const history of logs[issue.key] ?? []) {
        if (Date.parse(history.created) < since.getTime()) continue;
        for (const item of history.items ?? []) {
          const by = history.author?.displayName ?? "Someone";
          if (item.field === "status") {
            events.push({
              kind: "status",
              text: `${item.fromString} → ${item.toString}`,
              by,
              at: history.created,
            });
          } else if (item.field === "assignee") {
            events.push({
              kind: "assignee",
              text: `assigned to ${item.toString ?? "nobody"}`,
              by,
              at: history.created,
            });
          } else if (item.fieldId === SPRINT_FIELD || item.field === "Sprint") {
            const added =
              (item.toString ?? "").includes(sprintName) &&
              !(item.fromString ?? "").includes(sprintName);
            if (added)
              events.push({ kind: "added", text: "added to the sprint", by, at: history.created });
          } else if (item.field === "Link") {
            const text = item.toString ?? item.fromString ?? "";
            if (/blocked by/i.test(text)) {
              events.push({
                kind: item.toString ? "blocker-added" : "blocker-removed",
                text: item.toString ? text : `removed: ${item.fromString}`,
                by,
                at: history.created,
              });
            }
          }
        }
      }
      if (Date.parse(issue.fields.created) >= since.getTime()) {
        events.unshift({ kind: "created", text: "created", by: null, at: issue.fields.created });
      }
      for (const pr of index[issue.key] ?? []) {
        if (pr.mergedAt && pr.mergedAt >= sinceIso) {
          events.push({
            kind: "pr-merged",
            text: `${pr.repo}#${pr.number} merged`,
            by: pr.author,
            at: pr.mergedAt,
            url: pr.url,
          });
        } else if (pr.createdAt && pr.createdAt >= sinceIso) {
          events.push({
            kind: "pr-opened",
            text: `${pr.repo}#${pr.number} opened`,
            by: pr.author,
            at: pr.createdAt,
            url: pr.url,
          });
        }
      }
      const blocking = blockingByKey.get(issue.key);
      if (
        blocking?.level === "unblocked" &&
        blocking.unblockedAt &&
        blocking.unblockedAt >= sinceIso
      ) {
        events.push({
          kind: "unblocked",
          text: "unblocked: its blocker is done",
          by: null,
          at: blocking.unblockedAt,
        });
      }
      if (events.length > 0) {
        changed.push({
          ...brief(issue, config),
          events: events.toSorted((a, b) => a.at.localeCompare(b.at)),
        });
      }
    }
    const untouched = issues
      .filter((i) => isOpen(i) && !isRejected(i) && daysSince(i.fields.updated) >= STALE_DAYS)
      .map((i) => ({ ...brief(i, config), idleDays: Math.floor(daysSince(i.fields.updated)) }))
      .toSorted((a, b) => b.idleDays - a.idleDays);
    return { since: sinceIso, changed, untouched };
  }

  async function drift(id) {
    const [issues, index, open] = await Promise.all([
      raw(id),
      prIndex(id).catch(() => ({})),
      openPrs().catch(() => []),
    ]);
    const richByUrl = new Map(open.map((pr) => [pr.url, pr]));
    const items = [];
    for (const issue of issues) {
      if (isRejected(issue)) continue;
      const prs = index[issue.key] ?? [];
      const ticket = brief(issue, config);
      const openOnes = prs.filter((p) => p.state === "open" || p.state === "draft");
      const merged = prs.filter((p) => p.state === "merged");
      const prRef = (p) => ({ repo: p.repo, number: p.number, url: p.url, title: p.title });
      if (isOpen(issue) && merged.length > 0 && openOnes.length === 0) {
        const last = merged.toSorted((a, b) =>
          (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""),
        )[0];
        items.push({
          ...ticket,
          kind: "merged-open",
          severity: 2,
          message: `PR merged ${Math.floor(daysSince(last.mergedAt))}d ago, ticket still ${ticket.status}`,
          pr: prRef(last),
          fix: "done",
        });
      }
      if (isDone(issue) && openOnes.length > 0) {
        items.push({
          ...ticket,
          kind: "done-pr-open",
          severity: 1,
          message: `Ticket is ${ticket.status}, but a PR is still open`,
          pr: prRef(openOnes[0]),
        });
      }
      if (
        issue.fields.status?.statusCategory?.key === "indeterminate" &&
        prs.length === 0 &&
        daysSince(issue.fields.updated) >= STALE_DAYS
      ) {
        items.push({
          ...ticket,
          kind: "stale-progress",
          severity: 1,
          message: `${ticket.status} for ${Math.floor(daysSince(issue.fields.statuscategorychangedate))}d, no PR, untouched ${Math.floor(daysSince(issue.fields.updated))}d`,
        });
      }
      for (const pr of openOnes) {
        const rich = richByUrl.get(pr.url);
        // PRs nobody touched in two weeks are abandoned, not bottlenecks; they'd drown the rest.
        if (!rich || rich.isDraft || daysSince(rich.updatedAt) > ACTIVE_PR_DAYS) continue;
        const reviewed = rich.reviews.some((r) => r.login !== rich.author);
        const ageHours = (Date.now() - Date.parse(rich.createdAt)) / 3_600_000;
        if (!reviewed && ageHours >= REVIEW_WAIT_HOURS) {
          items.push({
            ...ticket,
            kind: "review-waiting",
            severity: 2,
            message: `${pr.repo}#${pr.number} waiting ${Math.floor(ageHours / 24)}d for a first review${rich.requested.length ? ` (asked: ${rich.requested.join(", ")})` : " (no reviewer asked)"}`,
            pr: prRef(pr),
          });
        }
        const changes = rich.reviews
          .filter((r) => r.state === "CHANGES_REQUESTED")
          .map((r) => r.submittedAt)
          .toSorted()
          .at(-1);
        if (
          rich.review === "CHANGES_REQUESTED" &&
          changes &&
          (!rich.lastCommitAt || rich.lastCommitAt < changes)
        ) {
          items.push({
            ...ticket,
            kind: "changes-unaddressed",
            severity: 2,
            message: `${pr.repo}#${pr.number}: changes requested ${Math.floor(daysSince(changes))}d ago, no commits since`,
            pr: prRef(pr),
          });
        }
        if (rich.ci === "FAILURE" || rich.ci === "ERROR") {
          items.push({
            ...ticket,
            kind: "ci-failing",
            severity: 1,
            message: `${pr.repo}#${pr.number}: CI failing`,
            pr: prRef(pr),
          });
        }
      }
    }
    return { items: items.toSorted((a, b) => b.severity - a.severity) };
  }

  /** Done tickets per person in the last few closed sprints, as a sense of usual throughput. */
  async function throughput() {
    return cached(
      "throughput",
      false,
      async () => {
        const list = await listSprints(config);
        const closed = list.sprints.filter((s) => s.state === "closed").slice(-3);
        const perPerson = {};
        for (const sprint of closed) {
          const issues = await cached(
            `raw:${sprint.id}`,
            false,
            () => sprintIssuesRaw(config, sprint.id),
            HISTORY_CACHE_MS,
          );
          for (const issue of issues) {
            const account = issue.fields.assignee?.accountId;
            if (!account || !isDone(issue) || isRejected(issue)) continue;
            // Count a ticket only in the sprint it was finished in.
            const resolved = issue.fields.resolutiondate;
            if (
              resolved &&
              sprint.endDate &&
              Date.parse(resolved) > Date.parse(sprint.endDate) + DAY
            )
              continue;
            const entry = (perPerson[account] ??= { tickets: 0, points: 0 });
            entry.tickets += 1;
            entry.points += issue.fields[config.pointsField] ?? 0;
          }
        }
        for (const entry of Object.values(perPerson)) {
          entry.tickets = Math.round((entry.tickets / Math.max(1, closed.length)) * 10) / 10;
          entry.points = Math.round((entry.points / Math.max(1, closed.length)) * 10) / 10;
        }
        return { sprints: closed.map((s) => s.name), perPerson };
      },
      HISTORY_CACHE_MS,
    );
  }

  async function health(id) {
    const [issues, info, logs, list, history] = await Promise.all([
      raw(id),
      sprintInfo(id),
      sprintChangelogs(id).catch(() => ({})),
      listSprints(config),
      throughput().catch(() => ({ sprints: [], perPerson: {} })),
    ]);
    const live = issues.filter((i) => !isRejected(i));
    const open = live.filter(isOpen);
    const start = info.startDate ? Date.parse(info.startDate) : null;
    const carryOver = open
      .map((i) => ({
        ...brief(i, config),
        sprints: (i.fields[SPRINT_FIELD] ?? []).length,
        firstSprint: (i.fields[SPRINT_FIELD] ?? [])[0]?.name ?? null,
      }))
      .filter((i) => i.sprints >= 2)
      .toSorted((a, b) => b.sprints - a.sprints);
    const scopeAdded = [];
    if (start !== null) {
      for (const issue of live) {
        const added = (logs[issue.key] ?? []).find(
          (h) =>
            Date.parse(h.created) > start + 3_600_000 &&
            (h.items ?? []).some(
              (item) =>
                (item.fieldId === SPRINT_FIELD || item.field === "Sprint") &&
                (item.toString ?? "").includes(info.name) &&
                !(item.fromString ?? "").includes(info.name),
            ),
        );
        const createdLater = !added && Date.parse(issue.fields.created) > start + 3_600_000;
        if (added || createdLater) {
          scopeAdded.push({
            ...brief(issue, config),
            addedAt: added?.created ?? issue.fields.created,
            by: added?.author?.displayName ?? null,
          });
        }
      }
    }
    const people = new Map();
    for (const issue of live) {
      const account = issue.fields.assignee?.accountId ?? "unassigned";
      const entry = people.get(account) ?? {
        accountId: account,
        name: issue.fields.assignee?.displayName ?? "Unassigned",
        open: 0,
        openPoints: 0,
        done: 0,
        donePoints: 0,
        unestimated: 0,
      };
      const points = issue.fields[config.pointsField] ?? null;
      if (isOpen(issue)) {
        entry.open += 1;
        entry.openPoints += points ?? 0;
        if (points === null) entry.unestimated += 1;
      } else {
        entry.done += 1;
        entry.donePoints += points ?? 0;
      }
      people.set(account, entry);
    }
    const load = [...people.values()]
      .map((p) => ({ ...p, typical: history.perPerson[p.accountId] ?? null }))
      .toSorted((a, b) => b.open - a.open);
    const unassignedPage = await jira(config, "/rest/api/3/search/jql", {
      jql: `sprint = ${Number(id)} AND assignee is EMPTY AND statusCategory != Done ORDER BY Rank ASC`,
      fields: ["summary", "status", "customfield_10001"],
      maxResults: 100,
    }).catch(() => ({ issues: [] }));
    const unassigned = (unassignedPage.issues ?? [])
      .filter((i) => config.ownTeam.test(i.fields.customfield_10001?.name ?? ""))
      .map((i) => ({
        key: i.key,
        summary: i.fields.summary ?? "",
        status: i.fields.status?.name ?? "",
      }));
    const next =
      list.sprints.find(
        (s) =>
          s.state === "future" && (!info.endDate || !s.startDate || s.startDate >= info.startDate),
      ) ?? null;
    return {
      sprint: {
        id: Number(id),
        name: info.name,
        goal: info.goal || null,
        state: info.state,
        startDate: info.startDate ?? null,
        endDate: info.endDate ?? null,
      },
      counts: {
        total: issues.length,
        rejected: issues.length - live.length,
        done: live.length - open.length,
        open: open.length,
      },
      throughputSprints: history.sprints,
      load,
      carryOver,
      scopeAdded: scopeAdded.toSorted((a, b) => b.addedAt.localeCompare(a.addedAt)),
      hygiene: {
        unestimated: open
          .filter((i) => (i.fields[config.pointsField] ?? null) === null)
          .map((i) => brief(i, config)),
        noEpic: open.filter((i) => !i.fields.parent).map((i) => brief(i, config)),
        unassigned,
      },
      nextSprint: next ? { id: next.id, name: next.name } : null,
      unfinished: open.map((i) => brief(i, config)),
    };
  }

  async function reviews(id) {
    const [prs, logins, data] = await Promise.all([
      openPrs(),
      githubLogins(id),
      sprintIssues(config, id),
    ]);
    const nameByLogin = {};
    for (const issue of data.issues) {
      if (issue.assignee && logins[issue.assignee.id])
        nameByLogin[logins[issue.assignee.id]] = issue.assignee.name;
    }
    const team = new Set(Object.values(logins));
    const relevant = prs.filter(
      (pr) => team.has(pr.author) || pr.requested.some((l) => team.has(l)),
    );
    const items = relevant
      .map((pr) => ({
        repo: pr.repo,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        author: pr.author,
        authorName: nameByLogin[pr.author] ?? pr.author,
        isDraft: pr.isDraft,
        ageDays: Math.floor(daysSince(pr.createdAt)),
        idleDays: Math.floor(daysSince(pr.updatedAt)),
        decision: pr.review ?? null,
        ci: pr.ci,
        keys: pr.keys,
        waitingOn: pr.requested.map((l) => ({
          login: l,
          name: nameByLogin[l] ?? l,
          team: team.has(l),
        })),
        reviewed: pr.reviews
          .filter((r) => r.login && r.login !== pr.author)
          .map((r) => ({ login: r.login, name: nameByLogin[r.login] ?? r.login, state: r.state })),
      }))
      .toSorted((a, b) => b.ageDays - a.ageDays);
    const pendingByReviewer = {};
    for (const pr of items) {
      if (pr.isDraft) continue;
      for (const w of pr.waitingOn)
        if (w.team) (pendingByReviewer[w.name] ??= []).push(`${pr.repo}#${pr.number}`);
    }
    return {
      logins,
      prs: items,
      pendingByReviewer: Object.entries(pendingByReviewer)
        .map(([name, list]) => ({ name, count: list.length, prs: list }))
        .toSorted((a, b) => b.count - a.count),
      failing: items.filter((p) => team.has(p.author) && (p.ci === "FAILURE" || p.ci === "ERROR")),
    };
  }

  async function person(id, accountId) {
    const [issues, data, reviewData, info, history] = await Promise.all([
      raw(id),
      sprintIssues(config, id),
      reviews(id).catch(() => ({ logins: {}, prs: [] })),
      sprintInfo(id),
      throughput().catch(() => ({ sprints: [], perPerson: {} })),
    ]);
    const mine = issues.filter((i) => i.fields.assignee?.accountId === accountId);
    const blockingByKey = new Map(data.issues.map((i) => [i.key, i.blocking]));
    const login = reviewData.logins[accountId] ?? null;
    const index = await prIndex(id).catch(() => ({}));
    const start = info.startDate ?? "";
    const mergedThisSprint = [];
    for (const issue of mine) {
      for (const pr of index[issue.key] ?? []) {
        if (pr.mergedAt && pr.mergedAt >= start && (!login || pr.author === login))
          mergedThisSprint.push({ ...pr, key: issue.key });
      }
    }
    const given =
      login && config.github ? await reviewsBy(config.github, login).catch(() => []) : [];
    const live = mine.filter((i) => !isRejected(i));
    return {
      accountId,
      name:
        mine[0]?.fields.assignee?.displayName ??
        data.issues.find((i) => i.assignee?.id === accountId)?.assignee?.name ??
        "Teammate",
      login,
      typical: history.perPerson[accountId] ?? null,
      throughputSprints: history.sprints,
      open: live
        .filter(isOpen)
        .map((i) => ({
          ...brief(i, config),
          blocking: blockingByKey.get(i.key) ?? null,
          sprints: (i.fields[SPRINT_FIELD] ?? []).length,
        })),
      done: live.filter(isDone).map((i) => brief(i, config)),
      rejected: mine.length - live.length,
      prsOpen: reviewData.prs.filter((p) => login && p.author === login),
      prsMerged: mergedThisSprint,
      reviewsPending: reviewData.prs.filter(
        (p) => !p.isDraft && login && p.waitingOn.some((w) => w.login === login),
      ),
      reviewsGiven: given.map((pr) => ({
        repo: pr.repo,
        number: pr.number,
        title: pr.title,
        url: pr.url,
        author: pr.author,
      })),
    };
  }

  return { today, drift, health, reviews, person, githubLogins };
}

/** Moves tickets into a sprint (end-of-sprint triage). Only into the board's active or future sprints. */
export async function moveToSprint(jira, config, body) {
  const sprintId = Number(body.sprintId);
  if (!Number.isInteger(sprintId)) throw new Error("Bad sprint");
  const keys = Array.isArray(body.keys) ? body.keys : [];
  if (
    keys.length === 0 ||
    keys.some((k) => typeof k !== "string" || !/^[A-Z][A-Z0-9_]+-\d+$/.test(k))
  ) {
    throw new Error("Bad ticket keys");
  }
  const sprint = await jira(config, `/rest/agile/1.0/sprint/${sprintId}`);
  if (sprint.originBoardId !== config.team.boardId || sprint.state === "closed") {
    throw new Error("Tickets can only move into this board's active or upcoming sprints");
  }
  for (let start = 0; start < keys.length; start += 50) {
    await jira(config, `/rest/agile/1.0/sprint/${sprintId}/issue`, {
      issues: keys.slice(start, start + 50),
    });
  }
  return { ok: true, moved: keys.length };
}
