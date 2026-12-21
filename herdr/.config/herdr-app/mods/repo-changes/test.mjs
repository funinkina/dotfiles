// node test.mjs: opens files of a throwaway repo as the tab does.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const top = realpathSync(mkdtempSync(join(tmpdir(), "repo-changes-")));
const git = (...args) => execFileSync("git", ["-C", top, ...args]);
globalThis.fake = {
  window: () => ({ active: true }), props: () => ({ diff: fake.file }), theme: () => ({}), settings: () => ({}), spaces: () => [], panes: () => [], appHome: () => join(top, "app"), shared: () => null, setShared() {}, run() {}, notify({ body }) { throw new Error(body); },
  readTextFile: async (path) => readFileSync(path, "utf8"),
  exec: (cmd, args, { cwd } = {}) => cmd === "herdr-app" ? (fake.opened = JSON.parse(args[2]), { code: 0, stdout: '{"tab":"x"}' }) : new Promise((done) => execFile(cmd, args, { cwd }, (e, stdout, stderr) => done({ code: e ? e.code : 0, stdout, stderr }))),
};
const stubs = {
  "gpui-kit": "export class View {} export const div = null, image = null;",
  "gpui-base": `export const v_flex = null, h_flex = null, Editor = null, Scrollbar = null, TextView = null, v_virtual_list = null;
    export const ScrollHandle = { new: () => ({ scroll_to_item(i) { fake.page = i; } }) };
    export const VirtualListScrollHandle = { new: () => ({ at: [], scroll_to_item(i) { this.at.push(i); } }) };
    export const EditorState = { new: (o) => ({ text: o.value, release() {} }) };`,
  herdr: Object.keys(fake).map((k) => `export const ${k} = (...a) => fake.${k}(...a);`).join("\n"),
};
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});

