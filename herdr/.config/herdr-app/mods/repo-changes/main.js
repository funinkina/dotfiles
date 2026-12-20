// A file in a tab of its own: all of it, with its changes marked when it has any. `file-explorer` and
// `git-panel` open them (open.js), with props { diff: { root, path, on, range? } }.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { spaces, panes, exec, readTextFile, theme, settings, window, props } from "herdr";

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

// Plain green and red: a theme's own (often yellowish) turn muddy as a tint.
const ADD = "#2ea043", DEL = "#f85149";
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

export default class FileTab extends View {
  init(_props, cx) {
    this.file = props()?.diff; this.rows = []; this.longest = 0; this.gutterChars = 4;
    this.scroll = VirtualListScrollHandle.new();
    if (!this.file) return;
    this.refresh(cx);
    if (this.file.range) return; // commits don't change
    cx.timer.every(3000, cx => { if (window()?.active !== false && this.shown()) this.refresh(cx); });
  }

  // Git is only asked while a file's tab is in front (a tab isn't told which one it is).
  shown() {
    const tab = spaces().find(s => s.active)?.tabs.find(tab => tab.active)?.id;
    return panes().some(p => p.mod === "repo-changes" && p.tab === tab);
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async cx => {
      const { root, path, on, range } = this.file;
      let lines = [], code = null, found = null;
      try {
        if (range) ({ found, lines } = await between(this.file));
        else {
          const status = await exec("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", `:(literal)${path}`], { cwd: root, on });
          if (status.code === 0) found = (await changed(root, on, { status })).files.find(f => f.path === path) ?? null;
          if (found) lines = await diffOf(found, on);
        }
        if (!found) {
          code = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
          if (code === null || code.includes("\0")) { code = null; lines = ["Cannot preview this file (binary, too large, or unreadable)"]; }
          else if (code.length > 400000) code = code.slice(0, 400000) + "\n… (file truncated)";
        }
      } catch (e) { lines = [`Cannot read this file: ${e}`]; }
      this.loading = false;
      const text = JSON.stringify([code, lines]);
      if (text === this.text) return;
      this.text = text; this.found = found; this.setLines(lines);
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
    // Open at the first change, a few lines above it. A later refresh leaves the place alone.
    const first = this.rows.findIndex(({ kind }) => kind === "+" || kind === "-");
    if (first >= 0 && !this.placed) { this.placed = true; this.scroll.scroll_to_item(Math.max(0, first - 8)); }
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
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
        .when(f?.add > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${f.add}`))).when(f?.del > 0, (e) => e.child(div().text_color(t.ansi1).child(`−${f.del}`))))
      .child(this.code ? Editor.new(this.code).font_family(settings().font_family).text_size(size).flex_1().min_h(0)
        : div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, (this.longest + 1) * charWidth(size) + this.gutter(size) + 44)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full().track_scroll(this.scroll))))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0()));
  }
}
