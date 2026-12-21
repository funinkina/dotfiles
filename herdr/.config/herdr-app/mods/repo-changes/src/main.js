// A file in a tab of its own: all of it, with its changes marked when it has any, or Markdown
// rendered, or a spreadsheet as a grid. `file-explorer`, `git-panel` and link.js open them
// (open.js), with props { diff: { root, path, on, range?, changes? } }.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Scrollbar, ScrollHandle, TextView, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { spaces, panes, appHome, exec, readTextFile, theme, settings, window, props, checking, nextCommand } from "herdr";
import { openFile } from "../open.js";
import { decode, isMarkdown, pieces } from "./markdown.js";
import { drawSheet, isSheet, readSheet } from "./sheet.js";

const nameOf = (root) => root.split("/").pop();

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// The diff was laid out for 11px text: 20px rows, 7px characters.
const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

// Where the changes are, for the strip by the scroll bar: runs of removed or added rows as { kind, at, end }.
// Ones closer than a 400th of the file are one mark, so a file full of changes stays cheap to draw.
function changeMarks(rows) {
  const marks = [], last = {}, near = rows.length / 400;
  rows.forEach(({ kind }, i) => {
    if (kind !== "+" && kind !== "-") return;
    if (last[kind] && i - last[kind].end <= near) last[kind].end = i + 1;
    else marks.push(last[kind] = { kind, at: i, end: i + 1 });
  });
  return marks;
}

// Plain green and red: a theme's own (often yellowish) turn muddy as a tint.
const ADD = "#2ea043", DEL = "#f85149";
const RULER = 12, MARK = 3; // the strip's width, and a mark's least height
const ABOVE = 8; // rows kept in view above a change that is gone to
const SLASH = new Set("js jsx mjs cjs ts tsx mts cts go rs java kt swift c h cc cpp hpp cs php dart proto json jsonc css scss less".split(" "));
const HASH = new Set("py rb sh bash zsh fish yaml yml toml conf tf".split(" "));
const KEYWORDS = new Set("abstract and as async await break case catch class const continue def default defer del do elif else enum except export extends extern final finally fn for from func function go if impl implements import in instanceof interface is lambda let loop match mod mut namespace new not or override package pass private protected pub public raise readonly return select static struct super switch then throw trait try type typeof unsafe use var void where while with yield".split(" "));
const CONSTANTS = new Set("true false null undefined nil None True False NaN self this".split(" "));
const WORDS = String.raw`("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\`(?:\\.|[^\`\\])*\`)|(\b\d[\w.]*)|([A-Za-z_$][\w$]*)`;
const SLASH_TOKEN = new RegExp(String.raw`(\/\/.*|\/\*.*?(?:\*\/|$)|^\s*\*(?:[\s/].*)?$)|` + WORDS, "g");
const HASH_TOKEN = new RegExp(String.raw`((?<![^\s])#.*)|` + WORDS, "g");

// Splits a line of code into [text, theme color name or null].
// shortcut: one line at a time, so a multi-line string's inside is colored as code; parse whole files if that grates.
export function tokens(text, path) {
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
    push(word, comment ? "muted" : string ? (/^\s*:/.test(after) ? "ansi4" : "ansi2") : number ? "ansi3"
      : KEYWORDS.has(name) ? "ansi5" : CONSTANTS.has(name) ? "ansi6" : after.startsWith("(") ? "ansi4" : /^[A-Z]/.test(name) ? "ansi3" : null);
    end = m.index + word.length;
  }
  push(text.slice(end), null);
  return out;
}

// What changed in a repo, from its git status.
async function changed(root, on, { status, error }) {
  if (error) throw error;
  if (status.code !== 0) throw new Error(status.stderr);
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
  const tracked = shown.some(entry => !entry.startsWith("??"));
  const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
  const stats = {};
  const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
  for (const result of results) {
    if (result.code !== 0) throw new Error(result.stderr);
    for (const entry of result.stdout.split("\0")) {
      const [a, d, ...parts] = entry.split("\t");
      if (!parts.length) continue;
      const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
      stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
    }
  }
  const files = shown.map((entry) => {
    const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
    const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
    const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
    return { id: `${root}/${path}`, root, hasHead, path, status: s, fresh, ...(stats[path] ?? { add: 0, del: 0 }) };
  });
  // git counts no lines in untracked files.
  // shortcut: one over 1 MB shows no count, so a big log isn't read on every refresh.
  const fresh = files.filter(f => f.fresh && !f.path.endsWith("/"));
  if (fresh.length) {
    const r = await exec("sh", ["-c", `find "$@" -type f -size -2048 -exec grep -cI '' /dev/null {} +`, "sh", ...fresh.map(f => `./${f.path}`)], { cwd: root, on }).catch(() => null);
    const counts = new Map((r?.stdout ?? "").split("\n").map(line => [line.slice(0, line.lastIndexOf(":")), Number(line.slice(line.lastIndexOf(":") + 1))]));
    for (const f of fresh) f.add = counts.get(`./${f.path}`) ?? 0;
  }
  return { files, limited: entries.length > 1000 };
}