try {
  const { default: FileTab, tokens } = await import("./main.js"), { handleLink } = await import("./link.js"), { pieces } = await import("./src/markdown.js");
  const samples = {
    "a.ts": ['  const x = await load("https://a.b", 12); // done', " * doc line", "  return <p>don't</p>", "a * b / c", ""],
    "a.py": ["def f(x):  # note", "    return f'{x}' + \"#no\""], "a.json": ['  "key": [true, "v"],'], "a.md": ["# it's plain"],
  };
  for (const [path, lines] of Object.entries(samples)) for (const line of lines) assert.equal(tokens(line, path).map(([part]) => part).join(""), line);
  assert.deepEqual(tokens('f("//x") // y', "a.ts"), [["f", "ansi4"], ["(", null], ['"//x"', "ansi2"], [") ", null], ["// y", "muted"]]);
  assert.deepEqual(tokens('"k": "#v"', "a.yaml"), [['"k"', "ansi4"], [": ", null], ['"#v"', "ansi2"]]);

  const open = async (path, root = top, range, changes) => {
    fake.file = { root, path, on: null, range, changes };
    const tab = fake.tab = new FileTab(); let work;
    tab.init({}, { notify() {}, timer: { every() {} }, spawn(run) { work = run(this); } }); await work;
    return tab.code?.text ?? tab.rows.map((r) => r.kind + r.text);
  };
  // Markdown in pieces: cut at local pictures and at headings something links to, not inside code.
  assert.deepEqual(pieces("# A\n\ntext\n\n```\n# B\n\n![x](no.png)\n```\n"), [{ text: "# A\n\ntext\n\n```\n# B\n\n![x](no.png)\n```\n" }]);
  assert.deepEqual(pieces("[go](#the-end) [r]\n\n![a b](img/a%20b.png \"t\")\n\nmid ![in](b.png)\n\n![web](https://x/y.png)\n\n# The `End`!\nbye\n\n[r]: /u").map((p) => p.anchor ?? p.picture ?? p.text.split("\n")[0]),
    ["[go](#the-end) [r]", "img/a b.png", "", "the-end"]);
  assert.ok(pieces("[go](#x)\n\n# X\n\n[r]: /u").every((p) => p.text.endsWith("[r]: /u")));
  assert.equal(pieces("[go](#x) a[^1]\n\n# X\n\n[^1]: note").length, 1);
  assert.deepEqual(pieces("---\nname: x\n---\n\nhi"), [{ text: "```yaml\nname: x\n```\n\n\nhi" }]);
  assert.deepEqual(pieces("[b](#x-1)\n# X\n# X").map((p) => p.anchor), [undefined, "x-1"]);

  assert.deepEqual(pieces("\uFEFF# T\n\n[a](#t) [b] [c](#low)\n\nMid\n===\n\nLow\n---\nx\n\n[b]: #mid").map((p) => p.anchor), ["t", "mid", "low"]);
  assert.equal(pieces("---\n\n# Title\n\n---\n")[0].text, "---\n\n# Title\n\n---\n"); // a rule, not settings

  git("init", "-q"); git("config", "user.email", "t@example.com"); git("config", "user.name", "t"); git("config", "commit.gpgsign", "false");
  for (const name of ["same", "edited", "gone"]) writeFileSync(join(top, name), "one\n");
  git("add", "-A"); git("commit", "-qm", "init");
  writeFileSync(join(top, "edited"), "ONE\n"); writeFileSync(join(top, "new"), "x\ny\n"); writeFileSync(join(top, "bin"), "\0"); rmSync(join(top, "gone"));
  assert.deepEqual(await open("edited"), ["-one", "+ONE"]);
  assert.deepEqual(await open("new"), ["+x", "+y"]);
  assert.deepEqual(await open("gone"), ["-one"]);
  assert.equal(await open("same"), "one\n"); // no changes: its text
  assert.match((await open("bin"))[0], /Binary file/);
  // Between two commits: what is uncommitted doesn't show.
  const head = () => git("rev-parse", "HEAD").toString().trim(), first = head();
  assert.deepEqual(await open("same", top, { from: null, to: first }), ["+one"]);
  git("add", "edited"); git("commit", "-qm", "second"); writeFileSync(join(top, "edited"), "later\n");
  assert.deepEqual(await open("edited", top, { from: first, to: head() }), ["-one", "+ONE"]);
  git("checkout", "-q", "--", "edited");
  // A Markdown file: its pieces, its picture linked into Herdr's folder, and where its links go.
  mkdirSync(join(top, "docs")); writeFileSync(join(top, "docs/pic.png"), "PNG");
  writeFileSync(join(top, "docs/a.md"), "[x](#end)\n\n![p](pic.png)\n\n# End\n");
  await open("docs/a.md");
  const tab = fake.tab, web = [], cx = { open_url: (url) => web.push(url), spawn: (run) => (fake.work = run()) };
  assert.ok(tab.rendered && tab.found);
  assert.equal(readFileSync(join(top, "app", tab.pieces[1].src), "utf8"), "PNG");
  tab.follow("#end", cx); assert.equal(fake.page, 2);
  tab.follow("https://x.y/", cx); tab.follow("pic.png", cx);
  assert.deepEqual(web, ["https://x.y/", `file://${top}/docs/pic.png`]);
  web.length = 0; tab.follow("x%23y%3F.pdf", cx); tab.follow("#%ZZ", cx); tab.follow("a%ZZ.pdf", cx);
  assert.deepEqual(web, [`file://${top}/docs/x%23y%3F.pdf`, `file://${top}/docs/a%25ZZ.pdf`]);
  tab.follow("../b%20c.md#part", cx); await fake.work;
  assert.deepEqual(fake.opened.props.diff, { root: top, path: "b c.md", on: null });
  await open("edited"); assert.equal(fake.tab.pieces, null);
  // From the Git Panel: a new one rendered, untracked, staged or in a commit; an edited one as its changes.
  const shows = async (...how) => { await open("docs/a.md", top, ...how); return [fake.tab.rendered, fake.tab.pieces?.length]; };
  assert.deepEqual(await shows(undefined, true), [true, 3]);
  git("add", "docs/a.md"); assert.deepEqual(await shows(undefined, true), [true, 3]);
  const before = head(); git("commit", "-qm", "docs"); const added = head();
  writeFileSync(join(top, "docs/a.md"), "[x](#end)\n\nmore\n"); // the commit's text shows, not this
  assert.deepEqual(await shows({ from: before, to: added }), [true, 3]);
  assert.deepEqual(await shows(undefined, true), [false, 1]);
  git("commit", "-qam", "edit"); assert.deepEqual(await shows({ from: added, to: head() }), [false, 1]);
  // A click on its path in a terminal: from the repo's top. One that isn't there is left to Herdr.
  const click = (path) => handleLink({ link: { kind: "file", path } });
  assert.equal(await click(join(top, "docs/a.md")), "handled");
  assert.deepEqual(fake.opened.props.diff, { root: top, path: "docs/a.md", on: null });
  assert.deepEqual([await click(join(top, "docs/none.md")), await click(null)], ["pass", "pass"]);

  // All of the file, opened a little above its first change; one too long has only its hunks.
  const long = (n, at) => Array.from({ length: n }, (_, i) => (at.includes(i) ? "new" : `l${i}`)).join("\n") + "\n";
  for (const [name, n] of [["long", 300], ["huge", 20500]]) {
    writeFileSync(join(top, name), long(n, [])); git("add", name); git("commit", "-qm", name);
    writeFileSync(join(top, name), long(n, [100, 250]));
  }
  const all = await open("long");
  assert.equal(all.length, 302);
  assert.deepEqual([all[0], ...all.slice(100, 103), all.at(-1)], [" l0", "-l100", "+new", " l101", " l299"]);
  assert.deepEqual([fake.tab.rows[101].number, fake.tab.rows.at(-1).number, fake.tab.scroll.at], [101, 300, [92]]);
  const huge = await open("huge");
  assert.match(huge[0], /too long/);
  assert.equal(huge.filter((l) => l.startsWith("@@@")).length, 2);
  writeFileSync(join(top, "fresh"), long(20500, []));
  assert.match((await open("fresh")).at(-1), /cut here/);
  rmSync(join(top, ".git"), { recursive: true });
  assert.equal(await open("edited"), "ONE\n"); // outside a repo too
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
