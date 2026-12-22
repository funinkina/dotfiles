// node test.mjs: what was added to the upstream mod, on throwaway repos.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const top = realpathSync(mkdtempSync(join(tmpdir(), "file-explorer-")));
const git = (repo, ...args) => execFileSync("git", ["-C", join(top, repo), ...args]);
const term = { pane: "p", tab: "t", terminal: "t1", cwd: top };
globalThis.fake = {
  ran: [], opened: [], store: {}, front: "p", panesNow: [term], tabs: [{ id: "t" }],
  window: () => ({ active: true, platform: "macos" }), props: () => ({}), settings: () => ({}), checking: () => false, keys: () => [],
  spaces: () => [{ id: "s", active: true, folder: top, tabs: fake.tabs }], panes: () => fake.panesNow, focused: () => fake.panesNow.find((p) => p.pane === fake.front),
  shared: (k) => fake.store[k], setShared: (k, v) => { fake.store[k] = v; }, notify: (n) => { throw new Error(JSON.stringify(n)); },
  run: (...args) => { fake.ran.push(args); }, nextCommand: () => new Promise(() => {}),
  watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
  exec: async (cmd, args, { cwd } = {}) => {
    if (cmd === "herdr-app") { fake.opened.push(JSON.parse(args[2])); return { code: 0, stdout: `{"tab":"new${fake.opened.length}"}` }; }
    return new Promise((done) => execFile(cmd, args, { cwd }, (e, stdout, stderr) => done({ code: e ? e.code : 0, stdout, stderr })));
  },
};
const source = readFileSync(new URL("./main.js", import.meta.url), "utf8");
const names = (mod) => [...new Set([...source.matchAll(new RegExp(`import \\{([^}]*)\\} from "${mod}"`, "g"))].flatMap((m) => m[1].split(",").map((n) => n.trim().split(" as ")[0])))];
const stubs = {
  "gpui-kit": names("gpui-kit").map((n) => (n === "View" ? "export class View {}" : `export const ${n} = null;`)).join("\n"),
  "gpui-base": names("gpui-base").map((n) => (n === "ScrollHandle" ? "export const ScrollHandle = { new: () => ({}) };" : `export const ${n} = null;`)).join("\n"),
  herdr: names("herdr").map((n) => `export const ${n} = (...a) => fake.${n}(...a);`).join("\n"),
};
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});

const tasks = new Set();
const cx = { focus_handle: () => ({}), notify() {}, sleep: (ms) => new Promise((r) => setTimeout(r, ms)), timer: { every() {}, after() {} }, spawn(run) {
  let over = false;
  const task = run(cx).finally(() => { over = true; tasks.delete(task); });
  if (!/watchFolder|nextCommand|woken/.test(String(run))) tasks.add(task); // these never end (the last: the rows' views)
  return { is_done: () => over };
} };
const settle = async () => { while (tasks.size) await Promise.all(tasks); };

