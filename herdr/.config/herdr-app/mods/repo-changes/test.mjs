// node test.mjs: runs the panel's git logic on throwaway repos.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const top = realpathSync(mkdtempSync(join(tmpdir(), "repo-changes-")));
const git = (repo, ...args) => execFileSync("git", ["-C", join(top, repo), ...args], { encoding: "utf8" }).trim();
globalThis.fake = {
  cwd: top, home: () => "/nowhere", window: () => ({ active: true }), props: () => ({}), theme: () => ({}), settings: () => ({}),
  spaces: () => [{ active: true, folder: fake.cwd }], panes: () => [], focused: () => ({ cwd: fake.cwd }),
  readTextFile: async (path) => readFileSync(path, "utf8"),
  watchFolder: () => Object.assign(new Promise(() => {}), { cancel() {} }),
  exec: (cmd, args, { cwd } = {}) => new Promise((done) => execFile(cmd, args, { cwd }, (e, stdout, stderr) => done({ code: e ? e.code : 0, stdout, stderr }))),
};
const stubs = {
  "gpui-kit": "export class View {} export const div = null;",
  "gpui-base": `export const v_flex = null, h_flex = null, Input = null, Scrollbar = null, v_virtual_list = null;
    export const InputState = { new: () => ({ on() {}, value: () => "", set_value() {} }) };`,
  herdr: `export const { ${Object.keys(fake).filter((k) => k !== "cwd").join(", ")} } = fake;`,
};
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});

const tasks = new Set(), sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cx = { focus_handle: () => ({}), notify() {}, sleep, timer: { every() {} }, spawn(run) {
  let over = false;
  const task = run(cx).finally(() => { over = true; tasks.delete(task); });
  // Folder watches never end; only git work counts as pending.
  if (!String(run).includes("watchFolder")) tasks.add(task);
  return { is_done: () => over };
} };
const settle = async () => { while (tasks.size) await Promise.all(tasks); };

try {
  for (const repo of ["a", "b b", "clean"]) {
    mkdirSync(join(top, repo)); git(repo, "init", "-q");
    git(repo, "config", "user.email", "t@example.com"); git(repo, "config", "user.name", "t"); git(repo, "config", "commit.gpgsign", "false");
    writeFileSync(join(top, repo, "same.txt"), "one\n"); git(repo, "add", "-A"); git(repo, "commit", "-qm", "init");
  }
  mkdirSync(join(top, "plain"));
  const edit = (repo, text) => writeFileSync(join(top, repo, "same.txt"), text);
  edit("a", "one\ntwo\n"); edit("b b", "ONE\n"); writeFileSync(join(top, "b b", "new.txt"), "x\ny\n");

  const { default: Panel, tokens } = await import("./main.js");
  const samples = {
    "a.ts": ['  const x = await load("https://a.b", 12); // done', " * doc line", "  return <p>don't</p>", "a * b / c", ""],
    "a.py": ["def f(x):  # note", "    return f'{x}' + \"#no\""], "a.json": ['  "key": [true, "v"],'], "a.md": ["# it's plain"],
  };
  for (const [path, lines] of Object.entries(samples)) for (const line of lines) assert.equal(tokens(line, path).map(([part]) => part).join(""), line);
  assert.deepEqual(tokens('f("//x") // y', "a.ts"), [["f", "ansi4"], ["(", null], ['"//x"', "ansi2"], [") ", null], ["// y", "muted"]]);
  assert.deepEqual(tokens('"k": "#v"', "a.yaml"), [['"k"', "ansi4"], [": ", null], ['"#v"', "ansi2"]]);
  const panel = new Panel();
  const refresh = async () => { panel.refresh(cx, true); await settle(); };
  panel.init({}, cx); await settle();

  assert.equal(panel.error, null);
  assert.equal(panel.roots.length, 3);
  assert.deepEqual(panel.files.map((f) => f.id.slice(top.length + 1)), ["a/same.txt", "b b/same.txt", "b b/new.txt"]);
  assert.equal(panel.target(), join(top, "a"));

  // Same relative path in two repos: the diff and the commit follow the picked one.
  panel.pick(panel.files[1], cx); await settle();
  assert.ok(panel.rows.some((r) => r.kind === "+" && r.text === "ONE"));
  panel.message = "from b"; panel.commit(cx); await settle();
  assert.equal(git("b b", "log", "-1", "--format=%s"), "from b");
  assert.equal(git("a", "log", "-1", "--format=%s"), "init");

  // The open file goes away mid-message: don't aim the commit at another repo.
  edit("b b", "again\n"); await refresh();
  panel.pick(panel.files.find((f) => f.root.endsWith("b b")), cx); await settle();
  panel.message = "for b"; edit("b b", "ONE\n"); await refresh();
  assert.equal(panel.target(), undefined);
  panel.commit(cx); await settle();
  assert.equal(git("a", "log", "-1", "--format=%s"), "init");

  // One broken repo doesn't hide the rest.
  writeFileSync(join(top, "clean", ".git", "HEAD"), "junk"); await refresh();
  assert.deepEqual(panel.failed.map((f) => f.root), [join(top, "clean")]);
  assert.equal(panel.files.length, 1);

  // A repo that goes away takes its watch with it.
  rmSync(join(top, "clean"), { recursive: true }); await refresh();
  assert.deepEqual([...panel.context.watches.keys()], [join(top, "a"), join(top, "b b")]);

  // Inside one repo it behaves like the stock panel.
  panel.message = ""; fake.cwd = join(top, "a"); await refresh();
  assert.deepEqual([panel.multi, panel.files.length, panel.target()], [false, 1, join(top, "a")]);
  fake.cwd = join(top, "plain"); await refresh();
  assert.equal(panel.error, "Not a git repository");
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
process.exit(0);
