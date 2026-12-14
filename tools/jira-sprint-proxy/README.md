# Jira sprint helper (custom frontend)

Feeds the sidebar's **My sprint** section. Jira Cloud doesn't allow browser calls, so this tiny
local server holds the API token and answers `GET http://127.0.0.1:47621/my-sprint`.

1. Create an API token at https://id.atlassian.com/manage-profile/security/api-tokens
2. Write `~/.config/t3-sprint/credentials.json` (mode 600):
   `{ "site": "https://<you>.atlassian.net", "email": "...", "token": "...", "project": "CLUT" }`
3. Run `node tools/jira-sprint-proxy/server.mjs` (or install the launchd agent in this folder).
