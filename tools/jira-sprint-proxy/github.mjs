// GitHub pull requests that name a Jira key in their title or description.
// Auth comes from the GitHub CLI's login (`gh auth token`), or GH_TOKEN when set.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

const GH_CANDIDATES = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];
const TOKEN_TTL_MS = 10 * 60_000;
const MAX_PRS_PER_REPO = 500;

let tokenCache = null;
function githubToken() {
  if (process.env.GH_TOKEN) return process.env.GH_TOKEN;
  if (tokenCache && Date.now() - tokenCache.at < TOKEN_TTL_MS) return tokenCache.token;
  const gh = GH_CANDIDATES.find((path) => NodeFS.existsSync(path));
  if (!gh) throw new Error("GitHub CLI not found; set GH_TOKEN or install gh");
  const token = NodeChildProcess.execFileSync(gh, ["auth", "token"], { encoding: "utf8" }).trim();
  if (!token) throw new Error("gh has no login; run `gh auth login`");
  tokenCache = { at: Date.now(), token };
  return token;
}

// Large pages of PR bodies sometimes arrive cut off, so small pages are retried once.
async function graphql(query, variables, attempt = 0) {
  try {
    return await graphqlOnce(query, variables);
  } catch (error) {
    if (attempt >= 1) throw error;
    return graphql(query, variables, attempt + 1);
  }
}

async function graphqlOnce(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${githubToken()}`,
      "Content-Type": "application/json",
      "User-Agent": "t3-sprint-proxy",
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const body = await res.json();
  if (body.errors?.length) throw new Error(`GitHub: ${body.errors[0].message}`);
  return body.data;
}

const PR_FIELDS = `
  ... on PullRequest {
    number title body url state isDraft createdAt updatedAt mergedAt reviewDecision
    author { login }
    repository { name }
  }`;

// The sprint-wide index skips review state, which makes GitHub's search much slower.
const LIGHT_FIELDS = `
  ... on PullRequest {
    number title body url state isDraft createdAt updatedAt mergedAt
    author { login }
    repository { name }
  }`;

const searchQuery = (fields) => `query($q: String!, $after: String) {
  search(type: ISSUE, query: $q, first: 40, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ${fields} }
  }
}`;

async function searchPullRequests(query, limit, fields = PR_FIELDS) {
  const search = searchQuery(fields);
  const prs = [];
  let after = null;
  do {
    const data = await graphql(search, { q: query, after });
    prs.push(...data.search.nodes.filter((n) => n && n.number));
    after = data.search.pageInfo.hasNextPage ? data.search.pageInfo.endCursor : null;
  } while (after && prs.length < limit);
  return prs;
}

function summarize(pr, owner) {
  return {
    repo: pr.repository?.name ?? "",
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state:
      pr.state === "MERGED"
        ? "merged"
        : pr.state === "CLOSED"
          ? "closed"
          : pr.isDraft
            ? "draft"
            : "open",
    review: pr.reviewDecision ?? null,
    author: pr.author?.login ?? null,
    createdAt: pr.createdAt ?? null,
    updatedAt: pr.updatedAt,
    mergedAt: pr.mergedAt ?? null,
    owner,
  };
}

// Review and CI state for open PRs: who is asked, who answered, and how the last commit's checks did.
const RICH_FIELDS = `
  ... on PullRequest {
    number title body url state isDraft createdAt updatedAt reviewDecision
    author { login }
    repository { name }
    reviewRequests(first: 10) { nodes { requestedReviewer { ... on User { login } } } }
    latestReviews(first: 10) { nodes { author { login } state submittedAt } }
    commits(last: 1) { nodes { commit { committedDate statusCheckRollup { state } } } }
  }`;

/** Open PRs updated in the last `days` days, with reviewers, reviews and CI state. */
export async function openPullRequestsRich(github, project, days = 45) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const perRepo = await Promise.all(
    github.repos.map((repo) =>
      searchPullRequests(
        `repo:${github.owner}/${repo} is:pr is:open updated:>=${since}`,
        MAX_PRS_PER_REPO,
        RICH_FIELDS,
      ),
    ),
  );
  return perRepo.flat().map((pr) => {
    const lastCommit = pr.commits?.nodes?.[0]?.commit;
    return {
      ...summarize(pr, github.owner),
      keys: [...keysIn(pr, project)],
      requested: (pr.reviewRequests?.nodes ?? [])
        .map((n) => n.requestedReviewer?.login)
        .filter(Boolean),
      reviews: (pr.latestReviews?.nodes ?? []).map((r) => ({
        login: r.author?.login ?? null,
        state: r.state,
        submittedAt: r.submittedAt,
      })),
      lastCommitAt: lastCommit?.committedDate ?? null,
      ci: lastCommit?.statusCheckRollup?.state ?? null,
    };
  });
}

/** PRs a person reviewed recently, for 1:1 prep. */
export async function reviewsBy(github, login, days = 14) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const repos = github.repos.map((repo) => `repo:${github.owner}/${repo}`).join(" ");
  const prs = await searchPullRequests(
    `is:pr reviewed-by:${login} -author:${login} updated:>=${since} ${repos}`,
    100,
    LIGHT_FIELDS,
  );
  return prs.map((pr) => summarize(pr, github.owner));
}

function keysIn(pr, project) {
  const pattern = new RegExp(`\\b${project}-\\d+\\b`, "gi");
  const text = `${pr.title ?? ""}\n${pr.body ?? ""}`;
  return new Set([...text.matchAll(pattern)].map((m) => m[0].toUpperCase()));
}

/** Every PR in the team's repos updated since `since`, indexed by the Jira keys it names. */
export async function pullRequestsByKey(github, project, since) {
  const day = since.toISOString().slice(0, 10);
  const byKey = {};
  const perRepo = await Promise.all(
    github.repos.map((repo) =>
      searchPullRequests(
        `repo:${github.owner}/${repo} is:pr updated:>=${day}`,
        MAX_PRS_PER_REPO,
        LIGHT_FIELDS,
      ),
    ),
  );
  for (const pr of perRepo.flat()) {
    for (const key of keysIn(pr, project)) {
      (byKey[key] ??= []).push(summarize(pr, github.owner));
    }
  }
  return byKey;
}

/** All PRs, of any age, that name this key. */
export async function pullRequestsForKey(github, project, key) {
  const repos = github.repos.map((repo) => `repo:${github.owner}/${repo}`).join(" ");
  const prs = await searchPullRequests(`"${key}" is:pr in:title,body ${repos}`, 100);
  // Search matches loosely ("CLUT-12" finds "CLUT-123"), so keep exact mentions only.
  return prs
    .filter((pr) => keysIn(pr, project).has(key))
    .map((pr) => summarize(pr, github.owner))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