const MOST = 20000; // lines
const WHOLE = "--unified=1000000";

// One file's diff against the last commit, as lines from the first hunk on: one hunk with the whole
// file, or, for a file over MOST lines, a note and then git's usual hunks.
async function diffOf({ root, path, hasHead, status, fresh, binary }, on, against = hasHead ? ["HEAD"] : []) {
  let lines;
  if (fresh || (!hasHead && status === "A")) {
    const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
    if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
    else if (text.includes("\0")) lines = ["Binary file · no text diff"];
    else lines = [`@@ -0,0 +1,${countLines(text)} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").map(l => `+${l}`)];
  } else {
    const read = async (...options) => {
      const r = await exec("git", [...READ, "diff", ...options, ...against, "--no-ext-diff", "--no-textconv", "--no-color", "--", `:(literal)${path}`], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      return first < 0 ? [binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    };
    lines = await read(WHOLE).catch(() => null); // more than exec can return
    if (!lines || lines.length > MOST) lines = ["This file is too long to show whole: only its changed parts are here", ...await read()];
  }
  if (lines.length > MOST) lines = [...lines.slice(0, MOST), "… (cut here: too long)"];
  return lines.map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line);
}

// How a file changed between two commits: its counts, and its diff. `from` null: from git's empty tree.
async function between({ root, path, on, range: { from, to } }) {
  const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
  const against = [from ?? (await git(["hash-object", "-t", "tree", "/dev/null"])).stdout.trim(), to];
  const [add, del] = (await git(["diff", "--numstat", "--no-renames", ...against, "--", `:(literal)${path}`])).stdout.split("\t");
  return { found: { add: Number(add) || 0, del: Number(del) || 0 }, lines: await diffOf({ root, path, binary: add === "-" }, on, against) };
}

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };

// Pictures load only from Herdr's folder, so each gets a link there. Links to files that are gone go.
const PICTURES = "markdown-pictures";
async function linkPictures(list, dir) {
  const pictures = list.filter((p) => p.picture);
  if (!pictures.length) return;
  for (const p of pictures) {
    const path = p.picture.startsWith("/") ? p.picture : `${dir}/${p.picture}`;
    let hash = 0;
    for (const c of path) hash = (hash * 31 + c.codePointAt(0)) % 9007199254740881;
    p.src = `${PICTURES}/${hash}${/\.\w+$/.exec(path)?.[0] ?? ""}`; p.path = path;
  }
  await exec("sh", ["-c", `mkdir -p "$1" && find -L "$1" -type l -delete; cd "$1" && shift
    while [ $# -gt 1 ]; do [ -f "$2" ] && ln -sfn "$2" "$1"; shift 2; done; true`, "sh", `${appHome()}/${PICTURES}`,
    ...pictures.flatMap((p) => [p.src.slice(PICTURES.length + 1), p.path])]);
}

export default class FileTab extends View {
  init(_props, cx) {
    this.file = props()?.diff; this.rows = []; this.marks = []; this.longest = 0; this.gutterChars = 4;
    this.scroll = VirtualListScrollHandle.new(); this.page = ScrollHandle.new(); this.at = 0;
    if (!this.file) return;
    this.markdown = isMarkdown(this.file.path);
    this.rendered = !this.file.changes && !this.file.range;
    this.refresh(cx);
    if (!checking()) cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "next-change") this.step(1);
        if (command === "previous-change") this.step(-1);
        cx.notify();
      }
    });
    if (this.file.range) return; // commits don't change
    cx.timer.every(3000, cx => { if (window()?.active !== false && this.shown()) this.refresh(cx); });
  }

  // Git is only asked while a file's tab is in front (a tab isn't told which one it is).
  shown() {
    const tab = spaces().find(s => s.active)?.tabs.find(tab => tab.active)?.id;
    return panes().some(p => p.mod === "repo-changes" && p.tab === tab);
  }

  // The sheet in front, again if another was asked for meanwhile.
  refreshSheet(cx) {
    cx.spawn(async cx => {
      let at, next = null, error = null;
      do {
        at = this.at;
        try { next = await readSheet(this.file, at, this.sheet?.at === at ? this.sheet.stamp : ""); error = null; }
        catch (e) { error = String(e?.message ?? e); }
      } while (at !== this.at);
      this.loading = false;
      if (!next && error === this.error) return;
      if (next && next.at !== this.sheet?.at) { this.cell = null; this.scroll.scroll_to_item(0); }
      this.error = error; this.sheet = error ? null : next ?? this.sheet; this.at = this.sheet?.at ?? at;
      this.setLines(error ? [`Cannot show this spreadsheet: ${error}`] : []);
      cx.notify();
    });
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    if (isSheet(this.file.path)) return this.refreshSheet(cx);
    cx.spawn(async cx => {
      const { root, path, on, range } = this.file;
      let lines = [], code = null, found = null, doc = null;
      try {
        if (range) ({ found, lines } = await between(this.file));
        else {
          const status = await exec("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", `:(literal)${path}`], { cwd: root, on });
          if (status.code === 0) found = (await changed(root, on, { status })).files.find(f => f.path === path) ?? null;
          if (found) lines = await diffOf(found, on);
        }
        // A new file has nothing to compare: rendered first.
        if (this.text === undefined && lines[0]?.startsWith("@@ -0,0 ")) this.rendered = true;
        let text = null;
        if (range) {
          const r = this.markdown ? await exec("git", [...READ, "show", `${range.to}:${path}`], { cwd: root, on }).catch(() => null) : null;
          if (r?.code === 0) text = r.stdout;
        } else if (!found || this.markdown) text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
        if (this.markdown && text !== null && !text.includes("\0")) doc = text.length > 400000 ? text.slice(0, 400000) + "\n\n… (file truncated)" : text;
        if (!found) {
          code = text;
          if (code === null || code.includes("\0")) { code = null; lines = ["Cannot preview this file (binary, too large, or unreadable)"]; }
          else if (code.length > 400000) code = code.slice(0, 400000) + "\n… (file truncated)";
        }
      } catch (e) { lines = [`Cannot read this file: ${e}`]; }
      this.loading = false;
      const text = JSON.stringify([code, lines, doc]);
      if (text === this.text) return;
      this.text = text; this.found = found; this.setLines(lines);
      const parts = doc === null ? null : pieces(doc);
      if (parts && !on) await linkPictures(parts, this.dir()).catch(() => {});
      this.pieces = parts;
      const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
      this.code?.release();
      this.code = code === null ? null : EditorState.new({ language: LANG[ext] ?? ext, readonly: true, value: code,
        syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      cx.notify();
    });
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    if (this.rows[0]?.kind === "@") this.rows.shift(); // the whole file's one hunk
    this.marks = changeMarks(this.rows);
    // Open at the first change, a few lines above it. A later refresh leaves the place alone.
    if (!this.placed) this.place();
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  place() {
    const first = this.rows.findIndex(({ kind }) => kind === "+" || kind === "-");
    if (first >= 0) { this.placed = true; this.goTo(first); }
  }

  goTo(row) { this.change = row; this.scroll.scroll_to_item(Math.max(0, row - ABOVE)); }

  // To the next (1) or previous (-1) change, from the last one gone to, or once scrolled away, from what is at the top. Removed and added rows that touch are one.
  step(by) {
    if (this.sheet || (this.pieces && this.rendered)) return;
    let last = -1;
    const starts = this.marks.filter((m) => { const apart = m.at > last; last = Math.max(last, m.end); return apart; }).map((m) => m.at);
    const top = this.scroll.offset().y, height = rowHeight(settings().font_size), end = this.scroll.content_size().height - this.scroll.viewport_size().height;
    const there = Math.max(0, Math.min((this.change - ABOVE) * height, end));
    const here = Math.abs(top - there) < 2 ? this.change : top > 0 ? top / height + ABOVE : -1;
    const to = by > 0 ? starts.find((at) => at > here) : starts.findLast((at) => at < here);
    if (to !== undefined) this.goTo(to);
  }

  dir() { return `${this.file.root}/${this.file.path}`.replace(/\/[^/]*$/, ""); }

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
    return div().flex_1().min_h(0).relative()
      .child(v_flex().id("markdown-page").size_full().overflow_y_scroll().track_scroll(this.page).py(24).text_size(size)
        .children(this.pieces.map((p, i) => h_flex().w_full().flex_none().justify_center().px(32).child(div().w_full().max_w(820).min_w(0)
          .when(p.anchor && i > 0, (e) => e.pt(20))
          .child(p.picture ? image(p.src ?? "").max_w_full().my(8)
            : TextView.markdown(`markdown-${i}`, p.text).selectable(true).on_link_click((url, cx) => this.follow(url, cx)))))))
      .child(Scrollbar.vertical("markdown-page").viewport_from_layout().absolute().inset_0());
  }

  switcher(t) {
    const tab = (label, rendered) => h_flex().id(`file-${label}`).h(22).px(9).items_center().rounded(5).text_size(12).cursor_pointer()
      .when(this.rendered === rendered, (e) => e.bg(t.selected).text_color(t.foreground))
      .when(this.rendered !== rendered, (e) => e.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => { this.rendered = rendered; if (!rendered) this.place(); cx.notify(); }).child(label);
    return h_flex().flex_none().gap(2).child(tab("Preview", true)).child(tab(this.found ? "Changes" : "Source", false));
  }

  // As in VS Code: removed on the left half, added on the right. A file shorter than the pane marks its own rows.
  ruler(size) {
    const part = (rows) => `${rows / this.rows.length * 100}%`;
    return div().absolute().top(0).right(0).bottom(MARK).w(RULER).max_h(this.rows.length * rowHeight(size))
      .children(this.marks.map(({ kind, at, end }) => div().absolute().top(part(at)).h(part(end - at)).min_h(MARK).w(RULER / 2)
        .left(kind === "-" ? 0 : RULER / 2).bg(kind === "-" ? DEL : ADD)
        // A thin mark is hard to hit: the area to click is the strip's width, and a little taller.
        .child(div().id(`mark-${kind}${at}`).absolute().top(-MARK).bottom(-MARK).left(kind === "-" ? 0 : -RULER / 2).w(RULER)
          .cursor_pointer().on_click((_e, cx) => { this.goTo(at); cx.notify(); }))));
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow(row, t, size) {
    const { kind, number, text } = row, height = rowHeight(size);
    if (kind === "@") {
      const [, range, scope] = /^(@@.*?@@) ?(.*)$/.exec(text) ?? [null, text, ""];
      return h_flex().w_full().px(12).h(height).flex_none().items_center().gap(10).overflow_hidden().whitespace_nowrap().text_size(size - 2).bg(t.ansi4 + "14")
        .child(div().flex_none().text_color(t.ansi4).child(range)).child(div().flex_none().text_color(t.muted).child(scope));
    }
    const tint = kind === "+" ? ADD : kind === "-" ? DEL : null, sign = kind === "+" ? t.ansi2 : kind === "-" ? t.ansi1 : t.dim;
    row.tokens ??= tokens(text, this.file.path);
    return h_flex().w_full().h(height).flex_none().items_center().when(tint, (e) => e.bg(tint + "22"))
      .child(h_flex().h_full().flex_none().items_center().pr(8).gap(8).text_color(sign).when(tint, (e) => e.bg(tint + "2b"))
        .child(div().w(this.gutter(size)).text_right().child(number === undefined ? "" : String(number)))
        .child(div().w(charWidth(size)).child(kind === "+" ? "+" : kind === "-" ? "−" : "")))
      .child(h_flex().flex_1().min_w(0).pl(8).overflow_hidden().whitespace_nowrap()
        .children(row.tokens.map(([part, color]) => div().flex_none().when(color, (e) => e.text_color(t[color])).child(part))));
  }

  render() {
    if (!this.file) return div();
    const t = theme(), size = settings().font_size, { root, path, range } = this.file, f = this.found;
    return v_flex().id("diff").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border).text_size(12.5)
        .child(div().flex_none().text_color(t.dim).child(range ? `${nameOf(root)} @ ${range.title}` : nameOf(root))).child(div().flex_1().min_w(0).truncate().child(path))
        .when(f?.add > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${f.add}`))).when(f?.del > 0, (e) => e.child(div().text_color(t.ansi1).child(`−${f.del}`)))
        .when(this.pieces, (e) => e.child(this.switcher(t))))
      .child(this.sheet ? drawSheet(this.sheet, size, this.scroll, this.cell, (cell, cx) => { this.cell = cell; cx.notify(); }, (at, cx) => { this.at = at; this.refresh(cx); })
        : this.pieces && this.rendered ? this.renderPage(t, size) : this.code ? Editor.new(this.code).font_family(settings().font_family).text_size(size).flex_1().min_h(0)
        : div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .when(this.marks.length > 0, (e) => e.pr(RULER))
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, (this.longest + 1) * charWidth(size) + this.gutter(size) + 44)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full().track_scroll(this.scroll))))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(this.marks.length > 0, (e) => e.child(this.ruler(size)))); // over the scroll bar, or it takes the clicks
  }
}
