// What GitHub knows of the pull requests and issues, through `gh` as the account it is logged in to.
import { exec } from "herdr";

const CHECKS = "statusCheckRollup { state contexts(first: 1) { totalCount checkRunCountsByState { state count } statusContextCountsByState { state count } } }";
const LIST = `query($owner: String!, $name: String!) { viewer { login } repository(owner: $owner, name: $name) {
  pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount nodes {
    number title url isDraft updatedAt author { login __typename } headRefName reviewDecision mergeable
    reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } } } }
    reviewThreads(first: 50) { nodes { isResolved } } commits(last: 1) { nodes { commit { ${CHECKS} } } } } }
  issues(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) { totalCount nodes {
    number title url updatedAt author { login } assignees(first: 5) { nodes { login } } labels(first: 4) { nodes { name color } } } } } }`;
const ONE = `query($owner: String!, $name: String!, $number: Int!) { viewer { login } repository(owner: $owner, name: $name) {
  mergeCommitAllowed squashMergeAllowed rebaseMergeAllowed viewerDefaultMergeMethod viewerPermission
  pullRequest(number: $number) { id number title url state isDraft updatedAt body author { login __typename } additions deletions
    headRefName baseRefName headRefOid baseRefOid reviewDecision mergeable mergeStateStatus viewerDidAuthor viewerLatestReview { state commit { oid } }
    reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { login: name } } } }
    latestOpinionatedReviews(first: 20) { nodes { state author { login } } }
    reviews(last: 50) { nodes { id state body submittedAt author { login } } }
    comments(last: 50) { nodes { id body createdAt author { login } } }
    reviewThreads(first: 100) { nodes { id isResolved path line comments(first: 20) { nodes { body createdAt author { login } } } } }
    files(first: 100) { totalCount nodes { path additions deletions changeType } }
    commits(last: 1) { nodes { commit { ${CHECKS.replace("contexts(first: 1) {", `contexts(first: 100) { nodes { __typename
      ... on CheckRun { databaseId name status conclusion detailsUrl checkSuite { workflowRun { workflow { name } } } }
      ... on StatusContext { context state targetUrl } }`)} } } } } } }`;
const ISSUE = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  issue(number: $number) { number title url state updatedAt body author { login } assignees(first: 10) { nodes { login } } labels(first: 20) { nodes { name color } }
    comments(last: 50) { totalCount nodes { id body createdAt author { login } } } } } }`;
const APPROVE = "mutation($id: ID!, $oid: GitObjectID!) { addPullRequestReview(input: { pullRequestId: $id, event: APPROVE, commitOID: $oid }) { clientMutationId } }";
const MERGE = "mutation($id: ID!, $oid: GitObjectID!, $method: PullRequestMergeMethod!) { mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $oid, mergeMethod: $method }) { clientMutationId } }";

async function ask(query, fields) {
  const r = await exec("gh", ["api", "graphql", "-f", `query=${query}`, ...Object.entries(fields).flatMap(([k, v]) => [typeof v === "number" ? "-F" : "-f", `${k}=${v}`])], { timeout: 45000 })
    .catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  if (r.code === 0) return JSON.parse(r.stdout).data;
  throw new Error(r.stderr.replace(/^gh: /, "").trim().split("\n")[0] || "gh failed");
}
const named = (slug) => { const [owner, name] = slug.split("/"); return { owner, name }; };

export async function list(slug) {
  const { viewer, repository: r } = await ask(LIST, named(slug));
  const own = (node) => ({ ...node, slug });
  return { me: viewer.login, pulls: r.pullRequests.nodes.map(own), issues: r.issues.nodes.map(own), total: { pulls: r.pullRequests.totalCount, issues: r.issues.totalCount } };
}
export async function one(slug, number) {
  const { viewer, repository: { pullRequest, ...repo } } = await ask(ONE, { ...named(slug), number });
  return { ...pullRequest, slug, repo, me: viewer.login };
}
export const issue = async (slug, number) => ({ ...(await ask(ISSUE, { ...named(slug), number })).repository.issue, slug });
// Both are for the commit that was on screen: GitHub refuses the merge if there is a newer one.
export const approve = ({ id, oid }) => ask(APPROVE, { id, oid });
export const merge = ({ id, oid, method }) => ask(MERGE, { id, oid, method });

// "owner/repo" of a GitHub remote.
export const slugOf = (url) => /^(?:https?:\/\/(?:[^@/]*@)?|ssh:\/\/git@|git@)(?:www\.)?github\.com[^:/]*[:/]+([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1] ?? null;

const BAD = ["FAILURE", "ERROR", "TIMED_OUT", "STARTUP_FAILURE", "CANCELLED", "ACTION_REQUIRED"], SKIPPED = ["SKIPPED", "NEUTRAL"];
export const checkState = (c) => {
  const s = c.__typename === "CheckRun" ? (c.status === "COMPLETED" ? c.conclusion : "PENDING") : c.state;
  return BAD.includes(s) ? "fail" : SKIPPED.includes(s) || s === "STALE" ? "skip" : s === "SUCCESS" ? "pass" : "run";
};

// A failed job's log up to its last error (the clean-up comes after it), without names, times and colors: its last 400 lines.
export function failure(log) {
  const lines = log.trimEnd().split("\n").map((l) => l.replace(/^[^\t]*\t[^\t]*\t\uFEFF?\S+Z ?/, "").replace(/\x1b\[[\d;]*[A-Za-z]/g, "").slice(0, 1000));
  const end = lines.findLastIndex((l) => l.startsWith("##[error]"));
  return (end < 0 ? lines : lines.slice(0, end + 1)).slice(-400);
}

const DAY = 86400e3;
export const GROUPS = { fix: "Needs a fix", wait: "Waiting for review or CI", ready: "Ready to merge", draft: "Drafts", bots: "Bots", quiet: "Quiet for 30 days" };

// Where a pull request stands: its next step (`group`), what blocks it (`problems`) and its state in [text, theme color] parts.
export function standing(p) {
  const rollup = p.commits.nodes[0]?.commit.statusCheckRollup, contexts = rollup?.contexts;
  const counts = [...contexts?.checkRunCountsByState ?? [], ...contexts?.statusContextCountsByState ?? []];
  const sum = (states) => counts.filter((c) => states.includes(c.state)).reduce((n, c) => n + c.count, 0);
  const failed = sum(BAD), total = (contexts?.totalCount ?? 0) - sum(SKIPPED);
  const ci = !rollup ? null : BAD.includes(rollup.state) ? "fail" : rollup.state === "SUCCESS" ? "pass" : "run";
  const conflicts = p.mergeable === "CONFLICTING", changes = p.reviewDecision === "CHANGES_REQUESTED", approved = p.reviewDecision === "APPROVED";
  const open = p.reviewThreads.nodes.filter((c) => !c.isResolved).length;
  const parts = [
    conflicts && ["conflicts", "ansi1"],
    ci === "fail" && [failed ? `CI ${failed}/${total} failed` : "CI failed", "ansi1"], ci === "run" && ["CI running", "ansi3"], ci === "pass" && ["CI passed", "ansi2"],
    changes && ["changes asked", "ansi1"], approved && ["approved", "ansi2"], p.reviewDecision === "REVIEW_REQUIRED" && ["needs review", "dim"],
  ].filter(Boolean);
  const problems = [ci === "fail" && "failing checks", conflicts && "merge conflicts", changes && "requested changes", open > 0 && "unresolved review comments"].filter(Boolean);
  const group = p.isDraft ? "draft" : conflicts || changes || ci === "fail" ? "fix"
    : ci === "run" || p.reviewDecision === "REVIEW_REQUIRED" ? "wait" : "ready";
  return { group, parts, problems, open, ci, conflicts, changes, approved, failed, total };
}

export const mine = (p, me) => Boolean(me) && p.author?.login === me;
export const asked = (p, me) => Boolean(me) && p.reviewRequests.nodes.some((r) => r.requestedReviewer?.login === me);
const has = (p, text) => !text || [p.title, `#${p.number}`, p.author?.login, p.slug, p.headRefName, ...(p.labels?.nodes ?? []).map((l) => l.name)].some((s) => s?.toLowerCase().includes(text));
const newest = (a, b) => b.updatedAt.localeCompare(a.updatedAt);

