// What GitLab knows about a repository, in the shape hub.js gives for GitHub: its open merge
// requests, its pipelines and its releases, read with the `glab` program on the repository's
// own machine, from gitlab.com or a server of one's own. Nothing here changes anything there.
//
// A repository whose server `glab` is not logged in to has no marks, and nothing says so.

import { exec } from "herdr";
import { sh } from "./sh.js";
import { boundedLog } from "./hub.js";

const TIMEOUT = 20000;
const DAY = 86400000;

// What the panel, its menu and the failure window call things, and where they are on the web.
export const WORDS = { name: "GitLab", pull: "Merge Request", sign: "!", run: "Pipeline", step: "Failed Job" };
export const links = {
  commit: (url, sha) => `${url}/-/commit/${sha}`,
  branch: (url, path) => `${url}/-/tree/${path}`,
  release: (url, tag) => `${url}/-/releases/${tag}`,
};

// A pipeline as "fail", "running", "waiting" (for someone to start a manual job), "pass" or null.
// One that was canceled or skipped, or waits for its time, says nothing about the commit: GitLab
// cancels an older pipeline by itself when a newer push makes it redundant.
const STATES = {
  FAILED: "fail", SUCCESS: "pass", RUNNING: "running", PENDING: "running", CREATED: "running",
  PREPARING: "running", WAITING_FOR_RESOURCE: "running", WAITING_FOR_CALLBACK: "running",
  MANUAL: "waiting",
};
const state = (status) => STATES[String(status ?? "").toUpperCase()] ?? null;
const idOf = (gid) => /\/(\d+)$/.exec(gid ?? "")?.[1] ?? null;

// Where a remote's address points: { host, path }, or null for one that is not on a server.
export function place(address) {
  const m = /^(?:https?|ssh|git):\/\/(?:[^@/]*@)?([\w.-]+)(?::\d+)?\/(.+)$/i.exec(address)
    ?? /^(?:[^@/:]+@)?([\w.-]{2,}):(?!\/\/)(.+)$/.exec(address);
  const path = m?.[2].replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  // gitlab.com takes SSH on port 443 under a name of its own.
  return path?.includes("/") ? { host: m[1].toLowerCase().replace(/^altssh\.gitlab\.com$/, "gitlab.com"), path } : null;
}

// glab puts a token from the environment before its own logins, and sends it to whatever host
// it is given; a clone's remote can be any host. So glab never sees those variables: it asks a
// server with the login it has for that one, and only a server it has a login for is asked
// (`repo()` checks first, which ends before the network for an unknown host).
const GLAB = 'unset GITLAB_TOKEN GITLAB_ACCESS_TOKEN OAUTH_TOKEN; exec glab "$@"';
const glab = (args, cwd, on) => sh(["-c", GLAB, "glab", ...args], { cwd, on, timeout: TIMEOUT });

async function json(host, args, cwd, on) {
  const r = await glab(["api", "--hostname", host, ...args], cwd, on);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "glab failed");
  return JSON.parse(r.stdout || "null");
}

// The repository as GitLab names it: { forge, host, name: "group/project", url }, or null.
// `origin` and `originId` are the fork's own address and number when the project read is the one it
// came from.
// `afterGitHub`: GitHub was asked and found nothing.
export async function repo(cwd, on, afterGitHub = false) {
  try {
    const r = await exec("git", ["remote", "-v"], { cwd, on, timeout: TIMEOUT });
    const all = r.stdout.split("\n").map((line) => /^(\S+)\t(.+) \(fetch\)/.exec(line)).filter(Boolean);
    const origin = all.find((m) => m[1] === "origin");
    // Without an `origin` to decide, one on GitHub goes before the others, and the first one
    // elsewhere is asked when GitHub found nothing (no `gh`, no login).
    const github = (m) => place(m[2])?.host === "github.com";
    if (!origin && !afterGitHub && all.some(github)) return null;
    const at = place((origin ?? all.find((m) => !github(m)))?.[2] ?? "");
    if (!at || at.host === "github.com") return null;
    if ((await glab(["auth", "status", "--hostname", at.host], cwd, on)).code !== 0) return null;
    let p = await json(at.host, [`projects/${encodeURIComponent(at.path)}`], cwd, on);
    // A fork's merge requests are in the project it came from. With a remote for that one too
    // (`upstream`), it is the one read, as `gh` does.
    let fork;
    const parent = p?.forked_from_project, same = (m) => {
      const there = place(m[2]);
      return there?.host === at.host && there.path.toLowerCase() === parent.path_with_namespace.toLowerCase();
    };
    if (parent?.web_url && parent.path_with_namespace && all.some(same)) { fork = p; p = parent; }
    return p?.web_url ? { forge: "gitlab", host: at.host, name: p.path_with_namespace, url: p.web_url, origin: fork?.web_url, originId: fork?.id } : null;
  } catch { return null; }
}

