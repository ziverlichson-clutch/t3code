#!/usr/bin/env node
// Serves my open Jira sprint tickets to the T3 sidebar; Jira Cloud sends no CORS headers.
// Binds 127.0.0.1 only. Credentials: ~/.config/t3-sprint/credentials.json (mode 600) with
// site, email, token, project, and cloudId when the token is scoped (read:jira-work).
import * as NodeHttp from "node:http";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

const PORT = Number(process.env.T3_SPRINT_PORT ?? 47621);
const CREDENTIALS = NodePath.join(NodeOS.homedir(), ".config", "t3-sprint", "credentials.json");
const CACHE_MS = 60_000;

function readCredentials() {
  const mode = NodeFS.statSync(CREDENTIALS).mode & 0o077;
  if (mode !== 0) throw new Error(`${CREDENTIALS} must not be readable by others (chmod 600)`);
  const c = JSON.parse(NodeFS.readFileSync(CREDENTIALS, "utf8"));
  for (const k of ["site", "email", "token", "project"]) {
    if (typeof c[k] !== "string" || c[k] === "")
      throw new Error(`credentials.json is missing ${k}`);
  }
  return c;
}

// The desktop app serves the frontend at t3code://app (custom frontends included); dev uses localhost.
// Desktop strips Origin from outbound requests; browsers always send it cross-origin, so a
// missing Origin can only be the desktop app (or a non-browser client, which CORS can't stop).
function allowedOrigin(origin) {
  if (!origin) return "t3code://app";
  if (/^t3code[a-z-]*:\/\/app$/.test(origin)) return origin;
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return null;
}

let cache = null;
async function mySprint() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.body;
  const c = readCredentials();
  const jql = `project = "${c.project}" AND sprint in openSprints() AND assignee = currentUser() ORDER BY statusCategory ASC, Rank ASC`;
  // A scoped token (read:jira-work) only works through the API gateway, addressed by cloud id.
  const apiBase = c.cloudId
    ? `https://api.atlassian.com/ex/jira/${c.cloudId}`
    : c.site.replace(/\/$/, "");
  const res = await fetch(`${apiBase}/rest/api/3/search/jql`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${c.email}:${c.token}`).toString("base64")}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      jql,
      maxResults: 50,
      fields: ["summary", "status", "issuetype", "priority", "customfield_10020"],
    }),
  });
  if (!res.ok) throw new Error(`Jira answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  const sprint = (data.issues?.[0]?.fields?.customfield_10020 ?? []).find(
    (s) => s.state === "active",
  );
  const body = {
    site: c.site.replace(/\/$/, ""),
    sprint: sprint ? { name: sprint.name, endDate: sprint.endDate ?? null } : null,
    issues: (data.issues ?? []).map((i) => ({
      key: i.key,
      summary: i.fields.summary,
      status: i.fields.status?.name ?? "",
      statusCategory: i.fields.status?.statusCategory?.key ?? "new",
      type: i.fields.issuetype?.name ?? "",
    })),
  };
  cache = { at: Date.now(), body };
  return body;
}

NodeHttp.createServer(async (req, res) => {
  const origin = allowedOrigin(req.headers.origin);
  console.log(
    new Date().toISOString(),
    req.method,
    req.url,
    `origin=${req.headers.origin ?? "-"}`,
    `pna=${req.headers["access-control-request-private-network"] ?? "-"}`,
  );
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    if (req.headers["access-control-request-private-network"] === "true") {
      res.setHeader("Access-Control-Allow-Private-Network", "true");
    }
  }
  if (req.method === "OPTIONS") return res.writeHead(origin ? 204 : 403).end();
  if (req.method !== "GET" || !req.url?.startsWith("/my-sprint")) return res.writeHead(404).end();
  if (req.url.includes("refresh=1")) cache = null;
  try {
    const body = await mySprint();
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  } catch (error) {
    res
      .writeHead(502, { "Content-Type": "application/json" })
      .end(JSON.stringify({ error: String(error?.message ?? error) }));
  }
}).listen(PORT, "127.0.0.1", () => {
  console.log(`t3-sprint proxy on http://127.0.0.1:${PORT}/my-sprint`);
});