try {
  const { default: Files } = await import("./main.js");
  for (const repo of ["a", "clean"]) {
    mkdirSync(join(top, repo, "sub/deep"), { recursive: true }); git(repo, "init", "-q");
    git(repo, "config", "user.email", "t@example.com"); git(repo, "config", "user.name", "t"); git(repo, "config", "commit.gpgsign", "false");
    for (const f of ["same", "edited", "sub/deep/gone"]) writeFileSync(join(top, repo, f), "one\ntwo\n");
    git(repo, "add", "-A"); git(repo, "commit", "-qm", "init");
  }
  writeFileSync(join(top, "a/edited"), "ONE\ntwo\nthree\n"); writeFileSync(join(top, "a/new file"), "x\ny"); rmSync(join(top, "a/sub"), { recursive: true });
  writeFileSync(join(top, "loose"), "hi");

  const panel = new Files(); panel.init({}, cx); await settle();
  const refresh = async () => { panel.refresh(cx, true); await settle(); };
  const list = (path) => panel.entries.get(path).map((e) => e.name);
  assert.equal(panel.error, null);
  // Closed repos in a folder that isn't one already say whether they changed.
  assert.deepEqual(list(""), ["a", "clean", "loose"]);
  assert.deepEqual([panel.nestedGit.get("a").rootMark, panel.nestedGit.get("clean").rootMark], ["M", undefined]);

  // Line counts, untracked files included; deleted files stay, with their folders.
  const mark = (f) => { const { mark, add, del } = panel.nestedGit.get("a").marks[join(top, "a", f)]; return [mark, add, del]; };
  assert.deepEqual([mark("edited"), mark("new file"), mark("sub/deep/gone")], [["M", 2, 1], ["A", 2, 0], ["D", 0, 2]]);
  for (const f of ["a", "a/sub", "a/sub/deep"]) { panel.toggle(f, cx); await settle(); await refresh(); }
  assert.deepEqual([list("a"), list("a/sub"), list("a/sub/deep")], [["sub", "edited", "new file", "same"], ["deep"], ["gone"]]);
  git("a", "add", "-A"); git("a", "commit", "-qm", "rest"); await refresh();
  assert.deepEqual([panel.error, list("a")], [null, ["edited", "new file", "same"]]);

  // A double-click opens one tab, in the file's own repo; another click goes back to it.
  panel.open("a/edited", cx); panel.open("a/edited", cx); await settle();
  assert.deepEqual(fake.opened, [{ mod: "repo-changes", name: "edited", props: { diff: { root: join(top, "a"), path: "edited", on: null } } }]);
  fake.tabs.push({ id: "new1" }); panel.open("a/edited", cx); await settle();
  assert.deepEqual([fake.opened.length, fake.ran], [1, [["tab.select", { id: "new1" }]]]);
  panel.open("loose", cx); await settle();
  assert.deepEqual(fake.opened[1].props.diff, { root: top, path: "loose", on: null });

  // With a file's tab in front the tree stays, and knows its file.
  fake.panesNow = [{ ...term, cwd: "/elsewhere" }, { pane: "d", tab: "new1", terminal: null, mod: "repo-changes" }]; fake.front = "d";
  await refresh();
  assert.deepEqual([panel.root, panel.activeFile()], [top, "a/edited"]);
  // Rows are views, and a folder is gone through again only when something in it changed: what is asked for, and what is
  // drawn again, after each kind of change. The views are stand-ins: a row that reads the same keeps its own.
  {
    const p = new Files(); p.init({}, cx);
    const asked = [], again = [], parts = new Map();
    p.list = { gen: 0, parts, wake() {}, row(key, sig) { asked.push(key); let part = parts.get(key); if (!part) parts.set(key, part = { view: { key } }); if (part.sig !== sig) again.push(key); part.sig = sig; return part.view; } };
    const file = (name) => ({ name, dir: false }), gitOf = (marks, changed = {}) => ({ marks, changed, ignored: new Set(), root: "/r", checkout: "/r" });
    Object.assign(p, { root: "/r", folders: new Set(["x", "y"]), git: gitOf({}), selection: new Set(),
      entries: new Map([["", [{ name: "x", dir: true }, { name: "y", dir: true }, file("top")]], ["x", [file("a"), file("b")]], ["y", [file("c")]]]) });
    const draw = (highlight = null) => { asked.length = again.length = 0; p.tree = []; p.listRows({}, highlight, null); return [asked.join(), again.join(), p.tree.join()]; };
    const all = "x,x/a,x/b,y,y/c,top";
    assert.deepEqual(draw(), [all, all, all]);
    assert.deepEqual(draw(), ["", "", all]); // nothing changed: no folder is gone through
    p.selection = new Set(["x/a"]); assert.deepEqual(draw(), ["x/a,x/b", "x/a", all]);
    p.selection = new Set(["y/c"]); assert.deepEqual(draw(), ["x/a,x/b,y/c", "x/a,y/c", all]);
    p.selection = new Set(); draw();
    assert.deepEqual(draw("top"), ["x,y,top", "top", all]); // the keyboard's row
    draw();
    p.git = gitOf({ "/r/y/c": { mark: "M", path: "y/c", group: "unstaged", add: 2 } }, { "/r/y": "M" });
    assert.deepEqual(draw(), ["x,y,y/c,top", "y,y/c", all]); // a status: its folder and the folder's own row
    p.over = { dir: "x" }; assert.deepEqual(draw(), ["x,x/a,x/b,y,top", "x,x/a,x/b", all]); // a drop aimed at x: it and what is in it
    p.over = null; draw();
    p.folders.delete("x"); const folded = "x,y,y/c,top";
    assert.deepEqual(draw(), ["x,y,top", "x", folded]);
    p.folders.add("x"); assert.deepEqual(draw(), ["x,x/a,x/b,y,top", "x", all]); // unfolded: its rows are asked for again, not taken as kept
    p.made("x/new", false); assert.equal(draw()[2], "x,x/a,x/b,x/new,y,y/c,top"); // a change inside a folder's list
    p.list.gen++; assert.equal(draw()[0], "x,x/a,x/b,x/new,y,y/c,top"); // the views were let go: every folder again
  }
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
process.exit(0);
