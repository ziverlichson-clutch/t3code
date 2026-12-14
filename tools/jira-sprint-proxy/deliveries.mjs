// Groups team tickets by the delivery they belong to: the Product Delivery a ticket "implements",
// else its epic. Each group lists every team's tickets in it, so cross-team work shows up whole.
import { TEAM_FIELD } from "./blocking.mjs";

const DELIVERY_TYPE = /product delivery/i;
const MEMBER_FIELDS = ["summary", "status", "assignee", "issuetype", TEAM_FIELD];

/** The delivery a raw ticket belongs to, or null. */
export function deliveryOf(issue) {
  for (const link of issue.fields.issuelinks ?? []) {
    const target = link.outwardIssue;
    if (
      link.type?.outward === "implements" &&
      DELIVERY_TYPE.test(target?.fields?.issuetype?.name ?? "")
    ) {
      return { key: target.key, kind: "Product Delivery", summary: target.fields?.summary ?? "" };
    }
  }
  const parent = issue.fields.parent;
  if (parent) {
    return {
      key: parent.key,
      kind: parent.fields?.issuetype?.name ?? "Epic",
      summary: parent.fields?.summary ?? "",
    };
  }
  return null;
}

function member(issue, ownTeam) {
  const team = issue.fields[TEAM_FIELD]?.name ?? null;
  return {
    key: issue.key,
    summary: issue.fields.summary ?? "",
    status: issue.fields.status?.name ?? "",
    statusCategory: issue.fields.status?.statusCategory?.key ?? "new",
    assignee: issue.fields.assignee?.displayName ?? null,
    team,
    ownTeam: team !== null && ownTeam.test(team),
  };
}

async function searchAll(jira, config, jql, fields) {
  const out = [];
  let nextPageToken;
  do {
    const page = await jira(config, "/rest/api/3/search/jql", {
      jql,
      fields,
      maxResults: 100,
      ...(nextPageToken ? { nextPageToken } : {}),
    });
    out.push(...(page.issues ?? []));
    nextPageToken = page.isLast ? undefined : page.nextPageToken;
  } while (nextPageToken && out.length < 500);
  return out;
}

/** Initiatives that epics implement (Jira Product Discovery, e.g. the CP project). */
async function initiativesOf(jira, config, epicKeys) {
  if (epicKeys.length === 0) return {};
  const epics = await searchAll(jira, config, `key in (${epicKeys.join(",")})`, ["issuelinks"]);
  const byEpic = {};
  for (const epic of epics) {
    const link = (epic.fields.issuelinks ?? []).find(
      (l) => l.type?.outward === "implements" && l.outwardIssue,
    );
    if (link) {
      byEpic[epic.key] = {
        key: link.outwardIssue.key,
        summary: link.outwardIssue.fields?.summary ?? "",
      };
    }
  }
  return byEpic;
}

/** Every delivery the sprint's team tickets belong to, with all teams' tickets in each. */
export async function sprintDeliveries(jira, config, rawIssues) {
  const deliveries = new Map();
  const deliveryByIssue = {};
  for (const issue of rawIssues) {
    const delivery = deliveryOf(issue);
    if (!delivery) continue;
    deliveryByIssue[issue.key] = delivery.key;
    if (!deliveries.has(delivery.key)) deliveries.set(delivery.key, delivery);
  }
  const list = [...deliveries.values()];
  const [members, initiatives] = await Promise.all([
    Promise.all(
      list.map((d) =>
        searchAll(
          jira,
          config,
          d.kind === "Product Delivery"
            ? `issue in linkedIssues("${d.key}", "is implemented by") ORDER BY Rank ASC`
            : `parent = ${d.key} ORDER BY Rank ASC`,
          MEMBER_FIELDS,
        ),
      ),
    ),
    initiativesOf(
      jira,
      config,
      list.filter((d) => d.kind !== "Product Delivery").map((d) => d.key),
    ),
  ]);
  const groups = list.map((d, index) => {
    const tickets = members[index].map((issue) => member(issue, config.ownTeam));
    const teams = new Map();
    for (const t of tickets) {
      const name = t.team ?? "No team";
      const entry = teams.get(name) ?? { team: name, ownTeam: t.ownTeam, open: 0, total: 0 };
      entry.total += 1;
      if (t.statusCategory !== "done") entry.open += 1;
      teams.set(name, entry);
    }
    return {
      ...d,
      initiative: initiatives[d.key] ?? null,
      tickets,
      teams: [...teams.values()].toSorted((a, b) => b.open - a.open),
      // Cross-team: some other team still has unfinished work in this delivery.
      crossTeam: [...teams.values()].some((t) => !t.ownTeam && t.open > 0),
    };
  });
  return { deliveryByIssue, groups };
}
