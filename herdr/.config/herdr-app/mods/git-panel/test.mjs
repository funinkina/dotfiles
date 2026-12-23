// node test.mjs: reads a throwaway repo and opens its files as the panel does.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const top = realpathSync(mkdtempSync(join(tmpdir(), "git-panel-"))), repo = join(top, "code/app");
mkdirSync(repo, { recursive: true });
const git = (...args) => execFileSync("git", ["-C", repo, ...args]).toString().trim();
const state = {}, opened = [], selected = [];
let front = { pane: "p1", tab: "t1" };
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.fake = {
  window: () => ({ active: true, platform: "macos" }), props: () => ({}), theme: () => ({}), settings: () => ({}), layout: () => null, checking: () => false,
  home: () => "/nowhere", focused: () => front, shared: (k) => state[k] ?? null, setShared: (k, v) => { state[k] = v; },
  spaces: () => [{ id: "s", active: true, folder: "/wrong", tabs: [{ id: "t1" }, ...opened.map((_, i) => ({ id: `new${i + 1}` }))] }],
  panes: () => [{ pane: "p1", tab: "t1", terminal: "x", cwd: join(top, "code") }, ...opened.map((_, i) => ({ pane: `f${i + 1}`, tab: `new${i + 1}`, mod: "repo-changes" }))],
  run: (name, args) => selected.push([name, args.id]), notify: (n) => assert.fail(n.body), openOverlay() {}, watchFolder: () => new Promise(() => {}), nextCommand: () => new Promise(() => {}),
  exec: async (cmd, args, { cwd } = {}) => {
    if (cmd === "herdr-app") { opened.push(JSON.parse(args[2])); return { code: 0, stdout: `{"tab":"new${opened.length}"}` }; }
    return new Promise((done) => execFile(cmd, args, { cwd }, (e, stdout, stderr) => done({ code: e ? e.code ?? 1 : 0, stdout, stderr })));
  },
};
const source = readFileSync(new URL("./main.js", import.meta.url), "utf8");
const names = (mod) => [...new Set([...source.matchAll(new RegExp(`import \\{([^}]*)\\} from "${mod}"`, "g"))].flatMap((m) => m[1].split(",").map((n) => n.trim().split(" as ")[0])))];
const field = `{ new: () => ({ v: "", on() {}, set_auto_grow() {}, value() { return this.v; }, set_value(v) { this.v = v; }, scroll_to_item() {} }) }`;
const stubs = {
  "gpui-kit": names("gpui-kit").map((n) => (n === "View" ? "export class View {}" : `export const ${n} = null;`)).join("\n"),
  "gpui-base": names("gpui-base").map((n) => `export const ${n} = ${/State$|ScrollHandle$/.test(n) ? field : null};`).join("\n"),
  herdr: names("herdr").map((n) => `export const ${n} = (...a) => fake.${n}(...a);`).join("\n"),
};
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});

try {
  git("init", "-q", "-b", "main"); git("config", "user.email", "t@example.com"); git("config", "user.name", "t"); git("config", "commit.gpgsign", "false");
  writeFileSync(join(repo, "a.txt"), "one\n"); git("add", "-A"); git("commit", "-qm", "first");
  writeFileSync(join(repo, "a.txt"), "two\n"); writeFileSync(join(repo, "b.txt"), "b\n"); git("add", "a.txt");

  const { default: GitPanel } = await import("./main.js");
  const cx = { focus_handle: () => ({}), notify() {}, sleep: async () => {}, timer: { every() {} }, spawn: (body) => body(cx) };
  const panel = new GitPanel(); panel.init({}, cx);
  const read = async () => { await panel.read(panel.where().cwd, null, panel.key()); };
  const settle = async () => { while (panel.tasks.length) await Promise.all(panel.tasks.splice(0).map((body) => body(cx))); };
  panel.context = panel.key();
  await read(); // no repo here: the one under it is chosen
  panel.context = panel.key();
  await read(); await settle();
  assert.equal(panel.root, repo);
  assert.deepEqual([panel.status.staged, panel.status.unstaged], [[{ path: "a.txt", mark: "M" }], [{ path: "b.txt", mark: "U" }]]);
  assert.equal(panel.sel.kind, "work");

  // A file opens in a tab of its own, and a second click goes back to it.
  panel.show("a.txt", "staged"); await settle();
  assert.deepEqual(opened, [{ mod: "repo-changes", name: "a.txt", props: { diff: { root: repo, path: "a.txt", on: null } } }]);
  // With that tab in front, the panel stays where it was.
  const before = panel.key();
  front = { pane: "f1", tab: "new1" };
  assert.equal(panel.key(), before);
  panel.show("a.txt", "staged"); await settle();
  assert.deepEqual(selected, [["tab.select", "new1"]]);

  // The same file in a commit is another tab; a first commit is compared with nothing.
  panel.pick({ kind: "commit", sha: git("rev-parse", "HEAD") });
  panel.show("a.txt", null); await settle();
  const sha = git("rev-parse", "HEAD");
  assert.deepEqual(opened[1].props.diff.range, { from: null, to: sha, title: sha.slice(0, 7) });
  assert.equal(opened.length, 2);

  // Two files clicked at once are two tabs; one clicked twice is one.
  panel.pick({ kind: "work" });
  for (const path of ["b.txt", "c.txt", "c.txt"]) panel.show(path, "unstaged");
  await settle();
  assert.deepEqual(opened.slice(2).map((o) => o.name), ["b.txt", "c.txt"]);

  // A row view Herdr released while it was kept: the list is drawn again with the row in place, and the view let go.
  const { Rows } = await import("./src/rows.js");
  const rows = new Rows({ spawn() {} }), dead = {};
  rows.wake = () => {};
  rows.begin("x"); rows.row("a", "1", () => "built"); rows.end();
  Object.assign(rows.parts.get("a"), { view: dead, sig: "1" });
  rows.begin("x");
  const drawn = rows.guard(() => { const r = rows.row("a", "1", () => "built"); if (r === dead) throw new Error("this Entity has been released and can no longer be mounted"); return r; });
  rows.end();
  assert.equal(drawn, "built"); assert.deepEqual(rows.lost, [dead]);
  assert.throws(() => rows.guard(() => { throw new Error("other"); }), /other/);
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
