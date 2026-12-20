// node test.mjs: opens files of a throwaway repo as the tab does.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const top = realpathSync(mkdtempSync(join(tmpdir(), "repo-changes-")));
const git = (...args) => execFileSync("git", ["-C", top, ...args]);
globalThis.fake = {
  window: () => ({ active: true }), props: () => ({ diff: fake.file }), theme: () => ({}), settings: () => ({}), spaces: () => [], panes: () => [],
  readTextFile: async (path) => readFileSync(path, "utf8"),
  exec: (cmd, args, { cwd }) => new Promise((done) => execFile(cmd, args, { cwd }, (e, stdout, stderr) => done({ code: e ? e.code : 0, stdout, stderr }))),
};
const stubs = {
  "gpui-kit": "export class View {} export const div = null;",
  "gpui-base": `export const v_flex = null, h_flex = null, Editor = null, Scrollbar = null, v_virtual_list = null;
    export const EditorState = { new: (o) => ({ text: o.value, release() {} }) };`,
  herdr: Object.keys(fake).map((k) => `export const ${k} = (...a) => fake.${k}(...a);`).join("\n"),
};
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});

try {
  const { default: FileTab, tokens } = await import("./main.js");
  const samples = {
    "a.ts": ['  const x = await load("https://a.b", 12); // done', " * doc line", "  return <p>don't</p>", "a * b / c", ""],
    "a.py": ["def f(x):  # note", "    return f'{x}' + \"#no\""], "a.json": ['  "key": [true, "v"],'], "a.md": ["# it's plain"],
  };
  for (const [path, lines] of Object.entries(samples)) for (const line of lines) assert.equal(tokens(line, path).map(([part]) => part).join(""), line);
  assert.deepEqual(tokens('f("//x") // y', "a.ts"), [["f", "ansi4"], ["(", null], ['"//x"', "ansi2"], [") ", null], ["// y", "muted"]]);
  assert.deepEqual(tokens('"k": "#v"', "a.yaml"), [['"k"', "ansi4"], [": ", null], ['"#v"', "ansi2"]]);

  const open = async (path, root = top, range) => {
    fake.file = { root, path, on: null, range };
    const tab = new FileTab(); let work;
    tab.init({}, { notify() {}, timer: { every() {} }, spawn(run) { work = run(this); } }); await work;
    return tab.code?.text ?? tab.rows.map((r) => r.kind + r.text);
  };
  git("init", "-q"); git("config", "user.email", "t@example.com"); git("config", "user.name", "t"); git("config", "commit.gpgsign", "false");
  for (const name of ["same", "edited", "gone"]) writeFileSync(join(top, name), "one\n");
  git("add", "-A"); git("commit", "-qm", "init");
  writeFileSync(join(top, "edited"), "ONE\n"); writeFileSync(join(top, "new"), "x\ny\n"); writeFileSync(join(top, "bin"), "\0"); rmSync(join(top, "gone"));
  assert.deepEqual((await open("edited")).slice(1), ["-one", "+ONE"]);
  assert.deepEqual((await open("new")).slice(1), ["+x", "+y"]);
  assert.deepEqual((await open("gone")).slice(1), ["-one"]);
  assert.equal(await open("same"), "one\n"); // no changes: its text
  assert.match((await open("bin"))[0], /Binary file/);
  // Between two commits: what is uncommitted doesn't show.
  const head = () => git("rev-parse", "HEAD").toString().trim(), first = head();
  assert.deepEqual((await open("same", top, { from: null, to: first })).slice(1), ["+one"]);
  git("add", "edited"); git("commit", "-qm", "second"); writeFileSync(join(top, "edited"), "later\n");
  assert.deepEqual((await open("edited", top, { from: first, to: head() })).slice(1), ["-one", "+ONE"]);
  git("checkout", "-q", "--", "edited");
  rmSync(join(top, ".git"), { recursive: true });
  assert.equal(await open("edited"), "ONE\n"); // outside a repo too
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
