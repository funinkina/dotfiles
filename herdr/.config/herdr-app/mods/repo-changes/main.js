// src/main.js
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Scrollbar, ScrollHandle, TextView, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { spaces as spaces2, panes, appHome, exec as exec2, readTextFile, theme, settings, window, props } from "herdr";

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
var ADD = "#2ea043";
var DEL = "#f85149";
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
  const git = (args) => exec2("git", [...READ, ...args], { cwd: root, on });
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
    const r = await exec2("sh", ["-c", `find "$@" -type f -size -2048 -exec grep -cI '' /dev/null {} +`, "sh", ...fresh.map((f) => `./${f.path}`)], { cwd: root, on }).catch(() => null);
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
    const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
    if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
    else if (text.includes("\0")) lines = ["Binary file · no text diff"];
    else lines = [`@@ -0,0 +1,${countLines(text)} @@`, ...text.slice(0, 4e5).replace(/\n$/, "").split("\n").map((l) => `+${l}`)];
  } else {
    const read = async (...options) => {
      const r = await exec2("git", [...READ, "diff", ...options, ...against, "--no-ext-diff", "--no-textconv", "--no-color", "--", `:(literal)${path}`], { cwd: root, on });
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
  const git = (args) => exec2("git", [...READ, ...args], { cwd: root, on });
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
  await exec2("sh", [
    "-c",
    `mkdir -p "$1" && find -L "$1" -type l -delete; cd "$1" && shift
    while [ $# -gt 1 ]; do [ -f "$2" ] && ln -sfn "$2" "$1"; shift 2; done; true`,
    "sh",
    `${appHome()}/${PICTURES}`,
    ...pictures.flatMap((p) => [p.src.slice(PICTURES.length + 1), p.path])
  ]);
}
var FileTab = class extends View {
  init(_props, cx) {
    this.file = props()?.diff;
    this.rows = [];
    this.longest = 0;
    this.gutterChars = 4;
    this.scroll = VirtualListScrollHandle.new();
    this.page = ScrollHandle.new();
    if (!this.file) return;
    this.markdown = isMarkdown(this.file.path);
    this.rendered = !this.file.changes && !this.file.range;
    this.refresh(cx);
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
  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx2) => {
      const { root, path, on, range } = this.file;
      let lines = [], code = null, found = null, doc = null;
      try {
        if (range) ({ found, lines } = await between(this.file));
        else {
          const status = await exec2("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--", `:(literal)${path}`], { cwd: root, on });
          if (status.code === 0) found = (await changed(root, on, { status })).files.find((f) => f.path === path) ?? null;
          if (found) lines = await diffOf(found, on);
        }
        if (this.text === void 0 && lines[0]?.startsWith("@@ -0,0 ")) this.rendered = true;
        let text2 = null;
        if (range) {
          const r = this.markdown ? await exec2("git", [...READ, "show", `${range.to}:${path}`], { cwd: root, on }).catch(() => null) : null;
          if (r?.code === 0) text2 = r.stdout;
        } else if (!found || this.markdown) text2 = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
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
    if (!this.placed) this.place();
    this.longest = Math.max(0, ...this.rows.map((row) => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map((row) => row.number ?? 0))).length);
  }
  place() {
    const first = this.rows.findIndex(({ kind }) => kind === "+" || kind === "-");
    if (first >= 0) {
      this.placed = true;
      this.scroll.scroll_to_item(Math.max(0, first - 8));
    }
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
    return div().flex_1().min_h(0).relative().child(v_flex().id("markdown-page").size_full().overflow_y_scroll().track_scroll(this.page).py(24).text_size(size).children(this.pieces.map((p, i) => h_flex().w_full().flex_none().justify_center().px(32).child(div().w_full().max_w(820).min_w(0).when(p.anchor && i > 0, (e) => e.pt(20)).child(p.picture ? image(p.src ?? "").max_w_full().my(8) : TextView.markdown(`markdown-${i}`, p.text).selectable(true).on_link_click((url, cx) => this.follow(url, cx))))))).child(Scrollbar.vertical("markdown-page").viewport_from_layout().absolute().inset_0());
  }
  switcher(t) {
    const tab = (label, rendered) => h_flex().id(`file-${label}`).h(22).px(9).items_center().rounded(5).text_size(12).cursor_pointer().when(this.rendered === rendered, (e) => e.bg(t.selected).text_color(t.foreground)).when(this.rendered !== rendered, (e) => e.text_color(t.dim).hover((s) => s.text_color(t.foreground))).on_click((_e, cx) => {
      this.rendered = rendered;
      if (!rendered) this.place();
      cx.notify();
    }).child(label);
    return h_flex().flex_none().gap(2).child(tab("Preview", true)).child(tab(this.found ? "Changes" : "Source", false));
  }
  gutter(size) {
    return Math.ceil(this.gutterChars * charWidth(size)) + 2;
  }
  diffRow(row, t, size) {
    const { kind, number, text } = row, height = rowHeight(size);
    if (kind === "@") {
      const [, range, scope] = /^(@@.*?@@) ?(.*)$/.exec(text) ?? [null, text, ""];
      return h_flex().w_full().px(12).h(height).flex_none().items_center().gap(10).overflow_hidden().whitespace_nowrap().text_size(size - 2).bg(t.ansi4 + "14").child(div().flex_none().text_color(t.ansi4).child(range)).child(div().flex_none().text_color(t.muted).child(scope));
    }
    const tint = kind === "+" ? ADD : kind === "-" ? DEL : null, sign = kind === "+" ? t.ansi2 : kind === "-" ? t.ansi1 : t.dim;
    row.tokens ??= tokens(text, this.file.path);
    return h_flex().w_full().h(height).flex_none().items_center().when(tint, (e) => e.bg(tint + "22")).child(h_flex().h_full().flex_none().items_center().pr(8).gap(8).text_color(sign).when(tint, (e) => e.bg(tint + "2b")).child(div().w(this.gutter(size)).text_right().child(number === void 0 ? "" : String(number))).child(div().w(charWidth(size)).child(kind === "+" ? "+" : kind === "-" ? "−" : ""))).child(h_flex().flex_1().min_w(0).pl(8).overflow_hidden().whitespace_nowrap().children(row.tokens.map(([part, color]) => div().flex_none().when(color, (e) => e.text_color(t[color])).child(part))));
  }
  render() {
    if (!this.file) return div();
    const t = theme(), size = settings().font_size, { root, path, range } = this.file, f = this.found;
    return v_flex().id("diff").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13).child(h_flex().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border).text_size(12.5).child(div().flex_none().text_color(t.dim).child(range ? `${nameOf(root)} @ ${range.title}` : nameOf(root))).child(div().flex_1().min_w(0).truncate().child(path)).when(f?.add > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${f.add}`))).when(f?.del > 0, (e) => e.child(div().text_color(t.ansi1).child(`−${f.del}`))).when(this.pieces, (e) => e.child(this.switcher(t)))).child(this.pieces && this.rendered ? this.renderPage(t, size) : this.code ? Editor.new(this.code).font_family(settings().font_family).text_size(size).flex_1().min_h(0) : div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size).child(div().id("changes-diff-x").size_full().overflow_x_scrollbar().child(div().w_full().min_w(Math.max(300, (this.longest + 1) * charWidth(size) + this.gutter(size) + 44)).h_full().child(v_virtual_list(
      "changes-diff",
      this.rows.length,
      rowHeight(size),
      (i) => String(i),
      (range2) => this.rows.slice(range2.start, range2.end).map((row) => this.diffRow(row, t, size))
    ).size_full().track_scroll(this.scroll)))).child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0()));
  }
};
export {
  FileTab as default,
  tokens
};