// The project a failure window reads from, "host/group/project", or null for a run that is not a
// pipeline on this server: that one opens in the browser. A fork's merge request has its
// pipeline in the fork, so the project is the one the run's address names.
export function runRepo(run, repo) {
  if (!repo?.url?.endsWith(`/${repo.name}`) || !run?.id || typeof run.url !== "string") return null;
  const root = repo.url.slice(0, -repo.name.length);
  const m = run.url.startsWith(root) && /^([^?#]+)\/-\/pipelines\/(\d+)$/.exec(run.url.slice(root.length));
  return m && m[2] === String(run.id) ? `${repo.host}/${m[1]}` : null;
}

const target = (repo) => {
  const cut = repo.indexOf("/");
  return { host: repo.slice(0, cut), api: `projects/${encodeURIComponent(repo.slice(cut + 1))}` };
};

// A job that is allowed to fail doesn't fail its pipeline: those come last, and say so. The window
// opens on the first.
export async function failedJobs(run, cwd, on, repo) {
  const { host, api } = target(repo);
  const jobs = [];
  // Every page, as `gh` reads them: the one that failed the pipeline can be on any. Not `glab --paginate`: it puts the pages' arrays one after another, which isn't JSON.
  for (let page = 1; ; page++) {
    const some = await json(host, [`${api}/pipelines/${run.id}/jobs?scope[]=failed&per_page=100&page=${page}`], cwd, on) ?? [];
    jobs.push(...some);
    if (some.length < 100) break;
  }
  return jobs.sort((a, b) => Boolean(a.allow_failure) - Boolean(b.allow_failure))
    .map((job) => ({ id: String(job.id), name: job.name, steps: [],
      conclusion: String(job.failure_reason ?? job.status).replaceAll("_", " ") + (job.allow_failure ? " · allowed to fail" : "") }));
}

// GitLab keeps one log a job, with a time before each line (runners from 17) and marks where
// its sections start and end.
export const plain = (log) => log.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z \d\d[OE][+ ]?/gm, "")
  .replace(/section_(?:start|end):\d+:[^\r\n]*\r?\n?/g, "");

export async function failedLog(id, cwd, on, repo) {
  const { host, api } = target(repo);
  // Through a shell of its own: without the tokens too.
  return boundedLog(["sh", "-c", GLAB, "glab", "api", "--hostname", host, `${api}/jobs/${id}/trace`], { cwd, on }, WORDS.name, plain);
}

const QUERY = `query($path: ID!) { project(fullPath: $path) {
  mergeRequests(state: opened, first: 60, sort: UPDATED_DESC) { nodes {
    iid title draft sourceBranch diffHeadSha webUrl sourceProjectId targetProjectId headPipeline { id status path } } }
  pipelines(first: 60) { nodes { id sha status path createdAt } }
  releases(first: 60) { nodes { tagName upcomingRelease } } } }`;

// The same as hub.read(), in one request. A release can be `upcoming`: its date is still ahead.
export async function read(cwd, on, repo) {
  // Tags name the releases, and one can be called "constructor": no inherited keys.
  const out = { prs: [], runs: {}, releases: Object.create(null), running: false };
  const answer = await json(repo.host, ["graphql", "-f", `query=${QUERY}`, "-f", `path=${repo.name}`], cwd, on).catch(() => null);
  const project = answer?.data?.project;
  // GraphQL gives a path from the server's root, also where GitLab is not at the root.
  const root = /^https?:\/\/[^/]+/.exec(repo.url)?.[0] ?? "";
  const run = (p) => ({ state: state(p.status), url: root + p.path, name: `Pipeline #${idOf(p.id)}`, id: idOf(p.id) });
  for (const m of project?.mergeRequests?.nodes ?? []) {
    // `cross`: not from the project `origin` is. With a fork there, that goes for the merge requests
    // between the project's own branches: the fork's `main` is not the project's.
    const cross = Number(m.sourceProjectId) !== Number(repo.originId ?? m.targetProjectId);
    const last = m.headPipeline ? run(m.headPipeline) : null;
    out.prs.push({ branch: m.sourceBranch, oid: m.diffHeadSha, cross, number: Number(m.iid),
      title: m.title, url: m.webUrl, draft: Boolean(m.draft), checks: last?.state ?? null, failure: last?.state === "fail" ? last : null });
  }
  // Newest first. The last pipeline of a commit that says something counts: a second one is
  // most often the first run again.
  for (const p of project?.pipelines?.nodes ?? []) {
    const r = run(p);
    if (!r.state) continue;
    // One that lost its runner can say "running" for good: it is no reason to keep asking.
    if (r.state === "running" && Date.now() - Date.parse(p.createdAt) < DAY) out.running = true;
    out.runs[p.sha] ??= r;
  }
  let latest = true;
  for (const r of project?.releases?.nodes ?? []) {
    out.releases[r.tagName] = { latest: latest && !r.upcomingRelease, pre: false, upcoming: Boolean(r.upcomingRelease), draft: false };
    if (!r.upcomingRelease) latest = false;
  }
  return out;
}
