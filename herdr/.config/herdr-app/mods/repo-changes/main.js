import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, home } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
const nameOf = (root) => root.split("/").pop();

// The repos directly inside a folder that isn't one itself.
// shortcut: one level deep, walk further if repos get nested.
async function childRepos(cwd, on) {
  // Looking inside ~/Documents and friends makes macOS ask for permission.
  if (!on && cwd === home()) return [];
  const script = 'for d in "$1"/*/; do [ -e "${d}.git" ] && printf "%s\\0" "${d%/}"; done; :';
  return (await exec("sh", ["-c", script, "sh", cwd], { on })).stdout.split("\0").filter(Boolean);
}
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

export default class Changes extends View {
  init(_props, cx) {
    this.files = []; this.roots = []; this.failed = []; this.multi = false; this.rows = []; this.longest = 0; this.gutterChars = 4; this.message = ""; this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watches.size)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watches.has(root)) return;
    const watch = {};
    context.watches.set(root, watch);
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watches.get(root) === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watches.get(root) === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watches.get(root) === watch) context.watches.delete(root);
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      for (const watch of this.context?.watches.values() ?? []) watch.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0, watches: new Map() }; this.roots = []; this.failed = []; this.multi = false; this.openRoot = null; this.files = []; this.open = null;
      this.setLines([]); this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.closed = false; this.limited = false;
      this.loading = false;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        const multi = top.code !== 0, roots = multi ? await childRepos(cwd, on) : [top.stdout.trim()];
        if (!this.current(context)) return;
        if (!roots.length) { this.roots = []; this.failed = []; this.files = []; this.setLines([]); this.open = null; this.error = "Not a git repository"; return; }
        for (const [root, watch] of context.watches) {
          if (!roots.includes(root)) { context.watches.delete(root); watch.pending?.cancel(); }
        }
        for (const root of roots) this.watch(root, context, cx);
        const files = [], failed = [], scans = [];
        let limited = false;
        for (const root of roots) {
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          scans.push(scan);
          try {
            const found = await this.changed(root, on, scan);
            files.push(...found.files); limited ||= found.limited;
          } catch (error) { failed.push({ root, error }); }
          if (!this.current(context)) return;
        }
        const started = Math.min(...scans.map(scan => scan.started));
        context.lastStatus = started;
        context.pollAt = Math.min(...scans.map(scan => scan.pollAt));
        context.watchAt = Math.max(...scans.map(scan => scan.watchAt));
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (!multi && failed.length) throw failed[0].error;
        if (request.urgent && request.after > started) context.catchUp = true;
        if (!this.current(context)) return;
        this.roots = roots; this.multi = multi; this.failed = failed; this.on = on; this.files = files; this.limited = limited; this.error = null;
        if (this.open && !files.some((f) => f.id === this.open)) { this.open = null; this.setLines([]); }
        // The first file's diff shows until you pick another. Commit follows the open file's
        // repo, so never move to another repo under a message being written.
        if (!this.open && !this.closed) {
          const next = files.find((f) => f.root === this.openRoot) ?? (this.message.trim() ? null : files[0]);
          if (next) { this.open = next.id; this.openRoot = next.root; }
        }
        if (this.open) {
          try { await this.load(this.open, context); }
          catch { if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
        }
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async changed(root, on, { status, error }) {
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
    return { files, limited: entries.length > 1000 };
  }

  // The repo Commit acts on: in a folder of repos, the open file's.
  target() {
    return this.multi ? this.files.find((f) => f.id === this.open)?.root : this.roots[0];
  }

  async load(id, context) {
    const file = this.files.find((f) => f.id === id), on = this.on;
    if (!file) return;
    const { root, path, hasHead } = file;
    let lines;
    if (file.fresh || (!hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "diff", ...(hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (this.current(context) && this.open === id) { this.openPath = path; this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line)); }
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map(row => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map(row => row.number ?? 0))).length);
  }

  pick(file, cx) {
    const { id } = file;
    this.open = this.open === id ? null : id; this.openRoot = file.root; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(id, context); }
      catch (e) { if (this.current(context) && this.open === id) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  commit(cx) {
    const root = this.target();
    if (!this.message.trim() || !root || this.busy || this.loading || this.context?.key !== key()) return;
    const on = this.on, context = this.context, message = this.message.trim();
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of [["add", "-A"], ["commit", "-m", message]]) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (this.current(context)) this.note = `Commit failed: ${e}`; }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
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
    row.tokens ??= tokens(text, this.openPath ?? "");
    return h_flex().w_full().h(height).flex_none().items_center().when(tint, (e) => e.bg(tint + "22"))
      .child(h_flex().h_full().flex_none().items_center().pr(8).gap(8).text_color(sign).when(tint, (e) => e.bg(tint + "2b"))
        .child(div().w(this.gutter(size)).text_right().child(number === undefined ? "" : String(number)))
        .child(div().w(charWidth(size)).child(kind === "+" ? "+" : kind === "-" ? "−" : "")))
      .child(h_flex().flex_1().min_w(0).pl(8).overflow_hidden().whitespace_nowrap()
        .children(row.tokens.map(([part, color]) => div().flex_none().when(color, (e) => e.text_color(t[color])).child(part))));
  }

  repoRow(root, files, t) {
    return h_flex().h(28).flex_none().px(8).gap(8).items_center()
      .child(div().font_semibold().truncate().child(nameOf(root)))
      .child(div().text_size(11).text_color(t.dim).child(String(files.length)));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), size = settings().font_size, add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const target = this.target(), enabled = Boolean(this.message.trim() && target && !this.busy && !this.loading);
    const groups = this.multi ? this.roots.map(root => ({ root, files: this.files.filter(f => f.root === root) })).filter(g => g.files.length) : [{ files: this.files }];
    const headers = this.multi ? groups.length + this.failed.length : 0;
    const bare = props()?.bare === true;
    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Changes"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${this.files.length} files`))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
      // overflow_y_scrollbar() wraps the list, so its flex sizing never reached the panel's layout.
      .child(div().flex_1().min_h(44).max_h((this.files.length + headers) * 28 + 12).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).children(groups.flatMap(({ root, files }) => [...(root ? [this.repoRow(root, files, t)] : []), ...files.map((f) => {
        const parts = f.path.split("/"), name = parts.pop();
        return h_flex().id(`change-${f.id}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().when(this.open === f.id, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pick(f, cx))
          .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.ansi3).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
      })])).children(this.failed.map(({ root }) => div().h(28).px(8).flex_none().text_color(t.ansi1).child(`${nameOf(root)}: cannot read changes`)))
        .when(!this.files.length && !this.failed.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.multi ? `No uncommitted changes in ${this.roots.length} repos` : this.roots.length ? "No uncommitted changes" : "No folder")))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, (this.longest + 1) * charWidth(size) + this.gutter(size) + 44)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size))).size_full())))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes"))))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Committing…" : this.multi && target ? `Commit ${nameOf(target)}` : "Commit")));
  }
}
