#!/usr/bin/env node
// Serves the team's Jira sprint to the T3 sidebar; Jira Cloud sends no CORS headers.
// Binds 127.0.0.1 only. Reads ~/.config/t3-sprint/credentials.json (mode 600: site, email,
// token, project, cloudId for scoped tokens) and team.json (name, boardId, members, github,
// sprintRoomUrl). Nothing private lives in the repo.
import * as NodeHttp from "node:http";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { blockingFor, fetchLinkedIssues, TEAM_FIELD } from "./blocking.mjs";
import { deliveryOf, sprintDeliveries } from "./deliveries.mjs";
import { buildDigest } from "./digest.mjs";
import { makeInsights, moveToSprint } from "./insights.mjs";
import { addBlocker, listTransitions, transitionIssue } from "./writes.mjs";
import { pullRequestsByKey, pullRequestsForKey } from "./github.mjs";

const PORT = Number(process.env.T3_SPRINT_PORT ?? 47621);
const SPRINT_FIELD = "customfield_10020";
const CONFIG_DIR = NodePath.join(NodeOS.homedir(), ".config", "t3-sprint");
const CACHE_MS = 60_000;
const PAST_SPRINTS = 4;
const FUTURE_SPRINTS = 2;

function readJson(name, { secret }) {
  const file = NodePath.join(CONFIG_DIR, name);
  if (secret && (NodeFS.statSync(file).mode & 0o077) !== 0) {
    throw new Error(`${file} must not be readable by others (chmod 600)`);
  }
  return JSON.parse(NodeFS.readFileSync(file, "utf8"));
}

function readConfig() {
  const c = readJson("credentials.json", { secret: true });
  for (const k of ["site", "email", "token", "project"]) {
    if (typeof c[k] !== "string" || c[k] === "")
      throw new Error(`credentials.json is missing ${k}`);
  }
  const team = readJson("team.json", { secret: false });
  if (!Array.isArray(team.members) || typeof team.boardId !== "number") {
    throw new Error("team.json needs boardId and members");
  }
  const site = c.site.replace(/\/$/, "");
  // A scoped token (read:jira-work) only works through the API gateway, addressed by cloud id.
  const apiBase = c.cloudId ? `https://api.atlassian.com/ex/jira/${c.cloudId}` : site;
  const auth = `Basic ${Buffer.from(`${c.email}:${c.token}`).toString("base64")}`;
  const github =
    team.github && typeof team.github.owner === "string" && Array.isArray(team.github.repos)
      ? team.github
      : null;
  return {
    site,
    apiBase,
    auth,
    team,
    github,
    project: c.project,
    // Jira's Team field values that count as us, e.g. "FullStack Team", "FullStack -> F1 (Ziv)".
    ownTeam: new RegExp(team.teamFieldPattern ?? "fullstack", "i"),
    pointsField: team.storyPointsField ?? "customfield_10016",
  };
}