// The pull requests to list, by next step: [{ id, title, pulls }]. Everyone's put bots and quiet ones apart.
export function grouped(pulls, { me, only, text, now }) {
  const groups = Object.fromEntries(Object.keys(GROUPS).map((id) => [id, []]));
  for (const p of pulls) {
    if (!has(p, text) || (only === "mine" && !mine(p, me)) || (only === "review" && !asked(p, me))) continue;
    const apart = only ? null : p.author?.__typename === "Bot" ? "bots" : now - Date.parse(p.updatedAt) > 30 * DAY ? "quiet" : null;
    groups[apart ?? standing(p).group].push(p);
  }
  return Object.entries(groups).filter(([, list]) => list.length).map(([id, list]) => ({ id, title: GROUPS[id], pulls: list.sort(newest) }));
}
export const issuesOf = (issues, { me, only, text }) => issues.filter((i) => has(i, text) && (!only || i.assignees.nodes.some((a) => a.login === me) || mine(i, me))).sort(newest);

// Why it can't be merged now, or null.
const FREE = ["CLEAN", "UNSTABLE", "HAS_HOOKS"], HELD = { DIRTY: "It has conflicts", BEHIND: "Its branch is behind", BLOCKED: "A required review or check is missing" };
export const mergeBlock = (p) => p.isDraft ? "It is a draft" : FREE.includes(p.mergeStateStatus) ? null : HELD[p.mergeStateStatus] ?? "GitHub is still checking it";
export const METHODS = { MERGE: ["mergeCommitAllowed", "Merge commit"], SQUASH: ["squashMergeAllowed", "Squash"], REBASE: ["rebaseMergeAllowed", "Rebase"] };

// GitHub's Markdown without its HTML.
export const plain = (s) => (s ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/<\/?(?:relative-time|details|summary|br|hr|sub|sup|img|picture|source|p|div|span|a|b|i|em|strong|h[1-6]|table|thead|tbody|tr|t[dh]|ul|ol|li|kbd|code|pre|blockquote)\b[^>]*>/gi, "").trim();
// Comments, reviews with words and threads, oldest first; the unresolved threads come before all.
export function talk(p) {
  const said = (id, c, at, more = {}) => ({ id, who: c.author?.login ?? "ghost", at, text: plain(c.body), ...more });
  const threads = p.reviewThreads.nodes.map((t) => {
    const [first, ...replies] = t.comments.nodes;
    return first && said(t.id, first, first.createdAt, { where: `${t.path}${t.line ? `:${t.line}` : ""}`, open: !t.isResolved, replies: replies.map((r, i) => said(`${t.id}-${i}`, r, r.createdAt)) });
  }).filter(Boolean);
  const rest = [...p.comments.nodes.map((c) => said(c.id, c, c.createdAt)), ...p.reviews.nodes.map((r) => said(r.id, r, r.submittedAt, { review: r.state }))].filter((c) => c.text);
  const order = (a, b) => (a.at ?? "").localeCompare(b.at ?? "");
  return { open: threads.filter((t) => t.open).sort(order), rest: rest.sort(order), resolved: threads.filter((t) => !t.open).length };
}
