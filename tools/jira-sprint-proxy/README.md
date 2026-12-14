# Jira sprint helper (custom frontend)

Feeds the sidebar's team sprint section. Jira Cloud doesn't allow browser calls, so this small
local server holds the API token and answers on `http://127.0.0.1:47621`:
`/sprints`, `/sprint?id=<id>`, `/sprint-prs?id=<id>`, `/sprint-deliveries?id=<id>`,
`/digest?id=<id>`, `/issue?key=<key>`, `/transitions?key=<key>`, and the hub views
`/hub/{today,drift,health,reviews}?id=<id>` and `/hub/person?id=<id>&account=<id>`
(add `refresh=1` to skip the cache).

Two writes, which need the `X-T3-Sprint: 1` header (so only the app, never a web page, can send
them): `POST /add-blocker` `{ issueKey, blockerKey, replaceLinkId? }` and
`POST /transition` `{ issueKey, transitionId }`, and `POST /move-to-sprint` `{ sprintId, keys }`
(active or upcoming sprints of the team's board only).

Config lives in `~/.config/t3-sprint/`, outside the repo:

- `credentials.json` (mode 600): `{ "site", "email", "token", "project" }`, plus `"cloudId"`
  for a scoped token (`read:jira-work`).
- `team.json`: `{ "name", "boardId", "storyPointsField", "members": ["<account id>", …],
  "teamFieldPattern", "sprintRoomUrl", "github": { "owner", "repos": [] },
  "githubLogins": { "<account id>": "<login>" } }` (logins are guessed from PR authors otherwise).

Run `node tools/jira-sprint-proxy/server.mjs`, or keep it as a launchd login item.
