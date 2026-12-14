# Jira sprint helper (custom frontend)

Feeds the sidebar's team sprint section. Jira Cloud doesn't allow browser calls, so this small
local server holds the API token and answers on `http://127.0.0.1:47621`:
`/sprints`, `/sprint?id=<id>`, `/issue?key=<key>` (add `refresh=1` to skip the 60 s cache).

Config lives in `~/.config/t3-sprint/`, outside the repo:

- `credentials.json` (mode 600): `{ "site", "email", "token", "project" }`, plus `"cloudId"`
  for a scoped token (`read:jira-work`).
- `team.json`: `{ "name", "boardId", "storyPointsField", "members": ["<account id>", …] }`.

Run `node tools/jira-sprint-proxy/server.mjs`, or keep it as a launchd login item.