async function jira(config, path, body, method = body ? "POST" : "GET") {
  const res = await fetch(`${config.apiBase}${path}`, {
    method,
    headers: {
      Authorization: config.auth,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Jira answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  // Writes such as link and transition answer 201/204 with an empty body.
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function sprintSummary(s) {
  return {
    id: s.id,
    name: s.name,
    state: s.state,
    startDate: s.startDate ?? null,
    endDate: s.endDate ?? null,
    goal: s.goal || null,
  };
}

async function listSprints(config) {
  const board = `/rest/agile/1.0/board/${config.team.boardId}/sprint`;
  const open = await jira(config, `${board}?state=active,future&maxResults=50`);
  // Closed sprints come oldest first, so read the last page.
  const probe = await jira(config, `${board}?state=closed&maxResults=1`);
  const startAt = Math.max(0, (probe.total ?? 0) - PAST_SPRINTS);
  const closed = await jira(
    config,
    `${board}?state=closed&startAt=${startAt}&maxResults=${PAST_SPRINTS}`,
  );
  const future = open.values.filter((s) => s.state === "future").slice(0, FUTURE_SPRINTS);
  const active = open.values.filter((s) => s.state === "active");
  const me = await jira(config, "/rest/api/3/myself");
  return {
    site: config.site,
    me: me.accountId,
    team: config.team.name ?? "Team",
    sprints: [...closed.values, ...active, ...future].map(sprintSummary),
  };
}

function person(user) {
  return user ? { id: user.accountId, name: user.displayName } : null;
}

async function sprintIssuesRaw(config, sprintId) {
  const members = config.team.members.map((id) => `"${id}"`).join(",");
  const jql = `sprint = ${Number(sprintId)} AND assignee in (${members}) ORDER BY Rank ASC`;
  const fields = [
    "summary",
    "status",
    "issuetype",
    "priority",
    "assignee",
    "issuelinks",
    "parent",
    "created",
    "updated",
    "resolutiondate",
    "statuscategorychangedate",
    SPRINT_FIELD,
    config.pointsField,
  ];
  const issues = [];
  let nextPageToken;
  do {
    const page = await jira(config, "/rest/api/3/search/jql", {
      jql,
      fields,
      maxResults: 100,
      ...(nextPageToken ? { nextPageToken } : {}),
    });
    issues.push(...(page.issues ?? []));
    nextPageToken = page.isLast ? undefined : page.nextPageToken;
  } while (nextPageToken && issues.length < 1000);
  return issues;
}

async function sprintIssues(config, sprintId) {
  const issues = await cached(`raw:${sprintId}`, false, () => sprintIssuesRaw(config, sprintId));
  const open = issues.filter((i) => i.fields.status?.statusCategory?.key !== "done");
  const linkedByKey = await fetchLinkedIssues(jira, config, open);
  return {
    sprintId: Number(sprintId),
    issues: issues.map((i) => ({
      key: i.key,
      summary: i.fields.summary,
      status: i.fields.status?.name ?? "",
      statusCategory: i.fields.status?.statusCategory?.key ?? "new",
      type: i.fields.issuetype?.name ?? "",
      priority: i.fields.priority?.name ?? null,
      points: i.fields[config.pointsField] ?? null,
      assignee: person(i.fields.assignee),
      blocking: blockingFor(i, linkedByKey, config.ownTeam),
      delivery: deliveryOf(i),
      parent: i.fields.parent
        ? {
            key: i.fields.parent.key,
            type: i.fields.parent.fields?.issuetype?.name ?? "",
            summary: i.fields.parent.fields?.summary ?? "",
          }
        : null,
    })),
  };
}

// PRs updated since a little before the sprint began cover the sprint's work.
const PR_LOOKBACK_MS = 21 * 86_400_000;

// Answered separately from the tickets, since GitHub's search takes far longer than Jira.
async function sprintPullRequestIndex(config, sprintId) {
  if (!config.github) throw new Error("No GitHub repos in team.json");
  const sprint = await jira(config, `/rest/agile/1.0/sprint/${Number(sprintId)}`);
  const start = sprint.startDate ? Date.parse(sprint.startDate) : Date.now();
  const since = new Date(Math.min(start, Date.now()) - PR_LOOKBACK_MS);
  return pullRequestsByKey(config.github, config.project, since);
}

async function sprintPullRequests(config, sprintId) {
  const byKey = await cached(
    `prfull:${sprintId}`,
    false,
    () => sprintPullRequestIndex(config, sprintId),
    PRS_CACHE_MS,
  );
  const slim = {};
  for (const [key, prs] of Object.entries(byKey)) {
    slim[key] = prs.map(({ repo, number, state, url }) => ({ repo, number, state, url }));
  }
  return { sprintId: Number(sprintId), byKey: slim };
}

async function issuePullRequests(config, key) {
  if (!config.github) return { pullRequests: [], error: "No GitHub repos in team.json" };
  try {
    return {
      pullRequests: await pullRequestsForKey(config.github, config.project, key),
      error: null,
    };
  } catch (error) {
    return { pullRequests: [], error: String(error?.message ?? error) };
  }
}

// Atlassian Document Format to a flat list of text blocks the sidebar renders as plain text.
function adfText(node) {
  if (!node) return "";
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return "\n";
  if (node.type === "mention") return node.attrs?.text ?? "@someone";
  if (node.type === "emoji") return node.attrs?.text ?? node.attrs?.shortName ?? "";
  if (node.type === "inlineCard" || node.type === "blockCard") return node.attrs?.url ?? "";
  if (node.type === "date") {
    return new Date(Number(node.attrs?.timestamp)).toISOString().slice(0, 10);
  }
  if (node.type === "status") return `[${node.attrs?.text ?? ""}]`;
  return (node.content ?? []).map(adfText).join("");
}

// Each block carries a stable id for React keys.
function adfBlockList(node) {
  return adfBlocks(node).map((block, id) => ({ id, ...block }));
}

function adfBlocks(node, out = [], depth = 0) {
  if (!node) return out;
  switch (node.type) {
    case "doc":
    case "blockquote":
    case "panel":
    case "expand":
    case "nestedExpand":
    case "layoutSection":
    case "layoutColumn":
      for (const child of node.content ?? []) adfBlocks(child, out, depth);
      break;
    case "bulletList":
    case "orderedList":
      for (const item of node.content ?? []) {
        const [first, ...rest] = item.content ?? [];
        out.push({ kind: "li", depth, text: adfText(first) });
        for (const child of rest) adfBlocks(child, out, depth + 1);
      }
      break;
    case "taskList":
      for (const item of node.content ?? []) {
        const done = item.attrs?.state === "DONE";
        out.push({ kind: "li", depth, text: `${done ? "☑" : "☐"} ${adfText(item)}` });
      }
      break;
    case "heading":
      out.push({ kind: "h", depth, text: adfText(node) });
      break;
    case "codeBlock":
      out.push({ kind: "code", depth, text: adfText(node) });
      break;
    case "table":
      for (const row of node.content ?? []) {
        out.push({ kind: "p", depth, text: (row.content ?? []).map(adfText).join(" | ") });
      }
      break;
    case "rule":
      break;
    default: {
      const text = adfText(node);
      if (text.trim() !== "") out.push({ kind: "p", depth, text });
    }
  }
  return out;
}

async function issueDetails(config, key) {
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw new Error("Bad issue key");
  const fields = [
    "summary",
    "status",
    "issuetype",
    "priority",
    "assignee",
    "reporter",
    "parent",
    "labels",
    "created",
    "updated",
    "description",
    "issuelinks",
    "subtasks",
    "comment",
    config.pointsField,
  ].join(",");
  const [i, prs] = await Promise.all([
    jira(config, `/rest/api/3/issue/${key}?fields=${fields}`),
    issuePullRequests(config, key),
  ]);
  const f = i.fields;
  const [linkedByKey, epicOtherTeams, children] = await Promise.all([
    fetchLinkedIssues(jira, config, [i]),
    otherTeamsInEpic(config, f.parent?.key, i.key),
    childWorkItems(config, i),
  ]);
  const linkedTeam = (key) => linkedByKey[key]?.fields?.[TEAM_FIELD]?.name ?? null;
  const linked = (other) => ({
    key: other.key,
    summary: other.fields?.summary ?? "",
    status: other.fields?.status?.name ?? "",
    statusCategory: other.fields?.status?.statusCategory?.key ?? "new",
  });
  return {
    key: i.key,
    url: `${config.site}/browse/${i.key}`,
    summary: f.summary,
    status: f.status?.name ?? "",
    statusCategory: f.status?.statusCategory?.key ?? "new",
    type: f.issuetype?.name ?? "",
    priority: f.priority?.name ?? null,
    points: f[config.pointsField] ?? null,
    assignee: person(f.assignee),
    reporter: person(f.reporter),
    parent: f.parent ? linked(f.parent) : null,
    labels: f.labels ?? [],
    created: f.created ?? null,
    updated: f.updated ?? null,
    description: adfBlockList(f.description),
    links: (f.issuelinks ?? []).map((l) => {
      const other = l.outwardIssue ?? l.inwardIssue;
      const relation = (l.outwardIssue ? l.type?.outward : l.type?.inward) ?? "relates to";
      return { relation, team: linkedTeam(other.key), ...linked(other) };
    }),
    blocking: blockingFor(i, linkedByKey, config.ownTeam),
    epicOtherTeams,
    subtasks: (f.subtasks ?? []).map(linked),
    issueType: f.issuetype?.name ?? "",
    children,
    // Product Deliveries this ticket implements (its delivery, besides its parent epic).
    implementsDeliveries: (f.issuelinks ?? [])
      .filter(
        (l) =>
          l.type?.outward === "implements" &&
          /product delivery/i.test(l.outwardIssue?.fields?.issuetype?.name ?? ""),
      )
      .map((l) => linked(l.outwardIssue)),
    pullRequests: prs.pullRequests,
    pullRequestsError: prs.error,
    comments: (f.comment?.comments ?? []).slice(-15).map((c) => ({
      id: c.id,
      author: c.author?.displayName ?? "Someone",
      created: c.created,
      body: adfBlockList(c.body),
    })),
  };
}

// An epic's child work items, or the tickets implementing a Product Delivery.
async function childWorkItems(config, issue) {
  const type = issue.fields.issuetype?.name ?? "";
  const jql = /product delivery/i.test(type)
    ? `issue in linkedIssues("${issue.key}", "is implemented by") ORDER BY Rank ASC`
    : /epic/i.test(type)
      ? `parent = ${issue.key} ORDER BY Rank ASC`
      : null;
  if (jql === null) return null;
  const page = await jira(config, "/rest/api/3/search/jql", {
    jql,
    fields: ["summary", "status", "assignee", TEAM_FIELD],
    maxResults: 100,
  });
  return {
    relation: /product delivery/i.test(type) ? "Implemented by" : "Child work items",
    issues: (page.issues ?? []).map((c) => ({
      key: c.key,
      summary: c.fields.summary ?? "",
      status: c.fields.status?.name ?? "",
      statusCategory: c.fields.status?.statusCategory?.key ?? "new",
      assignee: c.fields.assignee?.displayName ?? null,
      team: c.fields[TEAM_FIELD]?.name ?? null,
    })),
  };
}

// Other teams' unfinished tickets under the same epic: the work this ticket most likely meets.
async function otherTeamsInEpic(config, epicKey, selfKey) {
  if (!epicKey) return [];
  const page = await jira(config, "/rest/api/3/search/jql", {
    jql: `parent = ${epicKey} AND statusCategory != Done AND key != ${selfKey} ORDER BY Rank ASC`,
    fields: ["summary", "status", "assignee", TEAM_FIELD],
    maxResults: 100,
  });
  const byTeam = new Map();
  for (const issue of page.issues ?? []) {
    const team = issue.fields[TEAM_FIELD]?.name ?? null;
    if (team !== null && config.ownTeam.test(team)) continue;
    const name = team ?? "No team";
    const list = byTeam.get(name) ?? [];
    list.push({
      key: issue.key,
      summary: issue.fields.summary ?? "",
      status: issue.fields.status?.name ?? "",
      statusCategory: issue.fields.status?.statusCategory?.key ?? "new",
      assignee: issue.fields.assignee?.displayName ?? null,
    });
    byTeam.set(name, list);
  }
  return [...byTeam.entries()].map(([team, issues]) => ({ team, issues }));
}

// Desktop strips Origin from outbound requests; browsers always send it cross-origin, so a
// missing Origin can only be the desktop app (or a non-browser client, which CORS can't stop).
function allowedOrigin(origin) {
  if (!origin) return "t3code://app";
  if (/^t3code[a-z-]*:\/\/app$/.test(origin)) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return null;
}

const cache = new Map();
const PRS_CACHE_MS = 5 * 60_000;
const HUB_CACHE_MS = 2 * 60_000;
const inFlight = new Map();
async function cached(key, refresh, load, ttl = CACHE_MS) {
  const hit = cache.get(key);
  if (!refresh && hit && Date.now() - hit.at < ttl) return hit.body;
  // Concurrent asks for the same slow answer share one request.
  if (inFlight.has(key)) return inFlight.get(key);
  const pending = load()
    .then((body) => {
      cache.set(key, { at: Date.now(), body });
      return body;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, pending);
  return pending;
}

function sprintParam(url) {
  const id = url.searchParams.get("id");
  if (!id || !/^\d+$/.test(id)) throw new Error("Missing sprint id");
  return id;
}

// After a write, everything derived from Jira may be stale.
function forgetJira() {
  for (const key of cache.keys()) {
    if (!key.startsWith("sprint-prs:") && !key.startsWith("prfull:") && key !== "openprs")
      cache.delete(key);
  }
}

async function postRoute(url, body) {
  const config = readConfig();
  if (url.pathname === "/add-blocker") {
    const result = await addBlocker(jira, config, body);
    forgetJira();
    return result;
  }
  if (url.pathname === "/move-to-sprint") {
    const result = await moveToSprint(jira, config, body);
    forgetJira();
    return result;
  }
  if (url.pathname === "/transition") {
    const result = await transitionIssue(jira, config, body);
    forgetJira();
    return result;
  }
  return null;
}

async function route(url) {
  const refresh = url.searchParams.get("refresh") === "1";
  const config = readConfig();
  if (url.pathname.startsWith("/hub/")) {
    const id = sprintParam(url);
    if (refresh) {
      for (const key of [
        `raw:${id}`,
        `changelog:${id}`,
        `prfull:${id}`,
        "openprs",
        `sprintinfo:${id}`,
      ]) {
        cache.delete(key);
      }
    }
    const insights = makeInsights({
      jira,
      config,
      cached,
      sprintIssuesRaw,
      sprintIssues,
      listSprints: (c) => cached("sprints", false, () => listSprints(c)),
      prIndex: (sprintId) =>
        cached(
          `prfull:${sprintId}`,
          false,
          () => sprintPullRequestIndex(config, sprintId),
          PRS_CACHE_MS,
        ),
    });
    const view = url.pathname.slice("/hub/".length);
    if (view === "person") {
      const account = url.searchParams.get("account") ?? "";
      return cached(
        `hub:person:${id}:${account}`,
        refresh,
        () => insights.person(id, account),
        HUB_CACHE_MS,
      );
    }
    if (!["today", "drift", "health", "reviews"].includes(view)) return null;
    return cached(`hub:${view}:${id}`, refresh, () => insights[view](id), HUB_CACHE_MS);
  }
  if (url.pathname === "/sprint-deliveries") {
    const id = sprintParam(url);
    return cached(
      `deliveries:${id}`,
      refresh,
      async () =>
        sprintDeliveries(
          jira,
          config,
          await cached(`raw:${id}`, false, () => sprintIssuesRaw(config, id)),
        ),
      PRS_CACHE_MS,
    );
  }
  if (url.pathname === "/digest") {
    const id = sprintParam(url);
    return cached(`digest:${id}`, refresh, async () =>
      buildDigest(jira, config, await sprintIssues(config, id)),
    );
  }
  if (url.pathname === "/transitions") {
    return listTransitions(jira, config, url.searchParams.get("key") ?? "");
  }
  if (url.pathname === "/config") {
    return {
      sprintRoomUrl: config.team.sprintRoomUrl ?? null,
      github: config.github ? { owner: config.github.owner, repos: config.github.repos } : null,
    };
  }
  if (url.pathname === "/sprints") {
    return cached("sprints", refresh, () => listSprints(config));
  }
  if (url.pathname === "/sprint") {
    const id = url.searchParams.get("id");
    if (!id || !/^\d+$/.test(id)) throw new Error("Missing sprint id");
    if (refresh) cache.delete(`raw:${id}`);
    return cached(`sprint:${id}`, refresh, () => sprintIssues(config, id));
  }
  if (url.pathname === "/sprint-prs") {
    const id = url.searchParams.get("id");
    if (!id || !/^\d+$/.test(id)) throw new Error("Missing sprint id");
    if (refresh) cache.delete(`prfull:${id}`);
    return cached(`sprint-prs:${id}`, refresh, () => sprintPullRequests(config, id), PRS_CACHE_MS);
  }
  if (url.pathname === "/issue") {
    const key = url.searchParams.get("key") ?? "";
    return cached(`issue:${key}`, refresh, () => issueDetails(config, key));
  }
  return null;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error("Request too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

NodeHttp.createServer(async (req, res) => {
  console.log(new Date().toISOString(), req.method, req.url, `origin=${req.headers.origin ?? "-"}`);
  const origin = allowedOrigin(req.headers.origin);
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    if (req.headers["access-control-request-private-network"] === "true") {
      res.setHeader("Access-Control-Allow-Private-Network", "true");
    }
  }
  if (req.method === "OPTIONS") {
    if (!origin) return res.writeHead(403).end();
    res.setHeader("Access-Control-Allow-Methods", "GET, POST");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-T3-Sprint");
    return res.writeHead(204).end();
  }
  if (req.method !== "GET" && req.method !== "POST") return res.writeHead(405).end();
  // Writes need a custom header, which forces a CORS preflight that only the app passes, so a
  // web page can't make the helper change Jira (a form or plain fetch can't set the header).
  if (req.method === "POST" && (req.headers["x-t3-sprint"] !== "1" || !origin)) {
    return res.writeHead(403).end();
  }
  try {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const body =
      req.method === "POST" ? await postRoute(url, await readBody(req)) : await route(url);
    if (body === null) return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  } catch (error) {
    res
      .writeHead(502, { "Content-Type": "application/json" })
      .end(JSON.stringify({ error: String(error?.message ?? error) }));
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`t3-sprint proxy on http://127.0.0.1:${PORT}`);
});
