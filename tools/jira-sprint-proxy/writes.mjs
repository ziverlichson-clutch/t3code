// The only Jira writes: link a blocker (optionally replacing a "relates to" link) and move a
// ticket through one of its own workflow transitions. Each checks its inputs against Jira first.
const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

function requireKey(value, name) {
  if (typeof value !== "string" || !KEY.test(value)) throw new Error(`Bad ${name}`);
  return value;
}

async function linksOf(jira, config, key) {
  const issue = await jira(config, `/rest/api/3/issue/${key}?fields=issuelinks`);
  return issue.fields.issuelinks ?? [];
}

/** The link that says `issueKey` is blocked by `blockerKey`, as Jira reports it on `issueKey`. */
function blockedByLink(links, blockerKey) {
  return links.find((l) => l.type?.name === "Blocks" && l.inwardIssue?.key === blockerKey);
}

export async function addBlocker(jira, config, body) {
  const issueKey = requireKey(body.issueKey, "issueKey");
  const blockerKey = requireKey(body.blockerKey, "blockerKey");
  if (issueKey === blockerKey) throw new Error("A ticket can't block itself");
  const before = await linksOf(jira, config, issueKey);
  const replace =
    body.replaceLinkId == null
      ? null
      : before.find(
          (l) =>
            l.id === String(body.replaceLinkId) &&
            (l.outwardIssue ?? l.inwardIssue)?.key === blockerKey,
        );
  if (body.replaceLinkId != null && !replace) {
    throw new Error("The link to replace no longer connects these tickets");
  }
  if (!blockedByLink(before, blockerKey)) {
    await jira(config, "/rest/api/3/issueLink", {
      type: { name: "Blocks" },
      inwardIssue: { key: blockerKey },
      outwardIssue: { key: issueKey },
    });
    // Jira's link API is easy to get backwards; check the result and flip it if needed.
    const after = await linksOf(jira, config, issueKey);
    if (!blockedByLink(after, blockerKey)) {
      const wrong = after.find(
        (l) =>
          l.type?.name === "Blocks" &&
          l.outwardIssue?.key === blockerKey &&
          !before.some((b) => b.id === l.id),
      );
      if (wrong) await jira(config, `/rest/api/3/issueLink/${wrong.id}`, undefined, "DELETE");
      await jira(config, "/rest/api/3/issueLink", {
        type: { name: "Blocks" },
        inwardIssue: { key: issueKey },
        outwardIssue: { key: blockerKey },
      });
      if (!blockedByLink(await linksOf(jira, config, issueKey), blockerKey)) {
        throw new Error("Jira didn't record the blocker as expected");
      }
    }
  }
  if (replace) await jira(config, `/rest/api/3/issueLink/${replace.id}`, undefined, "DELETE");
  return { ok: true };
}

export async function listTransitions(jira, config, key) {
  requireKey(key, "key");
  const data = await jira(config, `/rest/api/3/issue/${key}/transitions`);
  return {
    key,
    transitions: (data.transitions ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      to: t.to?.name ?? t.name,
      toCategory: t.to?.statusCategory?.key ?? "new",
    })),
  };
}

export async function transitionIssue(jira, config, body) {
  const issueKey = requireKey(body.issueKey, "issueKey");
  const { transitions } = await listTransitions(jira, config, issueKey);
  if (!transitions.some((t) => t.id === String(body.transitionId))) {
    throw new Error("That transition isn't available for this ticket");
  }
  await jira(config, `/rest/api/3/issue/${issueKey}/transitions`, {
    transition: { id: String(body.transitionId) },
  });
  return { ok: true };
}
