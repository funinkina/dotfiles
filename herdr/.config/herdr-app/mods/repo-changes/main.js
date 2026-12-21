// src/main.js
import { View, div as div2, image } from "gpui-kit";
import { v_flex as v_flex2, h_flex as h_flex2, Editor, EditorState, Scrollbar as Scrollbar2, ScrollHandle, TextView, VirtualListScrollHandle, v_virtual_list as v_virtual_list2 } from "gpui-base";
import { spaces as spaces2, panes, appHome as appHome2, exec as exec3, readTextFile as readTextFile2, theme, settings as settings2, window, props, checking, nextCommand } from "herdr";

// open.js
import { spaces, shared, setShared, run, exec, notify } from "herdr";

// src/markdown.js
var isMarkdown = (path) => /\.(md|markdown|mdx)$/i.test(path);
var PICTURE = /^ {0,3}!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+["'(].*)?\)\s*$/;
var DEFINITION = /^ {0,3}\[(?!\^)[^\]]+\]:\s*\S/;
var decode = (text) => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};
var slug = (heading) => heading.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").trim().replace(/\s/g, "-");
function pieces(source) {
  const text = source.replace(/^\uFEFF/, "").replace(/^---\r?\n(?=[\w-]+:)([\s\S]*?)\r?\n---[ \t]*(?=\r?\n|$)/, "```yaml\n$1\n```\n");
  const lines = text.split(/\r?\n/);
  if (lines.some((line) => /^ {0,3}\[\^[^\]]+\]:/.test(line))) return [{ text }];
  const linked = new Set([...text.matchAll(/\]\(#([^)\s]+)|\]:\s*#(\S+)|href="#([^"]+)"/g)].map((m) => decode(m[1] ?? m[2] ?? m[3]).toLowerCase()));
  const out = [{ lines: [] }], definitions = [], seen = /* @__PURE__ */ new Map();
  let fence = null;
  lines.forEach((line, i) => {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (mark && !fence) fence = mark[1];
    else if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = null;
    else if (!fence) {
      const heading = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/.exec(line) ?? (!lines[i - 1]?.trim() && /^ {0,3}(=+|-+)\s*$/.test(lines[i + 1] ?? "") ? /^ {0,3}([^\s>|*+-].*)$/.exec(line) : null);
      if (heading) {
        const name = slug(heading[1]), count = seen.get(name) ?? 0, anchor = count ? `${name}-${count}` : name;
        seen.set(name, count + 1);
        if (linked.has(anchor)) out.push({ anchor, lines: [] });
      }
      if (DEFINITION.test(line)) definitions.push(line);
      const picture = !lines[i - 1]?.trim() && !lines[i + 1]?.trim() && PICTURE.exec(line);
      const path = picture && (picture[2] ?? picture[3]);
      if (path && !/^([a-z][a-z\d+.-]*:|\/\/)/i.test(path)) return void out.push({ picture: decode(path.split(/[?#]/, 1)[0]), alt: picture[1] }, { lines: [] });
    }
    out.at(-1).lines.push(line);
  });
  const cut = out.length > 1 && definitions.length ? `

${definitions.join("\n")}` : "";
  return out.filter((p) => p.picture || p.lines.some((line) => line.trim())).map(({ lines: lines2, ...piece }) => piece.picture ? piece : { ...piece, text: lines2.join("\n") + cut });
}

// open.js
var MOD = "repo-changes";
var SHOWN = `${MOD}.shown`;
var tabs = (s) => (s?.tabs ?? []).map((t) => t.id);
var opening = /* @__PURE__ */ new Set();
async function openFile({ root, path, on = null, range = null, changes = false, file = `${root}/${path}` }) {
  const key = range ? `${range.from}..${range.to}` : changes && isMarkdown(path) ? "changes" : null, shown = shared(SHOWN) ?? {};
  const open = tabs(spaces().find((s) => s.active)).find((tab) => shown[tab]?.path === file && shown[tab].on === on && (shown[tab].range ?? null) === key);
  if (open) return run("tab.select", { id: open });
  const id = JSON.stringify([file, on, key]);
  if (opening.has(id)) return;
  opening.add(id);
  try {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const r = await exec("herdr-app", ["do", "tab.new", JSON.stringify({ mod: MOD, name: range ? `${name} @ ${range.title}` : name, props: { diff: { root, path, on, ...range ? { range } : {}, ...key === "changes" ? { changes } : {} } } })]);
    if (r.code !== 0) throw new Error(r.stderr || r.stdout);
    const live = new Set(spaces().flatMap(tabs));
    setShared(SHOWN, { ...Object.fromEntries(Object.entries(shared(SHOWN) ?? {}).filter(([tab]) => live.has(tab))), [JSON.parse(r.stdout).tab]: { path: file, on, range: key } });
  } catch (e) {
    notify({ title: "Couldn't open it", body: String(e?.message ?? e), level: "error" });
  } finally {
    opening.delete(id);
  }
}

// src/sheet.js
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { appHome, exec as exec2, readTextFile, settings } from "herdr";
var isSheet = (path) => /\.(xlsx|xlsm)$/i.test(path);
var script;
async function readSheet({ root, path, on, range }, at, stamp = "") {
  script ??= await readTextFile(`${appHome()}/mods/repo-changes/sheet.py`);
  const r = range ? await exec2("sh", ["-c", 'git show "$1" | python3 -c "$2" - "$3"', "sh", `${range.to}:${path}`, script, String(at)], { cwd: root, on }) : await exec2("python3", ["-c", script, `${root}/${path}`, String(at), stamp], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop());
  return r.stdout ? JSON.parse(r.stdout) : null;
}
function letters(c) {
  return (c > 25 ? letters(Math.floor(c / 26) - 1) : "") + String.fromCharCode(65 + c % 26);
}
var PAGE = "#ffffff";
var INK = "#000000";
var DIM = "#767676";
var GRID = "#e0e0e0";
var HEAD = "#f3f3f3";
var HEAD_LINE = "#cfcfcf";
var HEAD_INK = "#5f5f5f";
var FREEZE = "#a6a6a6";
var GREEN = "#107c41";
var NUMBERS = 46;
function drawSheet(sheet, size, scroll, cell, choose, go) {
  if (sheet.size !== size) {
    sheet.size = size;
    sheet.left = [NUMBERS];
    for (const w of sheet.widths) sheet.left.push(sheet.left.at(-1) + (w && Math.round(w * size * 0.56 + 5)));
    for (const row of sheet.rows) row.px = Math.round(row.h * size * 1.45 + 7);
  }
  const { left, frozen } = sheet, letterRow = Math.round(size * 1.7), wide = (c, n = 1) => left[c + n] - left[c];
  const at = (x, y, w, h) => div().absolute().left(x).top(y).w(w).h(h);
  const head = (x, w, h, label) => at(x, 0, w, h).flex().items_center().justify_center().border_r(1).border_b(1).border_color(HEAD_LINE).bg(HEAD).text_color(HEAD_INK).text_size(size - 2).child(label);
  const drawCell = (row, c) => {
    const s = sheet.styles[c.s] ?? {}, w = wide(c.c, c.n), has = (side) => c.e?.includes(side), l = has("l") ? 1 : 0, u = has("t") ? 1 : 0, line = s.heavy ? 2 : 1;
    if (!w) return null;
    return at(left[c.c] - l, -u, w + l, row.px + u).overflow_hidden().px(5).py(3).flex().when(!s.wrap, (e) => e.items_center().whitespace_nowrap()).when(c.a === "right", (e) => e.justify_end().text_right()).when(c.a === "center", (e) => e.justify_center().text_center()).when(s.fill || c.o, (e) => e.bg(s.fill ?? PAGE)).text_color(c.raw ? DIM : s.ink ?? INK).when(s.b, (e) => e.font_bold()).when(s.i, (e) => e.italic()).when(c.e, (e) => e.border_color(s.line ?? INK).when(l, (b) => b.border_l(line)).when(u, (b) => b.border_t(line)).when(has("r"), (b) => b.border_r(line)).when(has("b"), (b) => b.border_b(line))).child(s.wrap ? div().w_full().whitespace_normal().child(c.t) : c.t);
  };
  const drawRow = (row) => div().relative().w_full().h(row.px).flex_none().when(sheet.grid || row === sheet.rows[frozen - 1], (e) => e.child(at(0, row.px - 1, left.at(-1), 1).bg(row === sheet.rows[frozen - 1] ? FREEZE : GRID))).children(row.cells.map((c) => drawCell(row, c)).filter(Boolean)).child(head(0, NUMBERS, row.px, String(row.r))).when(cell?.r === row.r, (e) => e.child(at(left[cell.c] - 1, 0, wide(cell.c, cell.n) + 1, row.px).border(2).border_color(GREEN)));
  const pick = (row, cx) => {
    const c = left.findIndex((x) => sheet.x < x) - 1;
    if (c < 0) return;
    const hit = row.cells.find((x) => x.c <= c && c < x.c + (x.n ?? 1));
    choose({ r: row.r, c: hit?.c ?? c, n: hit?.n ?? 1, t: hit?.t ?? "", f: hit?.f }, cx);
  };
  const rows = sheet.rows.slice(frozen);
  return v_flex().flex_1().min_h(0).text_size(size).bg(PAGE).text_color(INK).when(cell, (e) => e.child(h_flex().id("cell-bar").flex_none().max_h(110).overflow_y_scroll().items_start().gap(10).px(14).py(6).border_b(1).border_color(HEAD_LINE).child(div().flex_none().text_color(DIM).child(`${letters(cell.c)}${cell.r}`)).child(v_flex().flex_1().min_w(0).child(div().whitespace_normal().child(cell.t || " ")).when(cell.f && cell.f !== cell.t, (e2) => e2.child(div().whitespace_normal().text_color(DIM).child(cell.f)))))).child(div().flex_1().min_h(0).relative().child(div().id("sheet-x").size_full().overflow_x_scrollbar().child(v_flex().relative().min_w(left.at(-1)).h_full().on_mouse_down("left", (e) => {
    sheet.x = e.local_position.x / (Number(settings()?.zoom) || 1);
  }).when(sheet.grid, (e) => e.children(sheet.widths.flatMap((w, c) => w ? [div().absolute().top(letterRow).bottom(0).left(left[c + 1] - 1).w(1).bg(GRID)] : []))).child(div().relative().h(letterRow).flex_none().child(head(0, NUMBERS, letterRow, "")).children(sheet.widths.flatMap((w, c) => w ? [head(left[c], wide(c), letterRow, letters(c))] : []))).children(sheet.rows.slice(0, frozen).map((row) => drawRow(row).id(`frozen-${row.r}`).on_click((_e, cx) => pick(row, cx)))).child(div().flex_1().min_h(0).child(v_virtual_list("sheet-rows", rows.length, rows.map((r) => r.px), (i) => String(rows[i].r), (range) => rows.slice(range.start, range.end).map(drawRow)).size_full().track_scroll(scroll).on_item_click((key, cx) => pick(rows.find((r) => String(r.r) === key), cx)))))).child(Scrollbar.vertical("sheet-rows").viewport_from_layout().absolute().inset_0())).when(sheet.cut, (e) => e.child(div().flex_none().px(14).py(4).text_size(12).text_color(DIM).child(`The first ${sheet.rows.length} rows of ${sheet.total}`))).child(h_flex().id("sheet-names").flex_none().h(32).px(10).gap(2).overflow_x_scroll().bg(HEAD).border_t(1).border_color(HEAD_LINE).children(sheet.names.map((name, i) => h_flex().id(`sheet-${i}`).flex_none().h_full().px(12).items_center().text_size(12).cursor_pointer().when(i === sheet.at, (e) => e.bg(PAGE).text_color(GREEN).font_semibold().border_b(2).border_color(GREEN)).when(i !== sheet.at, (e) => e.text_color(HEAD_INK).hover((s) => s.text_color(INK))).on_click((_e, cx) => go(i, cx)).child(name))));
}

// src/main.js
var nameOf = (root) => root.split("/").pop();
var READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
var countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
var wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}
var rowHeight = (size) => Math.ceil(size * 1.8);
var charWidth = (size) => size * 0.64;
var untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd(s.length - 1 - (s.length - 1) % 4 + 4));
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) {
      old = +match[1];
      next = +match[2];
      return { kind: "@", text: line };
    }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") {
      old++;
      return { kind, number: next++, text: untab(line.slice(1)) || " " };
    }
    return { kind: "", text: line };
  });
}
function changeMarks(rows) {
  const marks = [], last = {}, near = rows.length / 400;
  rows.forEach(({ kind }, i) => {
    if (kind !== "+" && kind !== "-") return;
    if (last[kind] && i - last[kind].end <= near) last[kind].end = i + 1;
    else marks.push(last[kind] = { kind, at: i, end: i + 1 });
  });
  return marks;
}
var ADD = "#2ea043";
var DEL = "#f85149";
var RULER = 12;
var MARK = 3;
var ABOVE = 8;
var SLASH = new Set("js jsx mjs cjs ts tsx mts cts go rs java kt swift c h cc cpp hpp cs php dart proto json jsonc css scss less".split(" "));
var HASH = new Set("py rb sh bash zsh fish yaml yml toml conf tf".split(" "));
var KEYWORDS = new Set("abstract and as async await break case catch class const continue def default defer del do elif else enum except export extends extern final finally fn for from func function go if impl implements import in instanceof interface is lambda let loop match mod mut namespace new not or override package pass private protected pub public raise readonly return select static struct super switch then throw trait try type typeof unsafe use var void where while with yield".split(" "));
var CONSTANTS = new Set("true false null undefined nil None True False NaN self this".split(" "));
var WORDS = String.raw`("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\`(?:\\.|[^\`\\])*\`)|(\b\d[\w.]*)|([A-Za-z_$][\w$]*)`;
var SLASH_TOKEN = new RegExp(String.raw`(\/\/.*|\/\*.*?(?:\*\/|$)|^\s*\*(?:[\s/].*)?$)|` + WORDS, "g");
var HASH_TOKEN = new RegExp(String.raw`((?<![^\s])#.*)|` + WORDS, "g");
function tokens(text, path) {
  const ext = path.split(".").pop().toLowerCase();
  const pattern = SLASH.has(ext) ? SLASH_TOKEN : HASH.has(ext) ? HASH_TOKEN : null;
  if (!pattern) return [[text, null]];
  const out = [];
  const push = (part, color) => {
    if (!part) return;
    if (out.length && out.at(-1)[1] === color) out.at(-1)[0] += part;
    else out.push([part, color]);
  };
  let end = 0;
  for (const m of text.matchAll(pattern)) {
    const [word, comment, string, number, name] = m, after = text.slice(m.index + word.length);
    push(text.slice(end, m.index), null);
    push(word, comment ? "muted" : string ? /^\s*:/.test(after) ? "ansi4" : "ansi2" : number ? "ansi3" : KEYWORDS.has(name) ? "ansi5" : CONSTANTS.has(name) ? "ansi6" : after.startsWith("(") ? "ansi4" : /^[A-Z]/.test(name) ? "ansi3" : null);
    end = m.index + word.length;
  }
  push(text.slice(end), null);
  return out;
}
async function changed(root, on, { status, error }) {
  if (error) throw error;
  if (status.code !== 0) throw new Error(status.stderr);
  const git = (args) => exec3("git", [...READ, ...args], { cwd: root, on });
  const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1e3);
  const tracked = shown.some((entry) => !entry.startsWith("??"));
  const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
  const stats = {};
  const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
  for (const result of results) {
    if (result.code !== 0) throw new Error(result.stderr);
    for (const entry of result.stdout.split("\0")) {
      const [a, d, ...parts] = entry.split("	");
      if (!parts.length) continue;
      const path = parts.join("	"), old = stats[path] ?? { add: 0, del: 0 };
      stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
    }
  }
  const files = shown.map((entry) => {
    const xy = entry.slice(0, 2), path = entry.slice(3), fresh2 = xy === "??";
    const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
    const s = conflict ? "U" : xy.includes("D") ? "D" : fresh2 || xy.includes("A") ? "A" : "M";
    return { id: `${root}/${path}`, root, hasHead, path, status: s, fresh: fresh2, ...stats[path] ?? { add: 0, del: 0 } };
  });
  const fresh = files.filter((f) => f.fresh && !f.path.endsWith("/"));
  if (fresh.length) {
    const r = await exec3("sh", ["-c", `find "$@" -type f -size -2048 -exec grep -cI '' /dev/null {} +`, "sh", ...fresh.map((f) => `./${f.path}`)], { cwd: root, on }).catch(() => null);
    const counts = new Map((r?.stdout ?? "").split("\n").map((line) => [line.slice(0, line.lastIndexOf(":")), Number(line.slice(line.lastIndexOf(":") + 1))]));
    for (const f of fresh) f.add = counts.get(`./${f.path}`) ?? 0;
  }
  return { files, limited: entries.length > 1e3 };
}
var MOST = 2e4;
var WHOLE = "--unified=1000000";
async function diffOf({ root, path, hasHead, status, fresh, binary }, on, against = hasHead ? ["HEAD"] : []) {
  let lines;
  if (fresh || !hasHead && status === "A") {
    const text = await readTextFile2(`${root}/${path}`, { on }).catch(() => null);
    if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
    else if (text.includes("\0")) lines = ["Binary file · no text diff"];
    else lines = [`@@ -0,0 +1,${countLines(text)} @@`, ...text.slice(0, 4e5).replace(/\n$/, "").split("\n").map((l) => `+${l}`)];
  } else {
    const read = async (...options) => {
      const r = await exec3("git", [...READ, "diff", ...options, ...against, "--no-ext-diff", "--no-textconv", "--no-color", "--", `:(literal)${path}`], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      return first < 0 ? [binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    };
    lines = await read(WHOLE).catch(() => null);
    if (!lines || lines.length > MOST) lines = ["This file is too long to show whole: only its changed parts are here", ...await read()];
  }
  if (lines.length > MOST) lines = [...lines.slice(0, MOST), "… (cut here: too long)"];
  return lines.map((line) => line.length > 4e3 ? line.slice(0, 4e3) + "… (line truncated)" : line);
}
async function between({ root, path, on, range: { from, to } }) {
  const git = (args) => exec3("git", [...READ, ...args], { cwd: root, on });
  const against = [from ?? (await git(["hash-object", "-t", "tree", "/dev/null"])).stdout.trim(), to];
  const [add, del] = (await git(["diff", "--numstat", "--no-renames", ...against, "--", `:(literal)${path}`])).stdout.split("	");
  return { found: { add: Number(add) || 0, del: Number(del) || 0 }, lines: await diffOf({ root, path, binary: add === "-" }, on, against) };
}
var LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
var PICTURES = "markdown-pictures";
async function linkPictures(list, dir) {
  const pictures = list.filter((p) => p.picture);
  if (!pictures.length) return;
  for (const p of pictures) {
    const path = p.picture.startsWith("/") ? p.picture : `${dir}/${p.picture}`;
    let hash = 0;
    for (const c of path) hash = (hash * 31 + c.codePointAt(0)) % 9007199254740881;
    p.src = `${PICTURES}/${hash}${/\.\w+$/.exec(path)?.[0] ?? ""}`;
    p.path = path;
  }
  await exec3("sh", [
    "-c",
    `mkdir -p "$1" && find -L "$1" -type l -delete; cd "$1" && shift
    while [ $# -gt 1 ]; do [ -f "$2" ] && ln -sfn "$2" "$1"; shift 2; done; true`,
    "sh",
    `${appHome2()}/${PICTURES}`,
    ...pictures.flatMap((p) => [p.src.slice(PICTURES.length + 1), p.path])
  ]);
}
var FileTab = class extends View {
  init(_props, cx) {
    this.file = props()?.diff;
    this.rows = [];
    this.marks = [];
    this.longest = 0;
    this.gutterChars = 4;
    this.scroll = VirtualListScrollHandle.new();
    this.page = ScrollHandle.new();
    this.at = 0;
    if (!this.file) return;
    this.markdown = isMarkdown(this.file.path);
    this.rendered = !this.file.changes && !this.file.range;
    this.refresh(cx);
    if (!checking()) cx.spawn(async (cx2) => {
      for (; ; ) {
        const command = await nextCommand();
        if (command === "next-change") this.step(1);
        if (command === "previous-change") this.step(-1);
        cx2.notify();
      }
    });
    if (this.file.range) return;
    cx.timer.every(3e3, (cx2) => {
      if (window()?.active !== false && this.shown()) this.refresh(cx2);
    });
  }
  // Git is only asked while a file's tab is in front (a tab isn't told which one it is).
  shown() {
    const tab = spaces2().find((s) => s.active)?.tabs.find((tab2) => tab2.active)?.id;
    return panes().some((p) => p.mod === "repo-changes" && p.tab === tab);
  }
  // The sheet in front, again if another was asked for meanwhile.
  refreshSheet(cx) {
    cx.spawn(async (cx2) => {
      let at, next = null, error = null;
      do {
        at = this.at;
        try {
          next = await readSheet(this.file, at, this.sheet?.at === at ? this.sheet.stamp : "");
          error = null;
        } catch (e) {
          error = String(e?.message ?? e);
        }
      } while (at !== this.at);
      this.loading = false;
      if (!next && error === this.error) return;
      if (next && next.at !== this.sheet?.at) {
        this.cell = null;
        this.scroll.scroll_to_item(0);
      }
      this.error = error;
      this.sheet = error ? null : next ?? this.sheet;
      this.at = this.sheet?.at ?? at;
      this.setLines(error ? [`Cannot show this spreadsheet: ${error}`] : []);
      cx2.notify();
    });
  }
  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    if (isSheet(this.file.path)) return this.refreshSheet(cx);
    cx.spawn(async (cx2) => {
      const { root, path, on, range } = this.file;
      let lines = [], code = null, found = null, doc = null;
      try {
        if (range) ({ found, lines } = await between(this.file));
        else {
          const status = await exec3("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", `:(literal)${path}`], { cwd: root, on });
          if (status.code === 0) found = (await changed(root, on, { status })).files.find((f) => f.path === path) ?? null;
          if (found) lines = await diffOf(found, on);
        }
        if (this.text === void 0 && lines[0]?.startsWith("@@ -0,0 ")) this.rendered = true;
        let text2 = null;
        if (range) {
          const r = this.markdown ? await exec3("git", [...READ, "show", `${range.to}:${path}`], { cwd: root, on }).catch(() => null) : null;
          if (r?.code === 0) text2 = r.stdout;
        } else if (!found || this.markdown) text2 = await readTextFile2(`${root}/${path}`, { on }).catch(() => null);
        if (this.markdown && text2 !== null && !text2.includes("\0")) doc = text2.length > 4e5 ? text2.slice(0, 4e5) + "\n\n… (file truncated)" : text2;
        if (!found) {
          code = text2;
          if (code === null || code.includes("\0")) {
            code = null;
            lines = ["Cannot preview this file (binary, too large, or unreadable)"];
          } else if (code.length > 4e5) code = code.slice(0, 4e5) + "\n… (file truncated)";
        }
      } catch (e) {
        lines = [`Cannot read this file: ${e}`];
      }
      this.loading = false;
      const text = JSON.stringify([code, lines, doc]);
      if (text === this.text) return;
      this.text = text;
      this.found = found;
      this.setLines(lines);
      const parts = doc === null ? null : pieces(doc);
      if (parts && !on) await linkPictures(parts, this.dir()).catch(() => {
      });
      this.pieces = parts;
      const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
      this.code?.release();
      this.code = code === null ? null : EditorState.new({
        language: LANG[ext] ?? ext,
        readonly: true,
        value: code,
        syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 }
      });
      cx2.notify();
    });
  }
  setLines(lines) {
    this.rows = diffRows(lines);
    if (this.rows[0]?.kind === "@") this.rows.shift();
    this.marks = changeMarks(this.rows);
    if (!this.placed) this.place();
    this.longest = Math.max(0, ...this.rows.map((row) => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map((row) => row.number ?? 0))).length);
  }
  place() {
    const first = this.rows.findIndex(({ kind }) => kind === "+" || kind === "-");
    if (first >= 0) {
      this.placed = true;
      this.goTo(first);
    }
  }
  goTo(row) {
    this.change = row;
    this.scroll.scroll_to_item(Math.max(0, row - ABOVE));
  }
  // To the next (1) or previous (-1) change, from the last one gone to, or once scrolled away, from what is at the top. Removed and added rows that touch are one.
  step(by) {
    if (this.sheet || this.pieces && this.rendered) return;
    let last = -1;
    const starts = this.marks.filter((m) => {
      const apart = m.at > last;
      last = Math.max(last, m.end);
      return apart;
    }).map((m) => m.at);
    const top = this.scroll.offset().y, height = rowHeight(settings2().font_size), end = this.scroll.content_size().height - this.scroll.viewport_size().height;
    const there = Math.max(0, Math.min((this.change - ABOVE) * height, end));
    const here = Math.abs(top - there) < 2 ? this.change : top > 0 ? top / height + ABOVE : -1;
    const to = by > 0 ? starts.find((at) => at > here) : starts.findLast((at) => at < here);
    if (to !== void 0) this.goTo(to);
  }
  dir() {
    return `${this.file.root}/${this.file.path}`.replace(/\/[^/]*$/, "");
  }
  // A link in the page: a heading here, another Markdown file in its tab, the rest as the system does.
  follow(url, cx) {
    if (url.startsWith("#")) {
      const at = this.pieces.findIndex((p) => p.anchor === decode(url.slice(1)).toLowerCase());
      if (at >= 0) this.page.scroll_to_item(at);
      return;
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(url) && !url.startsWith("file:")) return cx.open_url(url);
    const { root, on } = this.file;
    const parts = [];
    const to = decode(url.replace(/^file:\/\//, "").split(/[?#]/, 1)[0]);
    for (const part of (to.startsWith("/") ? to : `${this.dir()}/${to}`).split("/")) part === ".." ? parts.pop() : part && part !== "." && parts.push(part);
    const file = `/${parts.join("/")}`, inside = file.startsWith(`${root}/`), cut = file.lastIndexOf("/");
    if (isMarkdown(file)) cx.spawn(() => openFile({ file, on, root: inside ? root : file.slice(0, cut), path: file.slice(inside ? root.length + 1 : cut + 1) }));
    else if (!on) cx.open_url(`file://${file.split("/").map(encodeURIComponent).join("/")}`);
  }
  // The page, a column in the middle.
  renderPage(t, size) {
    return div2().flex_1().min_h(0).relative().child(v_flex2().id("markdown-page").size_full().overflow_y_scroll().track_scroll(this.page).py(24).text_size(size).children(this.pieces.map((p, i) => h_flex2().w_full().flex_none().justify_center().px(32).child(div2().w_full().max_w(820).min_w(0).when(p.anchor && i > 0, (e) => e.pt(20)).child(p.picture ? image(p.src ?? "").max_w_full().my(8) : TextView.markdown(`markdown-${i}`, p.text).selectable(true).on_link_click((url, cx) => this.follow(url, cx))))))).child(Scrollbar2.vertical("markdown-page").viewport_from_layout().absolute().inset_0());
  }
  switcher(t) {
    const tab = (label, rendered) => h_flex2().id(`file-${label}`).h(22).px(9).items_center().rounded(5).text_size(12).cursor_pointer().when(this.rendered === rendered, (e) => e.bg(t.selected).text_color(t.foreground)).when(this.rendered !== rendered, (e) => e.text_color(t.dim).hover((s) => s.text_color(t.foreground))).on_click((_e, cx) => {
      this.rendered = rendered;
      if (!rendered) this.place();
      cx.notify();
    }).child(label);
    return h_flex2().flex_none().gap(2).child(tab("Preview", true)).child(tab(this.found ? "Changes" : "Source", false));
  }
  // As in VS Code: removed on the left half, added on the right. A file shorter than the pane marks its own rows.
  ruler(size) {
    const part = (rows) => `${rows / this.rows.length * 100}%`;
    return div2().absolute().top(0).right(0).bottom(MARK).w(RULER).max_h(this.rows.length * rowHeight(size)).children(this.marks.map(({ kind, at, end }) => div2().absolute().top(part(at)).h(part(end - at)).min_h(MARK).w(RULER / 2).left(kind === "-" ? 0 : RULER / 2).bg(kind === "-" ? DEL : ADD).child(div2().id(`mark-${kind}${at}`).absolute().top(-MARK).bottom(-MARK).left(kind === "-" ? 0 : -RULER / 2).w(RULER).cursor_pointer().on_click((_e, cx) => {
      this.goTo(at);
      cx.notify();
    }))));
  }
  gutter(size) {
    return Math.ceil(this.gutterChars * charWidth(size)) + 2;
  }
  diffRow(row, t, size) {
    const { kind, number, text } = row, height = rowHeight(size);
    if (kind === "@") {
      const [, range, scope] = /^(@@.*?@@) ?(.*)$/.exec(text) ?? [null, text, ""];
      return h_flex2().w_full().px(12).h(height).flex_none().items_center().gap(10).overflow_hidden().whitespace_nowrap().text_size(size - 2).bg(t.ansi4 + "14").child(div2().flex_none().text_color(t.ansi4).child(range)).child(div2().flex_none().text_color(t.muted).child(scope));
    }
    const tint = kind === "+" ? ADD : kind === "-" ? DEL : null, sign = kind === "+" ? t.ansi2 : kind === "-" ? t.ansi1 : t.dim;
    row.tokens ??= tokens(text, this.file.path);
    return h_flex2().w_full().h(height).flex_none().items_center().when(tint, (e) => e.bg(tint + "22")).child(h_flex2().h_full().flex_none().items_center().pr(8).gap(8).text_color(sign).when(tint, (e) => e.bg(tint + "2b")).child(div2().w(this.gutter(size)).text_right().child(number === void 0 ? "" : String(number))).child(div2().w(charWidth(size)).child(kind === "+" ? "+" : kind === "-" ? "−" : ""))).child(h_flex2().flex_1().min_w(0).pl(8).overflow_hidden().whitespace_nowrap().children(row.tokens.map(([part, color]) => div2().flex_none().when(color, (e) => e.text_color(t[color])).child(part))));
  }
  render() {
    if (!this.file) return div2();
    const t = theme(), size = settings2().font_size, { root, path, range } = this.file, f = this.found;
    return v_flex2().id("diff").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13).child(h_flex2().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border).text_size(12.5).child(div2().flex_none().text_color(t.dim).child(range ? `${nameOf(root)} @ ${range.title}` : nameOf(root))).child(div2().flex_1().min_w(0).truncate().child(path)).when(f?.add > 0, (e) => e.child(div2().text_color(t.ansi2).child(`+${f.add}`))).when(f?.del > 0, (e) => e.child(div2().text_color(t.ansi1).child(`−${f.del}`))).when(this.pieces, (e) => e.child(this.switcher(t)))).child(this.sheet ? drawSheet(this.sheet, size, this.scroll, this.cell, (cell, cx) => {
      this.cell = cell;
      cx.notify();
    }, (at, cx) => {
      this.at = at;
      this.refresh(cx);
    }) : this.pieces && this.rendered ? this.renderPage(t, size) : this.code ? Editor.new(this.code).font_family(settings2().font_family).text_size(size).flex_1().min_h(0) : div2().flex_1().min_h(0).relative().font_family(settings2().font_family ?? "JetBrains Mono").text_size(size).when(this.marks.length > 0, (e) => e.pr(RULER)).child(div2().id("changes-diff-x").size_full().overflow_x_scrollbar().child(div2().w_full().min_w(Math.max(300, (this.longest + 1) * charWidth(size) + this.gutter(size) + 44)).h_full().child(v_virtual_list2(
      "changes-diff",
      this.rows.length,
      rowHeight(size),
      (i) => String(i),
      (range2) => this.rows.slice(range2.start, range2.end).map((row) => this.diffRow(row, t, size))
    ).size_full().track_scroll(this.scroll)))).child(Scrollbar2.vertical("changes-diff").viewport_from_layout().absolute().inset_0()).when(this.marks.length > 0, (e) => e.child(this.ruler(size))));
  }
};
export {
  FileTab as default,
  tokens
};
