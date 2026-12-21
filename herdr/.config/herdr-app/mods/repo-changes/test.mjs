// node test.mjs: opens files of a throwaway repo as the tab does.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const top = realpathSync(mkdtempSync(join(tmpdir(), "repo-changes-")));
const git = (...args) => execFileSync("git", ["-C", top, ...args]);
globalThis.fake = {
  clicks: [], drawn: [],
  window: () => ({ active: true }), props: () => ({ diff: fake.file }), theme: () => ({}), settings: () => ({}), spaces: () => [], panes: () => [], appHome: () => join(top, "app"), shared: () => null, setShared() {}, run() {}, notify({ body }) { throw new Error(body); },
  checking: () => true, nextCommand: () => null,
  readTextFile: async (path) => readFileSync(path, "utf8"),
  exec: (cmd, args, { cwd } = {}) => cmd === "herdr-app" ? (fake.opened = JSON.parse(args[2]), { code: 0, stdout: '{"tab":"x"}' }) : new Promise((done) => execFile(cmd, args, { cwd }, (e, stdout, stderr) => done({ code: e ? e.code : 0, stdout, stderr }))),
};
const stubs = {
  // Elements that take any call, and note what was drawn and what a click does.
  "gpui-kit": `export class View {} export const image = null;
    const el = new Proxy({}, { get: (_, name) => (...args) => { if (name === "when" && args[0]) args[1](el); if (name === "on_click") { if (fake.inList) throw new Error("no handlers in a list's rows"); fake.clicks.push(args[0]); } if (name === "on_item_click") fake.item = args[0]; if (name === "on_mouse_down") fake.press = args[1]; if (name === "child" && typeof args[0] === "string") fake.drawn.push(args[0]); return el; } });
    export const div = () => el;`,
  "gpui-base": `import { div } from "gpui-kit"; export const v_flex = div, h_flex = div, Scrollbar = div(), Editor = null, TextView = null;
    export const v_virtual_list = (_id, count, sizes, key, render) => { if (Array.isArray(sizes) && sizes.length !== count) throw new Error("sizes"); if (count) key(0); fake.inList = true; render({ start: 0, end: count }); fake.inList = false; return div(); };
    export const ScrollHandle = { new: () => ({ scroll_to_item(i) { fake.page = i; } }) };
    export const VirtualListScrollHandle = { new: () => ({ at: [], scroll_to_item(i) { this.at.push(i); } }) };
    export const EditorState = { new: (o) => ({ text: o.value, release() {} }) };`,
  herdr: Object.keys(fake).filter((k) => typeof fake[k] === "function").map((k) => `export const ${k} = (...a) => fake.${k}(...a);`).join("\n"),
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
  // The marks by the scroll bar: a run each, near ones of a long file joined.
  {
    const marks = async (from, to) => {
      writeFileSync(join(top, "long"), from.join("\n") + "\n"); git("add", "long"); git("commit", "-qm", "long");
      writeFileSync(join(top, "long"), to.join("\n") + "\n"); await open("long"); fake.tab.render();
      return fake.tab.marks.map(({ kind, at, end }) => [kind, at, end]);
    };
    const long = (n, edit) => Array.from({ length: n }, (_, i) => edit?.(i) ?? `${i}`);
    assert.deepEqual(await marks(long(9), long(9, (i) => [2, 3, 7].includes(i) ? "x" : null)), [["-", 2, 4], ["+", 4, 6], ["-", 9, 10], ["+", 10, 11]]);
    assert.deepEqual(await marks(long(4000), long(4000, (i) => i < 100 && i % 5 === 0 || i === 3999 ? "x" : null)), [["-", 0, 115], ["+", 1, 116], ["-", 4019, 4020], ["+", 4020, 4021]]);
    git("rm", "-qf", "long"); git("commit", "-qm", "short"); await open("same"); assert.deepEqual(fake.tab.marks, []);
  }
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

  // A spreadsheet: its cells as Excel shows them, another sheet on a click, and as it was in a commit.
  mkdirSync(join(top, "app/mods"), { recursive: true }); symlinkSync(import.meta.dirname, join(top, "app/mods/repo-changes"));
  const workbook = (word) => execFileSync("python3", ["-c", `
import sys, zipfile
z, ns = zipfile.ZipFile(sys.argv[1], "w"), 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
z.writestr("xl/workbook.xml", f'<workbook {ns} xmlns:r="{rel}"><sheets><sheet name="One" r:id="a"/><sheet name="Secret" state="hidden" r:id="b"/><sheet name="Two" r:id="b"/></sheets></workbook>')
z.writestr("xl/_rels/workbook.xml.rels", f'<Relationships><Relationship Id="a" Type="{rel}/worksheet" Target="worksheets/s1.xml"/><Relationship Id="b" Type="{rel}/worksheet" Target="/xl/worksheets/s2.xml"/></Relationships>')
z.writestr("xl/sharedStrings.xml", f'<sst {ns}><si><r><t>Hel</t></r><r><t>lo</t></r></si></sst>')
z.writestr("xl/styles.xml", f'<styleSheet {ns}><fonts><font/><font><b/><color rgb="FF000000"/></font></fonts><fills><fill><patternFill/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/></patternFill></fill></fills><borders><border/><border><left style="thin"/><right style="thin"/><top style="thin"/><bottom style="thin"><color rgb="FFBFBFBF"/></bottom></border></borders><cellXfs><xf/><xf numFmtId="4" fontId="1" fillId="1" borderId="1"/></cellXfs></styleSheet>')
z.writestr("xl/worksheets/s1.xml", f'<worksheet {ns}><sheetViews><sheetView><pane ySplit="1" state="frozen"/></sheetView></sheetViews><cols><col min="3" max="3" width="20" hidden="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>{sys.argv[2]}</t></is></c></row><row r="3"><c r="A3" s="1"><v>1234.5</v></c><c r="B3"><f>A3*2</f></c><c r="D3" t="b"><v>1</v></c></row></sheetData><mergeCells><mergeCell ref="A5:B6"/></mergeCells></worksheet>')
z.writestr("xl/worksheets/s2.xml", f'<worksheet {ns}><sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData></worksheet>')
z.close()`, join(top, "b.xlsx"), word]);
  workbook("old"); git("add", "b.xlsx"); git("commit", "-qm", "book"); const old = head(); workbook("now");
  const cells = (s) => s.rows.slice(0, s.rows.findLastIndex((r) => r.cells.length) + 1).map((r) => [r.r, ...r.cells.map((c) => c.t)]);
  await open("b.xlsx"); const book = fake.tab;
  assert.deepEqual([book.sheet.names, cells(book.sheet), book.sheet.frozen], [["One", "Two"], [[1, "Hello", "now"], [2], [3, "1,234.50", "=A3*2", "TRUE"]], 1]);
  assert.deepEqual([book.sheet.rows.length, book.sheet.widths.length], [60, 26]);
  fake.settings = () => ({ font_size: 13 });
  const draw = () => { fake.clicks = []; fake.drawn = []; book.render(); return fake.drawn; };
  assert.deepEqual(draw().filter((x) => ["A", "B", "C", "D", "Z", "1", "3", "Hello", "1,234.50", "One", "Two"].includes(x)), ["A", "B", "D", "Z", "Hello", "1", "1,234.50", "3", "One", "Two"]); // C is hidden
  let work; const ui = { notify() {}, spawn(run) { work = run(ui); } };
  // Columns: 46 for the numbers, then 71 (A, B: 9 wide), C hidden, D.
  const press = (x, click) => { fake.press({ local_position: { x } }); click(); return ["ABCD"[book.cell.c] + book.cell.r, book.cell.t, book.cell.f]; };
  assert.deepEqual(press(130, () => fake.item("3", ui)), ["B3", "=A3*2", "=A3*2"]);
  assert.deepEqual(press(50, () => fake.clicks[0]({}, ui)), ["A1", "Hello", undefined]); // the frozen row
  assert.deepEqual(press(200, () => fake.item("3", ui)), ["D3", "TRUE", undefined]);
  assert.deepEqual(press(20, () => fake.item("3", ui)), ["D3", "TRUE", undefined]); // on the row's number: nothing
  fake.settings = () => ({ font_size: 13, zoom: 2 }); assert.equal(press(260, () => fake.item("3", ui))[0], "B3");
  assert.ok(draw().includes("B3"));
  fake.clicks.at(-1)({}, ui); await work; assert.deepEqual([cells(book.sheet), book.cell], [[[1, "7"]], null]);
  const same = book.sheet; book.refresh(ui); await work; assert.equal(book.sheet, same); // unchanged: kept
  await open("b.xlsx", top, { from: null, to: old }); assert.equal(fake.tab.sheet.rows[0].cells[1].t, "old");
  writeFileSync(join(top, "bad.xlsx"), "no"); assert.match((await open("bad.xlsx"))[0], /isn't a readable/);
  assert.match((await open("none.xlsx"))[0], /gone/);

  // Odd cells don't stop the rest, and long text runs past the last column with anything in it.
  const odd = JSON.parse(execFileSync("python3", ["-c", `
import io, json, sys, zipfile
sys.path.insert(0, sys.argv[1]); sys.dont_write_bytecode = True
import sheet
f = io.BytesIO(open(sys.argv[2], "rb").read()); a, out = zipfile.ZipFile(f), io.BytesIO()
with zipfile.ZipFile(out, "w") as b:
    for n in a.namelist():
        x = a.read(n).decode()
        if n.endswith("s1.xml"): x = x.replace("<v>0</v>", "<v>99</v>").replace("<v>1234.5</v>", "<v>nan</v>").replace(">now<", ">" + "long " * 20 + "<").replace("A5:B6", "A4:B6").replace("</sheetData>", '<row r="4"><c r="A4" s="2"><v>1e10</v></c><c r="B4" s="2"/></row><row r="5"/><row r="6"/></sheetData>')
        b.writestr(n, x.replace("</cellXfs>", '<xf numFmtId="14" borderId="1"/></cellXfs>'))
print(json.dumps(sheet.sheet(out, 0)))`, import.meta.dirname, join(top, "b.xlsx")]).toString());
  assert.deepEqual(cells(odd).map((r) => r.map((x) => String(x).trim())), [["1", "", ("long ".repeat(20)).trim()], ["2"], ["3", "nan", "=A3*2", "TRUE"], ["4", "1e10"], ["5", ""], ["6", ""]]);
  assert.deepEqual([3, 4, 5].map((i) => [...new Set(odd.rows[i].cells[0].e)].sort().join("")), ["lrt", "lr", "blr"]);
  assert.ok(odd.rows[0].cells[1].n > 8); assert.equal(odd.rows[3].cells[0].n, 2);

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
  // F7: from change to change, also where the file's end stops the scrolling, and from the top once scrolled there.
  const { tab: view } = fake, { scroll } = view, high = 24, change = (by) => { scroll.at = []; view.step(by); return scroll.at; };
  fake.settings = () => ({ font_size: 13 });
  let y = 92 * high;
  Object.assign(scroll, { offset: () => ({ y }), content_size: () => ({ height: 302 * high }), viewport_size: () => ({ height: 60 * high }) });
  assert.deepEqual([change(-1), change(1)], [[], [243]]);
  y = 242 * high; assert.deepEqual([change(1), change(-1)], [[], [92]]);
  y = 0; assert.deepEqual(change(1), [92]);
  y = 150 * high; assert.deepEqual([change(1), change(-1)], [[243], [92]]);
  const huge = await open("huge");
  assert.match(huge[0], /too long/);
  assert.equal(huge.filter((l) => l.startsWith("@@@")).length, 2);
  writeFileSync(join(top, "fresh"), long(20500, []));
  assert.match((await open("fresh")).at(-1), /cut here/);
  rmSync(join(top, ".git"), { recursive: true });
  assert.equal(await open("edited"), "ONE\n"); // outside a repo too
  console.log("ok");
} finally { rmSync(top, { recursive: true, force: true }); }
