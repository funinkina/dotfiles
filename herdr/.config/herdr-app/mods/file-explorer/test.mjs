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
  if (!/watchFolder|nextCommand/.test(String(run))) tasks.add(task); // these never end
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
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
process.exit(0);
