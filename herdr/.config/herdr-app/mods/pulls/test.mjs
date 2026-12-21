// node test.mjs: sorts made-up pull requests, and asks a made-up `gh` as the panel does.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const calls = [];
let answer = { code: 0, stdout: '{"data":{}}', stderr: "" };
globalThis.fakeExec = async (cmd, args) => { calls.push([cmd, ...args]); return answer; };
registerHooks({
  resolve: (name, ctx, next) => (name === "herdr" ? { url: "stub:herdr", shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url === "stub:herdr" ? { format: "module", source: "export const exec = (...a) => fakeExec(...a);", shortCircuit: true } : next(url, ctx)),
});
const hub = await import("./src/github.js");

const now = Date.parse("2026-01-31T00:00:00Z"), day = (n) => new Date(now - n * 86400e3).toISOString();
const rollup = (state, counts) => ({ nodes: [{ commit: { statusCheckRollup: state && { state, contexts: { totalCount: Object.values(counts).reduce((a, b) => a + b, 0), checkRunCountsByState: Object.entries(counts).map(([s, count]) => ({ state: s, count })), statusContextCountsByState: [] } } } }] });
let n = 0;
const pull = (more = {}) => ({ number: ++n, title: `Change ${n}`, slug: "acme/app", updatedAt: day(1), isDraft: false, author: { login: "ada", __typename: "User" }, headRefName: "b", reviewDecision: "APPROVED", mergeable: "MERGEABLE",
  reviewRequests: { nodes: [] }, reviewThreads: { nodes: [] }, commits: rollup("SUCCESS", { SUCCESS: 2, SKIPPED: 1 }), ...more });
const group = (more) => hub.standing(pull(more)).group;

assert.equal(group({}), "ready");
assert.equal(group({ reviewDecision: null, commits: rollup(null) }), "ready"); // no rules and no CI
assert.equal(group({ reviewDecision: "REVIEW_REQUIRED" }), "wait");
assert.equal(group({ commits: rollup("PENDING", { IN_PROGRESS: 1 }) }), "wait");
assert.equal(group({ reviewDecision: "CHANGES_REQUESTED" }), "fix");
assert.equal(group({ mergeable: "CONFLICTING" }), "fix");
assert.equal(group({ isDraft: true, mergeable: "CONFLICTING" }), "draft");
const failing = hub.standing(pull({ commits: rollup("FAILURE", { FAILURE: 2, SUCCESS: 5, SKIPPED: 3 }), reviewThreads: { nodes: [{ isResolved: false }, { isResolved: true }] } }));
assert.deepEqual([failing.group, failing.parts[0][0], failing.open, failing.problems], ["fix", "CI 2/7 failed", 1, ["failing checks", "unresolved review comments"]]);

const bot = pull({ author: { login: "bumper", __typename: "Bot" } }), quiet = pull({ updatedAt: day(40) }), theirs = pull({ author: { login: "bob", __typename: "User" }, reviewRequests: { nodes: [{ requestedReviewer: { login: "ada" } }] } });
const old = pull({ updatedAt: day(3) }), all = [old, bot, quiet, theirs, pull({ author: null })];
const ids = (filter) => Object.fromEntries(hub.grouped(all, { me: "ada", only: null, text: "", now, ...filter }).map((g) => [g.id, g.pulls.map((p) => p.number)]));
assert.deepEqual(ids({}), { ready: [theirs.number, all[4].number, old.number], bots: [bot.number], quiet: [quiet.number] });
assert.deepEqual(ids({ only: "mine" }), { ready: [old.number, quiet.number] }); // your own old ones aren't put apart
assert.deepEqual(ids({ only: "review" }), { ready: [theirs.number] });
assert.deepEqual(ids({ only: "mine", me: undefined }), {}); // not those of deleted authors
assert.deepEqual(ids({ text: "bumper" }), { bots: [bot.number] });

for (const url of ["git@github.com:acme/app.git", "https://github.com/acme/app", "https://me:x@github.com/acme/app.git/", "ssh://git@github.com/acme/app.git", "git@github.com-work:acme/app.git"]) assert.equal(hub.slugOf(`${url}\n`), "acme/app", url);
for (const url of ["git@gitlab.com:acme/app.git", "https://example.com/github.com/acme/app", ""]) assert.equal(hub.slugOf(url), null, url);

assert.equal(hub.mergeBlock({ mergeStateStatus: "CLEAN" }), null);
assert.match(hub.mergeBlock({ mergeStateStatus: "BLOCKED" }), /required/);
assert.match(hub.mergeBlock({ mergeStateStatus: "UNKNOWN" }), /still/);
assert.match(hub.mergeBlock({ mergeStateStatus: "CLEAN", isDraft: true }), /draft/);

const log = (l) => `lint\tRun\t2026-01-01T00:00:00.1Z ${l}`;
assert.deepEqual(hub.failure([log("go"), log("\x1b[31mbad\x1b[0m"), log("##[error]exit 1"), log("clean up")].join("\n") + "\n"), ["go", "bad", "##[error]exit 1"]);
assert.deepEqual(hub.failure("No log"), ["No log"]);

const by = (body, at, more) => ({ id: body, body, author: { login: "bob" }, createdAt: day(at), submittedAt: day(at), ...more });
const talked = hub.talk({ comments: { nodes: [by("<relative-time datetime=\"x\">later</relative-time><!-- hidden -->", 1), by("<!-- only this -->", 1)] }, reviews: { nodes: [by("first Map<string, T>", 5, { state: "APPROVED" }), by("", 2)] },
  reviewThreads: { nodes: [{ id: "t", isResolved: false, path: "a.js", line: 3, comments: { nodes: [by("why?", 2), by("because", 1)] } }, { id: "u", isResolved: true, path: "b", comments: { nodes: [by("ok", 2)] } }] } });
assert.deepEqual([talked.rest.map((c) => c.text), talked.open[0].where, talked.open[0].replies.length, talked.resolved], [["first Map<string, T>", "later"], "a.js:3", 1, 1]);

// Approve and merge name the commit that was on screen.
await hub.merge({ id: "PR_1", oid: "abc", method: "SQUASH" });
await hub.approve({ id: "PR_1", oid: "abc" });
assert.ok(calls[0].includes("method=SQUASH") && calls.every((c) => c.includes("oid=abc") && c.includes("id=PR_1")));
assert.ok(/expectedHeadOid: \$oid/.test(calls[0][4]) && /commitOID: \$oid/.test(calls[1][4]));
answer = { code: 1, stdout: "", stderr: "gh: Head branch was modified\nmore" };
await assert.rejects(hub.merge({ id: "PR_1", oid: "abc", method: "SQUASH" }), /^Error: Head branch was modified$/);
console.log("ok");
