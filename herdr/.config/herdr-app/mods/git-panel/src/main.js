// The Git panel: the history of the repository the focused pane is in, as a graph, with its
// branches, remotes, tags and stashes, and what is not committed yet. A click on a file shows
// its diff in a tab of its own (the `repo-changes` mod).
//
//   refresh()   reads the repository (status, refs, stashes), and the log again only when
//               something in it moved (`stamp`)
//   graph()     the list of commits; cell() draws one row's lines; near its end (nearEnd())
//               the next page of the log is read by itself (loadMore())
//   refs()      the other view: branches, stashes, remotes and tags in sections (refs.js
//               orders, filters and caps them), with a filter above and buttons on a row
//   detail()    what is selected: the uncommitted files, a commit's, a stash's, or what
//               two commits differ by (compare(), pair(), compared())
//   act()       runs a request (ops.js) and says what went wrong
//   show()      opens a file's diff
//
// The panel reads only while it is on screen (shows()), and writes only what ops.js lists.

import { Rows } from "./rows.js";
import { View, div, svg, PathBuilder } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input, Scrollbar, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, props, openOverlay, nextCommand, run, shared, layout, checking, window as app } from "herdr";
import Menu, { any, height } from "./menu.js";
import Naming from "./naming.js";
import BranchPicker, { missingUpstreamBadge } from "./review-base.js";
import Confirm from "./confirm.js";
import Failure from "./failure.js";
import * as ops from "./ops.js";
import { forgeOf, repoAt } from "./forge.js";
import * as git from "./git.js";
import * as write from "./write.js";
import * as checkout from "./checkout.js";
import { sections, isFolded } from "./refs.js";
import { layout as lanes, TOP, MID } from "./lanes.js";
import { openFile } from "../../repo-changes/open.js";

const MOD = "git-panel";
const ICON = (name) => `mods/${MOD}/${name}.svg`;
const CHROME = (name) => `mods/workspace-chrome/${name}.svg`;
const CLAUDE = "#d97757";

// The graph: a row's height, a column's width, the room left of the first column, and the
// most columns drawn (a wider history is drawn with its last columns on top of each other).
const ROW = 26, LANE = 12, PAD = 9, LANES = 9;
// In a row: the circle with the author's initials, and the least room the date has.
const AVATAR = 16, AGO = 28;
// About the room a Refs row's buttons take: one with a word on it, and the menu's.
const ACTS = 100;
// The key of the row for what is not committed yet.
const WORK = "WORK";
// Commits read at first, and more with each "Load more".
const PAGE = 1000, MOST = 10000;
// Files listed for one commit, and uncommitted files drawn in one list.
const FILES = 300;
// The lower half's height, as a share of the panel's (`split`, dragged on the line above it,
// kept; null: SPLIT). Neither half is ever shorter than SPLIT_LEAST.
const SPLIT = 0.42, SPLIT_LEAST = 120;
// How often the timer looks (it does nothing unless something is due), and when a look is due
// with no word from the folder watch: on this machine, and on another, which has no watch.
const TICK = 1500, HERE_EVERY = 15000, THERE_EVERY = 8000;
// GitHub or GitLab is asked this often, and this often while a workflow runs. A repository that is not
// there is asked about again after a while: a remote may have been added.
const HUB_EVERY = 60000, HUB_RUNNING = 15000, HUB_AGAIN = 600000;
const NOTE_FOR = 5000;
// How deep repositories are looked for under the pane's folder, and how long what was found is
// believed. The depth is that of the `.git` inside one, so 6 finds a repository five folders
// down. A WordPress theme is four down (wordpress/wp-content/themes/<name>): at 4 a project
// folder that is no repository itself, with its only ones there, showed none.
const DEPTH = 6, SURVEY_EVERY = 300000;
// With several repositories, how each one stands (branch, changes, ahead, behind) is read this
// often, and not sooner than ten times as long as the last round took; for the first PEEK_MOST
// of them, PEEK_AT_ONCE at a time. Up to STRIP_MOST are shown as a strip under the header.
const PEEK_EVERY = 30000, PEEK_MOST = 12, PEEK_AT_ONCE = 4, STRIP_MOST = 6;
// No request runs longer than this (ops.js waits two minutes for the network). One still
// marked as running after it was cut off (the mod was reloaded under it), and is let go.
const BUSY_MOST = 135000;

const short = (sha) => sha.slice(0, 7);
const base = (path) => path.slice(path.lastIndexOf("/") + 1);
const parent = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
// A commit's message is wrapped for a terminal: its paragraphs are joined again, to wrap at
// the panel's width. Lists, quotes, trailers and indented lines stay as they are.
function unwrap(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const last = out[out.length - 1];
    const own = !line.trim() || /^(\s|[-*+>#]|\d+[.)]\s|[\w-]+: )/.test(line);
    if (!own && last && last.trim() && !/^([\w-]+: )/.test(last)) out[out.length - 1] = `${last} ${line}`;
    else out.push(line);
  }
  return out.join("\n");
}
// How a repository stands, from its status: { branch, changes (files), ahead, behind }.
const stands = (st) => ({ branch: st.branch, changes: new Set([...st.staged, ...st.unstaged].map((f) => f.path)).size, ahead: st.ahead, behind: st.behind });
const markColor = (t, mark) => (mark === "A" || mark === "U" ? t.ansi2 : mark === "D" || mark === "!" ? t.ansi1 : t.blocked);
const checkColor = (t, state) => (state === "fail" ? t.ansi1 : state === "running" ? t.blocked : state === "waiting" ? t.ansi4 : t.ansi2);
const branchPill = (p) => p.kind === "head" || p.kind === "remote";

// A mod pane (the diff, the editor) is in no folder: while one has the focus, the panel goes
// on showing the repository of the terminal that had it before, in that tab or else in that
// space (a file's tab has no terminal). With nothing
// held (a reload of the mod empties `held`, and a tab can come back with its mod pane
// focused) it is the tab's first terminal's, else the space's first terminal's. The space's
// `folder` is the last resort: it is where the space was made, often another project.
const held = new Map();
function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const before = pane?.mod && (held.get(pane.tab) ?? held.get(space?.id));
  if (before) return before;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const at = { cwd: pane?.cwd || f?.cwd || terminalFolder(space, pane?.tab ?? f?.tab) || space?.folder, on };
  if (pane && !pane.mod) held.set(pane.tab, at).set(space?.id, at);
  return at;
}
function terminalFolder(space, tab) {
  const all = panes().filter((p) => p.terminal && p.cwd), tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  return (all.find((p) => p.tab === tab) ?? all.find((p) => tabs.has(p.tab)))?.cwd ?? null;
}

// Whether a copy of this mod in the layout is on screen: no block around it hidden, and every
// stack around it showing its way. A copy in a window can't be told from that one: it is
// on screen as long as it is open (`shows()`).
function visible() {
  const walk = (node, shown) => {
    if (!node || typeof node !== "object") return null;
    const here = shown && !node.hidden;
    if (node.content?.mod === MOD) return here;
    let found = null;
    for (const child of node.children ?? []) {
      const r = walk(child, here && (node.type !== "stack" || node.active === child.id));
      if (r) return true;
      if (r === false) found = false;
    }
    return found;
  };
  return walk(layout(), true) !== false;
}

// Whether this mod's block in the layout is inside the `sheet`, where Herdr 0.1.19 draws its own
// Changes bare (`props: { bare: true }`). This one takes no new props: views with the same props
// share `localStorage`, and the commit drafts are kept there. One walk a draw, from `render()`.
function inSheet() {
  const walk = (node, inside) => {
    if (!node || typeof node !== "object") return null;
    const here = inside || node.id === "sheet";
    if (node.content?.mod === MOD) return here;
    for (const child of node.children ?? []) {
      const found = walk(child, here);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(layout(), false) === true;
}

export default class GitPanel extends View {
  init(_props, cx) {
    // Opened by itself as a popup or a dialog: the menu, the name prompt, the question.
    const p = props();
    const Other = p?.reviewBase || p?.branchPicker ? BranchPicker : p?.failure ? Failure : p?.menu ? Menu : p?.naming ? Naming : p?.confirm ? Confirm : null;
    if (Other) {
      this.other = new Other();
      this.other.init(cx);
      return;
    }
    // Props { root, on } pin the folder shown, whatever has the focus: for a test window. Read
    // here and kept: after an `await`, `props()` and `localStorage` may answer for another
    // copy, the one that drew last.
    this.pin = typeof p?.root === "string" ? { cwd: p.root, on: p.on ?? null } : null;
    this.pending = {};
    this.handle = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.tasks = [];
    this.cost = 0;
    this.paths = new Map();
    this.view = (p?.view ?? localStorage.getItem("view")) === "refs" ? "refs" : "graph";
    try { this.folded = JSON.parse(localStorage.getItem("folded") ?? "{}") ?? {}; } catch { this.folded = {}; }
    // Which repository is shown for a folder, when it is not the one the folder is in:
    // { folder's key: top folder }. And who writes commit messages.
    try { this.choice = JSON.parse(localStorage.getItem("choice") ?? "{}") ?? {}; } catch { this.choice = {}; }
    this.writer = localStorage.getItem("writer");
    const split = Number(localStorage.getItem("split"));
    this.split = split > 0 && split < 1 ? split : null;
    this.surveys = new Map();
    this.bad = new Set();
    this.drafts = new Map();
    this.writers = new Map();
    try {
      for (const [key, text] of Object.entries(JSON.parse(localStorage.getItem("commitDrafts") ?? "{}"))) {
        if (typeof text === "string" && text) this.drafts.set(key, { text, revision: 0 });
      }
    } catch {}
    this.message = "";
    this.input = TextareaState.new({ placeholder: "Commit message" });
    this.input.set_auto_grow(1, 9);
    this.input.on("change", (_e, cx) => {
      if (!this.draftKey) return;
      this.setDraft(this.draftKey, this.input.value());
      cx.notify();
    });
    // Enter is a new line: a message has a body. Cmd+Enter commits.
    this.input.on("submit", (e, cx) => { if (e?.secondary) this.commit(cx); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    // The Refs view's filter. `filter` and `hot` (a row's id, drawn as under the pointer) are
    // for a test window and the pictures, as `view` is: neither can be typed or hovered there.
    this.find = InputState.new({ placeholder: "Filter branches, tags and stashes" });
    // "Show all" was said of the list as it was: another filter starts cut again.
    this.find.on("change", (_e, cx) => { this.query = this.find.value(); this.all = {}; cx.notify(); });
    this.find.on("focus", (_e, cx) => { this.finding = true; cx.notify(); });
    this.find.on("blur", (_e, cx) => { this.finding = false; cx.notify(); });
    this.given = typeof p?.filter === "string" ? p.filter : "";
    this.filter(this.given);
    this.reset();
    if (typeof p?.hot === "string") this.hot = p.hot;
    if (checking()) return;
    this.list = new Rows(cx);
    this.checkWriters(cx);
    cx.timer.every(TICK, (cx) => this.tick(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "refresh") { this.checkWriters(cx); this.stale = true; this.refresh(cx); }
        else if (c === "fetch") this.ask({ op: "fetch" }, cx);
        else if (c === "pull") this.pull(cx);
        else if (c === "push") this.push(cx);
        else if (c === "write") this.generate(cx);
        else if (c === "branches") this.branches();
        cx.notify();
      }
    });
  }

  close() {
    if (this.pending?.commitDrafts !== undefined) localStorage.setItem("commitDrafts", this.pending.commitDrafts);
  }

  where() { return this.pin ?? location(); }

  // Whether this copy is on screen. One pinned to a folder is a test window, which is not in
  // the layout: without this it read only while the layout's own panel was shown.
  shows() { return Boolean(this.pin) || visible(); }

  // The folder the pane is in, and the repository chosen for it when one was.
  folder() { return JSON.stringify(this.where()); }

  key() { const at = this.folder(); return `${at}|${this.choice[at] ?? ""}`; }

  // Something to remember, written at the next draw (see `pin` in init for why not here).
  remember(name, value) { this.pending[name] = value; }

  get writing() { return this.writers.get(this.draftKey); }

  showDraft(key) {
    this.draftKey = key;
    const text = this.drafts.get(key)?.text ?? "";
    if (text !== this.input.value()) this.input.set_value(text);
    this.message = text;
  }

  setDraft(key, text) {
    const draft = this.drafts.get(key) ?? { text: "", revision: 0 };
    if (text !== draft.text) {
      draft.text = text;
      draft.revision++;
      this.drafts.set(key, draft);
      const saved = {};
      for (const [id, entry] of this.drafts) if (entry.text) saved[id] = entry.text;
      this.remember("commitDrafts", JSON.stringify(saved));
    }
    if (key === this.draftKey) this.showDraft(key);
  }

  useGenerated() {
    const draft = this.drafts.get(this.draftKey);
    if (!draft?.suggestion) return;
    const text = draft.suggestion;
    delete draft.suggestion;
    this.setDraft(this.draftKey, text);
  }

  // Nothing is known about the repository shown: another one is, or none.
  reset() {
    this.context = null; this.root = null; this.on = null; this.common = null; this.state = null;
    this.status = git.parseStatus(""); this.heads = []; this.remotes = []; this.tags = []; this.stashes = []; this.remoteNames = [];
    // The branches whose commits are all in HEAD.
    this.merged = new Map();
    this.stats = { staged: {}, unstaged: {} };
    this.commits = []; this.rows = []; this.width = 1; this.index = new Map(); this.pills = new Map();
    this.limit = PAGE; this.more = false; this.paged = null; this.stamp = null;
    this.sel = null; this.details = new Map(); this.empty = null; this.offer = null; this.wanted = null;
    this.job = null;
    this.error = null; this.note = null; this.busy = null; this.stale = true; this.last = 0;
    this.turn = (this.turn ?? 0) + 1;
    this.hub = null; this.hubAt = 0; this.hubRoot = null; this.hubRemotes = null;
    for (const w of this.watches ?? []) w?.cancel?.();
    this.watches = []; this.watching = null;
  }

  // A task begun while the panel is drawn. Its first step would run inside the draw itself,
  // where asking for another draw is refused, and that ends the task: so it waits one step.
  // A sleep, not `await null`: that continuation waits in the job queue every mod shares and
  // can run under another mod, which would then own what it makes. A sleep resumes as this one.
  // Not in a check: it ends before the sleep does, and would warn of a stranded task.
  after(cx, body) {
    if (checking()) return;
    cx.spawn(async (cx) => { await cx.sleep(0); await body(cx); });
  }

  tick(cx) {
    const now = Date.now();
    if (this.busy && now - this.busyAt > BUSY_MOST) { this.busy = null; cx.notify(); }
    for (const [key, job] of this.writers) {
      if (now - job.at > BUSY_MOST * 1.5) { this.writers.delete(key); cx.notify(); }
    }
    // While Herdr is not the active app nothing is read or asked of GitHub or GitLab: a watch only marks
    // the panel stale, and the first tick with Herdr active again reads at once. A request or a
    // command still runs, and reads after it (`act()`, `refresh`): it doesn't wait for a tick.
    // `app` is Herdr's `window()`: the name `window` is the drawing one (`paint_path`).
    if (app()?.active === false) { this.away = true; return; }
    if (this.away) { this.away = false; this.stale = true; }
    if (!this.shows()) return;
    // Scrolled to the end with the scrollbar, which says nothing as it moves: the wheel does
    // (`graph()`), and this is for the rest.
    if (this.view === "graph" && this.nearEnd()) this.loadMore(cx);
    // A read that took long is not started again at once: in a big repository an agent at
    // work changes files all the time, and the reads would run back to back.
    if (now - this.last < this.cost * 4) return;
    if (this.stale || now - this.last > (this.on ? THERE_EVERY : HERE_EVERY)) this.refresh(cx);
    this.peek(now, cx);
    if (this.root && now - this.hubAt > (!this.hub?.repo ? HUB_AGAIN : this.hub.running ? HUB_RUNNING : HUB_EVERY)) this.readHub(cx);
    if (this.note && !this.note.error && now - this.note.at > NOTE_FOR) { this.note = null; cx.notify(); }
  }

  // Changes under the folder make the next tick read again. Only on this machine: another
  // one's folder can't be watched, and is read on a timer.
  watch(cx) {
    if (this.on || !this.root || this.watching === this.root) return;
    const root = this.root, dirs = [root];
    // A worktree keeps its refs in its repository's folder, which is somewhere else.
    if (this.common && !this.common.startsWith(`${root}/`)) dirs.push(this.common);
    // `turn` ends the loops of an earlier watch of the same folder: left alone, coming back
    // to a repository would add a loop every time.
    const turn = (this.turn = (this.turn ?? 0) + 1);
    this.watching = root;
    dirs.forEach((dir, i) => cx.spawn(async () => {
      try {
        while (this.turn === turn) {
          this.watches[i] = watchFolder(dir);
          await this.watches[i];
          if (this.turn === turn) this.stale = true;
        }
      } catch { if (this.turn === turn) this.watching = null; }
    }));
  }

  refresh(cx) {
    if (this.loading) { this.again = true; return; }
    const { cwd, on } = this.where(), context = this.key();
    if (context !== this.context) {
      this.reset();
      this.context = context;
      this.showDraft(null);
    }
    if (!cwd) { this.error = "No folder"; return; }
    this.loading = true; this.stale = false; this.last = Date.now();
    cx.spawn(async (cx) => {
      try { await this.read(cwd, on, context); }
      catch (e) { if (this.key() === context) this.error = String(e?.message ?? e); }
      this.loading = false; this.cost = Date.now() - this.last;
      if (this.again) { this.again = false; this.stale = true; }
      cx.notify();
      if (this.key() === context) this.watch(cx);
    });
  }

  async read(cwd, on, context) {
    const folder = this.folder(), chosen = this.choice[folder];
    const at = await ops.probe(chosen ?? cwd, on);
    if (this.key() !== context) return;
    if (!at) {
      // The repository chosen is gone: back to the folder's own. Or the folder is in none:
      // the first one under it is shown, and the others are in the header's list.
      const under = chosen ? [] : (await ops.below(cwd, on, DEPTH)).filter((d) => !this.bad.has(d));
      if (this.key() !== context) return;
      // One that can't be read is not tried again: it would be chosen, fail, and be chosen.
      if (chosen) { this.bad.add(chosen); delete this.choice[folder]; } else if (under.length) this.choice[folder] = under[0];
      if (chosen || under.length) { this.remember("choice", JSON.stringify(this.choice)); this.stale = true; return; }
      const was = this.context; this.reset(); this.context = was; this.stale = false; this.last = Date.now(); this.error = "Not a git repository"; return;
    }
    this.survey(cwd, on, folder);
    const ask = (args) => exec("git", [...git.READ, ...args], { cwd: at.root, on });
    const [status, refs, stashes, remotes, unstaged, staged] = await Promise.all([
      ask(git.statusArgs), ask(git.refArgs), ask(git.stashArgs), ask(["remote", "-v"]),
      ask(["diff", "--numstat", "-z", "--no-renames"]), ask(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
    ]);
    if (status.code !== 0) throw new Error(status.stderr.trim() || "git status failed");
    if (this.key() !== context) return;
    const st = git.parseStatus(status.stdout), dirty = st.staged.length + st.unstaged.length > 0;
    // The page asked for when this read began: "Load more" may ask for the next one meanwhile.
    const limit = this.limit;
    const stamp = `${git.hash(refs.stdout)}:${git.hash(stashes.stdout)}:${st.oid}:${st.branch}:${dirty}:${limit}`;
    let log = null;
    let merged = null;
    if (stamp !== this.stamp || at.root !== this.root) {
      // With the log, since both change only when a ref or HEAD moves. Merged into the commit
      // the status named, not into `HEAD`, which may have moved since. Before the first commit
      // there is none: no branch is marked then.
      [log, merged] = await Promise.all([ask(git.logArgs(limit, Boolean(st.oid))), git.oid(st.oid) ? ask(git.mergedArgs(st.oid)) : null]);
      if (this.key() !== context) return;
    }
    // Another repository's Refs list starts with no filter and its long sections cut. Not in
    // `reset()`: that runs for every other folder of the same repository too, and a `cd` in a
    // terminal would empty what was typed. A test window's filter (`given`) comes back.
    const listed = JSON.stringify([on ?? null, at.root]);
    if (listed !== this.listed) { this.listed = listed; this.filter(this.given ?? ""); }
    this.root = at.root; this.on = on; this.common = at.common; this.state = at.state; this.error = null;
    this.showDraft(JSON.stringify([on ?? null, at.root]));
    this.status = st;
    this.stats = { unstaged: git.parseNumstat(unstaged.stdout), staged: git.parseNumstat(staged.stdout) };
    this.remoteNames = [...new Set(remotes.stdout.split("\n").filter(Boolean).map((line) => line.split("\t")[0]))];
    // A remote's address that changed may name another project: the marks and links of the one
    // before go now, and are read again.
    const remoteKey = git.hash(remotes.stdout);
    if (remoteKey !== this.remoteKey) { this.remoteKey = remoteKey; this.hub = null; this.hubAt = 0; }
    if (log) {
      const r = git.parseRefs(refs.stdout, this.remoteNames);
      this.heads = r.heads; this.remotes = r.remotes; this.tags = r.tags.sort((a, b) => b.time - a.time);
      this.stashes = git.parseStashes(stashes.stdout);
      this.merged = merged?.code === 0 ? git.parseMerged(merged.stdout) : new Map();
      this.history(log.code === 0 ? git.parseLog(log.stdout) : [], dirty, limit);
      this.stamp = stamp;
    }
    // What was selected may be gone: a commit rewritten, the last change committed.
    if (this.offer && this.offer.branch !== st.branch) this.offer = null;
    if (this.sel?.kind === "work" && !dirty && !this.offer) this.sel = null;
    // Of two commits compared, the one still there stays selected by itself.
    if (this.sel?.kind === "commit" && this.sel.other && !this.index.has(this.sel.other)) this.sel = { kind: "commit", sha: this.sel.sha };
    if (this.sel?.kind === "commit" && !this.index.has(this.sel.sha)) this.sel = this.sel.other ? { kind: "commit", sha: this.sel.other } : null;
    if (this.sel?.kind === "stash" && !this.stashes.some((s) => s.sha === this.sel.sha)) this.sel = null;
    if (!this.sel) this.sel = dirty ? { kind: "work" } : st.oid && this.index.has(st.oid) ? { kind: "commit", sha: st.oid } : null;
    if (this.sel?.kind === "commit") this.load(this.sel.sha);
    this.between();
  }

  // The repositories there are to choose from, for the folder the pane is in: the one it is
  // in, those that one is inside of, and those under it. Looked for once in a while, apart
  // from the reading of the one shown.
  survey(cwd, on, folder) {
    const had = this.surveys.get(folder);
    if (had && Date.now() - had.at < SURVEY_EVERY) return;
    const entry = had ?? { repos: [] };
    entry.at = Date.now(); entry.on = on;
    this.surveys.set(folder, entry);
    if (this.surveys.size > 30) this.surveys.delete(this.surveys.keys().next().value);
    this.spawn(async (cx) => {
      try {
        const here = (await ops.probe(cwd, on))?.root ?? null, base = here ?? cwd;
        const [outside, inside] = await Promise.all([here ? ops.around(here, on) : [], ops.below(base, on, DEPTH)]);
        entry.base = base;
        entry.repos = [...outside.map((root) => ({ root, kind: "around" })), ...(here ? [{ root: here, kind: "here" }] : []), ...inside.map((root) => ({ root, kind: "inside" }))];
      } catch { /* the list stays as it was */ }
      cx.notify();
    });
  }

  // How each of the folder's repositories stands, for the strip and the list: { root: { branch,
  // changes, ahead, behind } }. The one shown is read with the panel; the others here, once in
  // a while and only while the panel is on screen (`tick()`).
  peek(now, cx) {
    const survey = this.surveys.get(this.folder());
    if (!survey || survey.repos.length < 2 || survey.peeking) return;
    if (now - (survey.peekedAt ?? 0) < Math.max(PEEK_EVERY, (survey.peekCost ?? 0) * 10)) return;
    survey.peeking = true;
    const on = survey.on ?? null, roots = survey.repos.slice(0, PEEK_MOST).map((r) => r.root);
    cx.spawn(async (cx) => {
      const began = Date.now(), states = {};
      try {
        for (let i = 0; i < roots.length; i += PEEK_AT_ONCE) {
          await Promise.all(roots.slice(i, i + PEEK_AT_ONCE).map(async (root) => {
            try {
              const r = await exec("git", [...git.READ, ...git.statusArgs], { cwd: root, on, timeout: 10000 });
              if (r.code === 0) states[root] = stands(git.parseStatus(r.stdout));
            } catch { /* left out: the list shows it without */ }
          }));
        }
      } finally {
        survey.states = states; survey.peekedAt = Date.now(); survey.peekCost = Date.now() - began; survey.peeking = false;
      }
      cx.notify();
    });
  }

  // What is known of how the folder's repositories stand, the one shown as read just now.
  states(survey) {
    const out = { ...(survey?.states ?? {}) };
    if (this.root) out[this.root] = stands(this.status);
    return out;
  }

  // Shows another of the folder's repositories (`to`: its top folder).
  choose(to) {
    const folder = this.folder(), survey = this.surveys.get(folder);
    // The folder's own is the default: choosing it is choosing nothing.
    if (survey?.repos.some((r) => r.kind === "here" && r.root === to)) delete this.choice[folder]; else this.choice[folder] = to;
    this.remember("choice", JSON.stringify(this.choice));
    this.stale = true;
  }

  // The rows of the graph, from the commits read (`limit`: as many as were asked for). What is
  // not committed yet is a row of its own on top, hanging from HEAD.
  history(commits, dirty, limit) {
    const head = this.status.oid;
    this.more = commits.length >= limit && limit < MOST;
    this.paged = limit;
    if (dirty && head) commits.unshift({ sha: WORK, parents: [head], loose: true, subject: "Uncommitted changes", time: 0, author: "" });
    const placed = lanes(commits);
    this.commits = commits; this.rows = placed.rows; this.width = Math.max(1, Math.min(placed.width, LANES));
    this.index = new Map(commits.map((c, i) => [c.sha, i]));
    // What points at each commit: a local branch and its remote one in the same place are one.
    const pills = new Map(), add = (sha, pill) => { if (!pills.has(sha)) pills.set(sha, []); pills.get(sha).push(pill); };
    const synced = new Set();
    for (const h of this.heads) {
      const same = h.upstream && Boolean(this.remoteIndex().shas.get(h.upstream)?.has(h.sha));
      if (same) synced.add(h.upstream);
      add(h.sha, { kind: "head", name: h.name, current: h.name === this.status.branch, synced: Boolean(same) });
    }
    for (const r of this.remotes) if (!synced.has(r.name)) add(r.sha, { kind: "remote", name: r.name });
    for (const t of this.tags) add(t.sha, { kind: "tag", name: t.name });
    if (head && !this.status.branch) add(head, { kind: "detached", name: "HEAD", current: true });
    for (const list of pills.values()) list.sort((a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)));
    this.pills = pills;
  }

  // A commit's message and files (a stash is a commit too), read once. `base`: the files
  // that differ between that commit and this one instead, kept under both their names.
  load(sha, stash, base) {
    const key = base ? `${base}..${sha}` : sha;
    if (this.details.has(key)) return;
    const root = this.root, on = this.on, entry = { loading: true };
    this.details.set(key, entry);
    if (this.details.size > 60) this.details.delete(this.details.keys().next().value);
    const ask = (args) => exec("git", [...git.READ, ...args], { cwd: root, on });
    this.spawn(async (cx) => {
      try {
        const parents = base ? [base] : stash ? [`${sha}^1`] : this.commits[this.index.get(sha)]?.parents ?? [];
        let from = parents[0];
        if (!from) {
          // A first commit is compared with nothing: git's empty tree.
          this.empty ??= (await ask(["hash-object", "-t", "tree", "/dev/null"])).stdout.trim();
          from = this.empty;
        }
        const [body, names, stats, line] = await Promise.all([
          base ? null : ask(["show", "-s", "--format=%B", sha]),
          ask(["diff", "--name-status", "-z", "--no-renames", from, sha]),
          ask(["diff", "--numstat", "-z", "--no-renames", from, sha]),
          base ? ask(["merge-base", "--is-ancestor", base, sha]) : null,
        ]);
        if (base && names.code !== 0) throw new Error(names.stderr.trim() || "git diff failed");
        // Git answers 1 when the older commit is not behind the newer one: the two are on
        // separate lines of history, and the diff also undoes what only the older one has.
        entry.apart = line?.code === 1;
        const counts = git.parseNumstat(stats.stdout);
        entry.files = git.parseNameStatus(names.stdout).map((f) => ({ ...f, ...(counts[f.path] ?? {}) }));
        entry.body = body?.stdout.trim() ?? "";
        if (stash) {
          // The files git didn't have yet are in a commit of their own, when there were any.
          const extra = await ask(["rev-parse", "-q", "--verify", `${sha}^3`]);
          if (extra.code === 0) {
            const list = await ask(["ls-tree", "-r", "-z", "--name-only", `${sha}^3`]);
            for (const path of list.stdout.split("\0").filter(Boolean)) entry.files.push({ path, mark: "U", untracked: true });
          }
        }
      } catch (e) { entry.error = String(e?.message ?? e); }
      entry.loading = false;
      if (this.wanted?.key === key) this.first();
      cx.notify();
    });
  }

  // Starts a task from where there is no cx to start one with: the next draw does (every
  // caller asks for one).
  spawn(body) { this.tasks.push(body); }

  readHub(cx) {
    if (this.hubBusy || !this.root) return;
    const root = this.root, on = this.on, remotes = this.remoteKey;
    this.hubBusy = true; this.hubAt = Date.now();
    cx.spawn(async (cx) => {
      try {
        // Which project it is, read again when the remotes changed.
        const repo = this.hubRoot === root && this.hubRemotes === remotes && this.hub?.repo ? this.hub.repo : await repoAt(root, on);
        const data = repo ? await forgeOf(repo.forge).read(root, on, repo) : {};
        if (this.root === root && (this.on ?? null) === (on ?? null) && this.remoteKey === remotes) { this.hub = { repo, ...data }; this.hubRoot = root; this.hubRemotes = remotes; cx.notify(); }
      } catch { /* no marks */ }
      this.hubBusy = false;
    });
  }

  // What the repository's service calls things: "#" and "Workflow Run", or "!" and "Pipeline".
  get words() { return forgeOf(this.hub?.repo?.forge).WORDS; }

  // The open pull request of a branch. One from a fork (the person's own, when this
  // repository is a fork) counts only when it is of the commit the branch, or its upstream,
  // is at: a branch of the same name somewhere else is not this one.
  // Remote branches and pull requests by name, built once for each list read: `pullOf()` runs for
  // every local branch on every render, and a scan per branch of thousands of remote branches and
  // pull requests outlasts the render's time limit ("interrupted").
  remoteIndex() {
    if (this._remoteIdx?.src !== this.remotes) {
      const first = new Map(), shas = new Map();
      for (const r of this.remotes) {
        if (!first.has(r.name)) first.set(r.name, r.sha);
        if (!shas.has(r.name)) shas.set(r.name, new Set());
        shas.get(r.name).add(r.sha);
      }
      this._remoteIdx = { src: this.remotes, first, shas };
    }
    return this._remoteIdx;
  }

  prIndex() {
    const prs = this.hub?.prs ?? [];
    if (this._prIdx?.src !== prs) {
      const map = new Map();
      for (const p of prs) { if (!map.has(p.branch)) map.set(p.branch, []); map.get(p.branch).push(p); }
      this._prIdx = { src: prs, map };
    }
    return this._prIdx.map;
  }

  pullOf(h) {
    const upstream = h.upstream ? this.remoteIndex().first.get(h.upstream) : null;
    return (this.prIndex().get(h.name) ?? []).find((p) => !p.cross || p.oid === h.sha || (upstream && p.oid === upstream)) ?? null;
  }

  // What every request and menu needs to know about the repository as it is shown.
  about() {
    return { root: this.root, on: this.on, branch: this.status.branch, head: this.status.oid, remotes: this.remoteNames, hub: this.hub?.repo?.url ?? null, hubOrigin: this.hub?.repo?.origin ?? null, forge: this.hub?.repo?.forge ?? null };
  }

  // Runs a request, from a button here or left by a menu or a dialog.
  ask(r, cx) {
    if (!this.root) return;
    const request = { root: this.root, on: this.on, ...r };
    cx.spawn(async (cx) => { await this.act(request, cx); cx.notify(); });
  }

  async act(r, cx) {
    if (r.op === "failure") {
      const forge = this.hub?.repo?.forge ?? null, repo = forgeOf(forge).runRepo(r.run, this.hub?.repo);
      if (repo) openOverlay({ mod: MOD, kind: "window", key: "git-graph.failure", width: 0.65, height: 0.67,
        props: { failure: { root: r.root, on: r.on, forge, repo, run: r.run } } });
      else if (/^https?:\/\//.test(r.run?.url || "")) cx.open_url(r.run.url);
      return;
    }
    if (r.op === "copy") { cx.write_to_clipboard(String(r.text ?? "")); this.say("Copied"); return; }
    if (r.op === "url") { if (/^https?:\/\//.test(r.url ?? "")) cx.open_url(r.url); return; }
    if (r.op === "show") { this.go(r.sha, true); return; }
    if (r.op === "compare") {
      // With the commit that was selected when the menu opened, if both are still shown. The
      // menu's choice is a command, where a click on a row only selects: the diff opens on
      // the first file that differs, if the tab the menu was opened in is still in front.
      if (!this.index.has(r.sha) || !this.index.has(r.with) || r.sha === r.with) return;
      this.pick({ kind: "commit", sha: r.with, other: r.sha });
      const p = this.pair();
      this.wanted = { key: `${p.from.sha}..${p.to.sha}`, tab: r.tab ?? null };
      if (this.details.get(this.wanted.key)?.loading === false) this.first();
      return;
    }
    if (r.op === "pick-branch") { await this.pickBranch(r, cx); return; }
    if (r.op === "repo") { this.choose(r.to); this.refresh(cx); return; }
    if (r.op === "open-checkout") { await this.openCheckout(r, cx); return; }
    if (r.op === "writer") {
      if (!write.writer(r.id)) return;
      this.writer = r.id;
      this.remember("writer", r.id);
      if (this.note?.writer) this.note = null;
      return;
    }
    if (this.busy) { this.note = { error: "Something is still running: try again in a moment", at: Date.now() }; return; }
    this.job = r;
    this.busy = r.op; this.busyAt = Date.now(); this.note = null;
    cx.notify();
    const key = JSON.stringify([r.on ?? null, r.root]);
    const draft = this.drafts.get(key);
    const revision = draft?.revision;
    const done = await ops.perform(r);
    if (!done.error && r.op === "commit") {
      this.writers.delete(key);
      if (draft) {
        delete draft.suggestion;
        if (draft.revision === revision && draft.text.trim() === r.message) this.setDraft(key, "");
      }
    }
    if (this.job !== r || key !== this.draftKey) return;
    this.job = null; this.busy = null;
    if (done.unmerged) {
      openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 188, props: { confirm: {
        title: `Delete “${r.name}” anyway?`,
        detail: "This branch isn’t fully merged. You may lose commits that exist only on this branch. Remote branches won’t change.",
        button: "Delete Anyway",
        request: { ...r, force: true },
      } } });
      return;
    }
    if (done.error) this.note = { ...done, at: Date.now() };
    else {
      if (done.note) this.say(done.note);
      // A commit offers its push in the Commit button's place, until something else is chosen.
      if (r.op === "commit") { this.offer = { branch: r.expect?.branch ?? null }; this.sel = { kind: "work" }; }
      if (r.op === "push") this.offer = null;
      // A new branch or tag is somewhere in the graph: show where.
      if ((r.op === "branch" || r.op === "tag") && this.index.has(r.at)) this.pick({ kind: "commit", sha: r.at }, true);
    }
    this.stale = true;
    this.refresh(cx);
    if (!done.error && (r.op === "push" || r.op === "tag-push")) this.hubAt = 0;
  }

  say(text) { this.note = { text, at: Date.now() }; }

  current() { return this.heads.find((h) => h.name === this.status.branch) ?? null; }

  branches() {
    if (!this.root) return;
    const { root, on, branch } = this.about();
    const local = this.heads.map((h) => ({ ...h, ref: "refs/heads/" + h.name, current: h.name === branch, remote: false }));
    const tracks = new Map(local.filter((h) => h.upstream).map((h) => [h.upstream, h]));
    const remote = this.remotes.map((h) => {
      const tracking = tracks.get(h.name);
      return { ...h, ref: "refs/remotes/" + h.name, remote: true, checkedOut: Boolean(tracking?.checkedOut && !tracking.current), ahead: tracking?.ahead, behind: tracking?.behind };
    });
    const recent = (a, b) => Number(Boolean(b.current)) - Number(Boolean(a.current)) || b.time - a.time || a.name.localeCompare(b.name);
    const refs = [...local.sort(recent), ...remote.sort(recent)];
    const target = { root, on, branch, refs };
    openOverlay({ mod: MOD, kind: "dialog", width: 540, height: 430, props: {
      branchPicker: target,
    } });
  }

  async pickBranch(r, cx) {
    const row = r.row;
    const local = row.remote
      ? this.heads.find((h) => h.upstream === row.name && h.name === row.branch)
        ?? this.heads.find((h) => h.upstream === row.name)
      : this.heads.find((h) => h.name === row.name);
    if (local?.name === this.status.branch) return;
    if (local?.checkedOut) {
      await this.openCheckout({ ...r, branch: local.name }, cx);
      return;
    }
    if (row.remote && !local && this.heads.some((h) => h.name === row.branch)) {
      this.note = { error: `Local branch “${row.branch}” already exists with a different upstream.`, at: Date.now() };
      return;
    }
    const expect = local && row.remote ? { ...r.expect, refs: [...r.expect.refs, ["refs/heads/" + local.name, local.sha]] } : r.expect;
    await this.act(row.remote && !local
      ? { ...r, op: "track", name: row.ref, expect }
      : { ...r, op: "switch", branch: local?.name ?? row.name, expect }, cx);
  }

  async openCheckout(r, cx) {
    const tab = focused()?.tab, key = this.key();
    this.checkoutRequest = r;
    this.say("Looking for open checkouts…");
    cx.notify();
    try {
      const places = await checkout.find(r);
      if (this.checkoutRequest !== r || this.key() !== key || focused()?.tab !== tab) return;
      if (!places.length) { this.say("No open terminal is in this branch’s checkout."); return; }
      this.note = null;
      if (places.length > 1) { this.menu({ kind: "checkouts", name: r.branch, places }); return; }
      run("tab.select", { id: places[0].tab });
      run("pane.focus", { pane: places[0].pane });
    } catch (e) {
      if (this.checkoutRequest === r && this.key() === key) this.note = { error: String(e?.message ?? e), at: Date.now() };
    }
  }

  pull(cx) {
    const h = this.current();
    if (h?.upstream && !h.gone) this.ask({ op: "pull", expect: { branch: h.name } }, cx);
  }

  // Where the current branch is pushed: its upstream, or `origin` (and it starts tracking it).
  pushTarget() {
    const h = this.current();
    if (!h) return null;
    if (h.upstream && !h.gone && h.remote && h.remoteBranch) return { remote: h.remote, remoteBranch: h.remoteBranch, track: false, label: h.upstream };
    if (h.upstream) return null;
    const remote = this.remoteNames.includes("origin") ? "origin" : this.remoteNames[0];
    return remote ? { remote, remoteBranch: h.name, track: true, label: `${remote}/${h.name}` } : null;
  }

  push(cx) {
    const h = this.current(), to = this.pushTarget();
    if (h && to) this.ask({ op: "push", branch: h.name, remote: to.remote, remoteBranch: to.remoteBranch, track: to.track, expect: { refs: [[`refs/heads/${h.name}`, h.sha]] } }, cx);
  }

  // Only a picker selection is saved. A choice made while the check runs still wins.
  checkWriters(cx) {
    if (this.checkingWriters) return;
    this.checkingWriters = true;
    this.displayedWriter = null;
    if (this.note?.writer) this.note = null;
    cx.spawn(async (cx) => {
      try {
        this.writerTools = await write.available();
        this.writerCheckError = null;
      } catch (e) {
        this.writerTools = new Set();
        this.writerCheckError = `Could not check local writers. ${e.message ?? e}`;
      }
      this.checkingWriters = false;
      if (this.note?.writer && !this.note.error) this.note = null;
      cx.notify();
    });
  }

  chooseWriter() {
    const writers = write.WRITERS.map(({ id, label, tool }) => ({
      id, label: this.writerTools && !this.writerCheckError && !this.writerTools.has(tool) ? `${label} (missing)` : label,
    }));
    this.menu({ kind: "writer", writers, writer: write.writer(this.writer, this.writerTools)?.id });
  }

  writerProblem(who) {
    if (this.checkingWriters) return "Checking local writers…";
    if (this.writerCheckError) return this.writerCheckError;
    if (!who && this.writer) return "The saved writer is no longer supported. Choose another writer.";
    if (!who) return "Install and sign in to Claude Code, Codex or Copilot CLI on this computer, then run Git: Refresh.";
    if (!this.writerTools?.has(who.tool)) return `${who.label} is unavailable. Install ${who.tool} locally and run Git: Refresh, or choose another writer.`;
    return null;
  }

  // Asks the chosen program for the commit message, and puts what it wrote in the field.
  generate(cx) {
    const st = this.status, root = this.root, on = this.on;
    if (this.writing || !root || !(st.staged.length + st.unstaged.length)) return;
    const who = write.writer(this.writer, this.writerTools), key = this.draftKey;
    const problem = this.writerProblem(who);
    if (problem) {
      this.note = this.checkingWriters ? { text: problem, writer: true, at: Date.now() } : { error: problem, writer: true, at: Date.now() };
      return;
    }
    // The palette can run from Refs, a selected commit or before a new check has drawn.
    if (this.view !== "graph" || this.sel?.kind !== "work" || this.displayedWriter !== who.id) {
      this.setView("graph");
      this.pick({ kind: "work" });
      this.note = { text: `Click the sparkle or repeat the command to send the diff to ${who.label}.`, writer: true, at: Date.now() };
      return;
    }
    const draft = this.drafts.get(key) ?? { text: "", revision: 0 };
    this.drafts.set(key, draft);
    const revision = draft.revision, job = { at: Date.now(), who };
    this.writers.set(key, job); this.note = null;
    cx.spawn(async (cx) => {
      let done;
      try {
        const facts = await write.gather({
          root, on, staged: st.staged.length > 0, head: Boolean(st.oid),
          fresh: st.unstaged.filter((f) => f.mark === "U").map((f) => f.path),
          read: (path) => readTextFile(path, { on }),
        });
        done = facts.error ? facts : await write.write(who, write.prompt({ ...facts, branch: st.branch }));
      } catch (e) { done = { error: String(e?.message ?? e) }; }
      if (this.writers.get(key) !== job) return;
      this.writers.delete(key);
      if (done.error) {
        if (key === this.draftKey) this.note = { error: done.error, writer: true, at: Date.now() };
      } else if (draft.revision === revision) {
        delete draft.suggestion;
        this.setDraft(key, done.message);
      } else {
        draft.suggestion = done.message;
      }
      cx.notify();
    });
  }

  commit(cx) {
    const message = this.message.trim(), st = this.status;
    if (!message || this.busy || !(st.staged.length + st.unstaged.length)) return;
    // With nothing staged, everything is committed: the common case needs no staging.
    this.ask({ op: "commit", message, all: st.staged.length === 0, expect: { branch: st.branch } }, cx);
  }

  // `reveal`: also scroll the graph to it. Not for a click on a row, which is on screen.
  pick(sel, reveal) {
    this.sel = sel;
    if (sel.kind !== "work") this.offer = null;
    if (sel.kind === "commit") {
      this.load(sel.sha);
      this.between();
      const at = this.index.get(sel.sha);
      if (reveal && at !== undefined) this.scroll.scroll_to_item(at, "center");
    } else if (sel.kind === "stash") this.load(sel.sha, true);
  }

  // Puts away what was chosen (a stash, in the Refs view): back to what a read selects by
  // itself, what is not committed or else HEAD's commit.
  unpick() {
    const st = this.status;
    this.sel = st.staged.length + st.unstaged.length ? { kind: "work" } : st.oid && this.index.has(st.oid) ? { kind: "commit", sha: st.oid } : null;
    if (this.sel?.kind === "commit") this.load(this.sel.sha);
  }

  // A second commit, to compare with the one selected (a Shift-click on its row, or the
  // menu's "Compare with Selected Commit"): `sel.other`. The first one stays, so another
  // Shift-click changes the second. With no commit selected, or on the selected one itself,
  // it is a plain click.
  compare(sha) {
    const s = this.sel;
    if (s?.kind !== "commit" || s.sha === sha || !this.index.has(sha)) this.pick({ kind: "commit", sha });
    else this.pick({ kind: "commit", sha: s.sha, other: sha });
  }

  // The two commits compared, the older one first: { from, to }, or null with one selected.
  // The older one is the lower row. The log is read with `--date-order`, which shows no
  // commit before its children, so the lower row is never a child of the upper one: whichever
  // was clicked first, the diff reads forward in time.
  pair() {
    const s = this.sel;
    if (s?.kind !== "commit" || !s.other) return null;
    const a = this.index.get(s.sha), b = this.index.get(s.other);
    if (a === undefined || b === undefined || a === b) return null;
    return { from: this.commits[Math.max(a, b)], to: this.commits[Math.min(a, b)] };
  }

  // Reads what the two commits compared differ by, once.
  between() {
    const p = this.pair();
    if (p) this.load(p.to.sha, false, p.from.sha);
  }

  // Opens the first file of the comparison the menu asked for (`wanted`), now that its files
  // are read. Not when something else was selected meanwhile.
  first() {
    const w = this.wanted, p = this.pair();
    this.wanted = null;
    if (!w || !p || w.key !== `${p.from.sha}..${p.to.sha}`) return;
    const file = this.details.get(w.key)?.files?.[0];
    if (file) this.show(file.path, null, w.tab);
  }

  // Whether a press on a commit adds it to the one selected: with Shift, or with the key that
  // adds one item to a selection, Cmd on a Mac and Ctrl elsewhere (on a Mac a Ctrl-click is
  // a right-click).
  adds(m) {
    return Boolean(m?.shift || (app()?.platform === "macos" ? m?.platform : m?.control));
  }

  // Scrolls the graph to a commit and leaves the selection as it is: for the two commits of
  // a comparison, which can be far apart.
  reveal(sha) {
    const at = this.index.get(sha);
    if (at === undefined) return;
    if (this.view !== "graph") this.setView("graph");
    this.scroll.scroll_to_item(at, "center");
  }

  // Selects the commit a branch or a tag leads to. `graph`: and goes to it in the graph. A
  // click in the Refs view stays there: a second click must find the same row (it switches).
  // There a commit that was not read is only not selected: nothing was asked to be shown.
  go(sha, graph) {
    if (!this.index.has(sha)) {
      if (graph) this.note = { error: `That commit is not among the ${this.commits.length} read: load more in the graph`, at: Date.now() };
      // The stash that was shown is not what was clicked: its files go, as for any other row.
      else if (this.sel?.kind === "stash") this.unpick();
      return;
    }
    if (graph) this.setView("graph");
    this.pick({ kind: "commit", sha }, true);
  }

  // Whether the graph is shown scrolled to within a screen of its end. The handle tells of the
  // last layout: one of another list (another repository, before a page came) is not believed.
  // A row is drawn a whole number of the screen's pixels tall, so at a zoom the list is up to a
  // pixel a row longer than ROW says (26154 for 1000 rows at 1.3).
  nearEnd() {
    const s = this.scroll, high = s.content_size().height, view = s.viewport_size().height, n = this.commits.length;
    if (!high || !view || Math.abs(high - Math.max(n * ROW, view)) > n + ROW * 2) return false;
    return s.offset().y + view >= high - Math.max(view, ROW * 20);
  }

  // The next page of the log, once: not again until a read has brought this one (`paged`), and
  // nothing when the log was read whole.
  loadMore(cx) {
    if (!this.more || this.paged !== this.limit || this.limit >= MOST) return;
    this.limit = Math.min(MOST, this.limit + PAGE);
    this.stale = true;
    this.refresh(cx);
    cx.notify();
  }

  setView(view) {
    this.view = view;
    this.hot = null;
    this.remember("view", view);
  }

  fold(name) {
    this.folded[name] = !isFolded(this.folded, name);
    this.remember("folded", JSON.stringify(this.folded));
  }

  // The Refs view's filter, set from here: the field says nothing of a value it was given.
  filter(text) {
    this.query = text;
    this.all = {};
    if (this.find.value() !== text) this.find.set_value(text);
  }

  // Whether the lower half has been there long enough to be clicked on purpose. In the Refs
  // view it comes in under the pointer when a stash is clicked low in the list: the second
  // click of a double-click would land on it, on Apply at worst.
  settled() { return Date.now() - (this.shifted ?? 0) > 500; }

  menu(m) {
    const all = { ...this.about(), tab: focused()?.tab, ...m };
    if (m.kind === "work" || (m.kind === "file" && m.work)) {
      const { staged, unstaged } = this.status;
      all.untrackedOnly = !staged.length && unstaged.every((file) => file.mark === "U");
    }
    if (this.root && any(all)) openOverlay({ mod: MOD, kind: "popup", width: m.kind === "repos" ? 360 : 268, height: height(all), props: { menu: all } });
  }

  // Opens a file's diff: of what is not committed (staged or not, against the last commit), of
  // a commit, of a stash or between two commits.
  // `tab`: only when that tab is still the focused one (a menu's choice, answered later).
  show(path, group, tab) {
    const s = this.sel, pair = this.pair();
    if (!s || !this.root || (tab && tab !== focused()?.tab)) return;
    let range = null;
    if (pair) range = { from: pair.from.sha, to: pair.to.sha, title: `${short(pair.from.sha)} → ${short(pair.to.sha)}` };
    else if (s.kind === "stash") {
      // The files git didn't have yet are in a commit of their own.
      const fresh = group === "untracked";
      range = { from: fresh ? null : `${s.sha}^1`, to: fresh ? `${s.sha}^3` : s.sha, title: "stash" };
    } else if (s.kind === "commit") {
      const c = this.commits[this.index.get(s.sha)];
      if (!c) return;
      range = { from: c.parents[0] ?? null, to: c.sha, title: short(c.sha) };
    }
    const { root, on } = this;
    this.spawn(() => openFile({ root, path, on, range, changes: !range }));
  }

  // ---- drawing

  color(t, n) {
    const palette = [t.ansi4, t.ansi5, t.ansi2, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi13];
    return palette[n % palette.length];
  }

  // Whose commit a row is: the author's initials in a circle, in a color of the theme that is
  // always the same for a name. So one author among others stands out without being read.
  author(name, t) {
    const palette = [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi10, t.ansi13, t.ansi11, t.ansi14, t.ansi9];
    const color = palette[Math.abs(git.hash(name)) % palette.length];
    return div().flex_none().w(AVATAR).h(AVATAR).rounded(AVATAR / 2).bg(color + "30").flex().items_center().justify_center()
      .text_size(8.5).font_semibold().text_color(color).child(git.initials(name));
  }

  // One line of the graph, as a shape. The same few shapes make every row, so each is made
  // once and kept: making them again on every draw fills the memory all mods share.
  path(x1, y1, x2, y2, loose) {
    const id = `${x1},${y1},${x2},${y2},${loose}`;
    let p = this.paths.get(id);
    if (!p) {
      const b = PathBuilder.stroke(1.5).move_to(x1, y1);
      if (x1 === x2) b.line_to(x2, y2);
      // Into a commit from above, the line leaves straight down and arrives level; out of
      // one to below, it leaves level and arrives straight down.
      else if (y1 === 0) b.cubic_bezier_to(x2, y2, x1, y2 * 0.7, x1, y2);
      else b.cubic_bezier_to(x2, y2, x2, y1, x2, y1 + (y2 - y1) * 0.3);
      if (loose) b.dash_array([2, 2]);
      p = b.build();
      if (this.paths.size > 4000) this.paths.clear();
      this.paths.set(id, p);
    }
    return p;
  }

  cell(row, commit, t, head) {
    const x = (lane) => PAD + Math.min(lane, LANES - 1) * LANE, ys = [0, ROW / 2, ROW];
    const color = this.color(t, row.color), cx = x(row.lane);
    const el = div().relative().w(PAD * 2 + (this.width - 1) * LANE).h(ROW).flex_none();
    for (const [a, ay, b, by, c, loose] of row.lines) {
      el.child(window.paint_path(this.path(x(a), ys[ay], x(b), ys[by], loose ? 1 : 0), this.color(t, c)).absolute().top(0).left(0).size_full());
    }
    const work = commit.sha === WORK, merge = commit.parents.length > 1;
    // HEAD is a ring; what is not committed, and a merge, are hollow; the rest are dots.
    if (head) el.child(div().absolute().left(cx - 5).top(ROW / 2 - 5).w(10).h(10).rounded(5).bg(t.background).border(2).border_color(color));
    else if (work || merge) el.child(div().absolute().left(cx - 4).top(ROW / 2 - 4).w(8).h(8).rounded(4).bg(t.background).border(1.5).border_color(color));
    else el.child(div().absolute().left(cx - 3.5).top(ROW / 2 - 3.5).w(7).h(7).rounded(3.5).bg(color));
    return el;
  }

  pill(p, t, color) {
    const el = h_flex().flex_shrink(1).min_w(28).max_w(104).h(17).px(5).gap(3).items_center().rounded(4).text_size(10.5);
    if (p.kind === "tag") el.border_1().border_color(t.border).text_color(t.muted);
    else if (p.current) el.bg(color).text_color(t.background).font_semibold();
    else if (p.kind === "head") el.border_1().border_color(color).text_color(t.foreground);
    else el.border_1().border_color(t.border).text_color(t.muted);
    if (branchPill(p)) el.id(`git-graph-branch-${p.kind}-${p.name}`).tooltip(p.name);
    if (p.kind === "tag") el.child(svg(ICON("tag")).size(9).flex_none());
    el.child(div().min_w(0).truncate().child(p.name));
    if (p.synced) el.child(svg(ICON("remote")).size(9).flex_none().opacity(0.75));
    return el;
  }

  // How wide a row of the graph is: asked once for the rows in view, not by each.
  wide() {
    const zoom = Number(settings()?.zoom) || 1;
    return this.scroll?.viewport_size?.().width || (this.size?.width ?? 0) / zoom;
  }

  // `end`: "from" or "to" on the two rows of a comparison.
  graphRow(c, row, pills, t, end, wide = this.wide()) {
    const work = c.sha === WORK;
    const selected = work ? this.sel?.kind === "work" : this.sel?.kind === "commit" && (this.sel.sha === c.sha || this.sel.other === c.sha);
    const runState = this.hub?.runs?.[c.sha]?.state;
    // The virtual list can size rows from their content. Pin them to its viewport so the
    // subject and ref labels can shrink around the lanes and trailing marks.
    const el = h_flex().w(wide > 0 ? wide : "auto").max_w_full().min_w(0).overflow_hidden().h(ROW).flex_none().pr(10).gap(6).items_center().cursor_pointer()
      .when(selected, (e) => e.bg(t.selected)).when(!selected, (e) => e.hover((s) => s.bg(t.hover)))
      .child(this.cell(row, c, t, c.sha === this.status.oid));
    // Limit the ref labels to about half the row and let them shrink further on crowded rows.
    if (pills.length) el.child(h_flex().flex_shrink(1).min_w(0).max_w("52%").gap(4).items_center().overflow_hidden()
      .children(pills.slice(0, 2).map((p) => this.pill(p, t, this.color(t, row.color))))
      .when(pills.length > 2, (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`+${pills.length - 2}`))));
    if (work) {
      const n = this.status.staged.length + this.status.unstaged.length;
      el.child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`Uncommitted changes (${n})`));
    } else {
      el.child(div().flex_1().min_w(0).truncate().text_color(c.parents.length > 1 ? t.muted : t.foreground).child(c.subject));
      // Which end of a comparison the row is: both are selected and look the same.
      if (end) el.child(div().flex_none().text_size(10).text_color(t.accent).child(end));
      if (runState) el.child(div().flex_none().w(6).h(6).rounded(3).bg(checkColor(t, runState)));
      // The author, then the date in a column of its own width: the circles line up down
      // the list, whatever the dates are.
      el.child(this.author(c.author, t));
      el.child(div().flex_none().min_w(AGO).flex().justify_end().text_size(10.5).text_color(t.dim).child(git.ago(c.time)));
    }
    return el;
  }

  graph(t) {
    // A previous list can ask for its rows while a checkout jump loads a shorter history.
    // Its count, keys and lane geometry must all come from the same read.
    const commits = this.commits, rows = this.rows, pills = this.pills, n = commits.length, root = this.root, on = this.on;
    const pair = this.pair(), end = (sha) => (!pair ? null : sha === pair.from.sha ? "from" : sha === pair.to.sha ? "to" : null);
    if (!n) return div().flex_1().min_h(0).p(14).text_color(t.dim).child(this.error ?? (this.loading ? "Reading the repository…" : "No commits yet"));
    return v_flex().flex_1().min_h(0)
      // The wheel near the end reads the next page; the "Load more" row is there as well.
      .child(div().flex_1().min_h(0).relative()
        .on_scroll_wheel((_e, cx) => { if (this.nearEnd()) this.loadMore(cx); })
        // A row's click says which row, not which keys were held: the press does, and it
        // comes here first (a row stops nothing). Kept for the click that follows it.
        .on_mouse_down("left", (e) => { this.adding = this.adds(e.modifiers); })
        .child(v_virtual_list("git-panel", n, ROW, (i) => commits[i].sha, (range) => {
          const out = [], wide = this.wide();
          for (let i = range.start; i < Math.min(n, range.end); i++) {
            const c = commits[i];
            out.push(this.graphRow(c, rows[i], pills.get(c.sha) ?? [], t, end(c.sha), wide));
          }
          return out;
        }).track_scroll(this.scroll).size_full()
          .on_item_click((sha, cx) => {
            const adding = this.adding;
            this.adding = false;
            if (root !== this.root || on !== this.on || !this.index.has(sha) && sha !== WORK) return;
            if (sha === WORK) this.pick({ kind: "work" });
            else if (adding) this.compare(sha);
            else this.pick({ kind: "commit", sha });
            cx.notify();
          })
          .on_item_secondary_click((sha) => {
            if (root !== this.root || on !== this.on) return;
            if (sha === WORK) return this.menu({ kind: "work", staged: this.status.staged.length, unstaged: this.status.unstaged.length });
            const c = this.commits[this.index.get(sha)];
            if (c) {
              const branches = (pills.get(sha) ?? []).filter(branchPill).map((p) => p.name);
              // The commit selected, when it is another one: the menu offers to compare the two.
              const selected = this.sel?.kind === "commit" && this.sel.sha !== sha && this.index.has(this.sel.sha) ? this.sel.sha : null;
              this.menu({ kind: "commit", sha, subject: c.subject, branches, selected, run: this.hub?.runs?.[sha] ?? null });
            }
          }))
        .child(Scrollbar.vertical("git-panel").viewport_from_layout().absolute().inset_0()))
      .when(this.more, (el) => el.child(h_flex().id("git-more").flex_none().h(26).px(12).items_center().border_t(1).border_color(t.border).text_size(11.5).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.loadMore(cx))
        .child(this.paged === this.limit ? `${n} commits shown · Load more` : `${n} commits shown · Loading more…`)));
  }

  // A small button with an icon: `o.label` beside it, `o.spin` while it runs.
  button(t, id, icon, tip, act, o = {}) {
    const off = Boolean(o.off || this.busy);
    return h_flex().id(id).flex_none().h(24).px(o.label ? 6 : 5).gap(3).items_center().rounded(6).text_size(11).text_color(off ? t.dim : t.muted).tooltip(tip)
      .when(off, (e) => e.cursor_default()) // else the hand of the row it is in
      .when(!off, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      // A button in a row: the click is not the row's too.
      .on_click((_e, cx) => { cx.stop_propagation(); if (!off && this.settled()) act(cx); cx.notify(); })
      .child(o.spin ? svg(CHROME("spinner")).size(13).flex_none().spin(900) : svg(icon).size(13).flex_none())
      .when(Boolean(o.label), (e) => e.child(div().child(o.label)));
  }

  head(t) {
    const st = this.status, h = this.current(), to = this.pushTarget();
    const note = this.note;
    const name = this.root ? base(this.root) : "";
    const survey = this.surveys.get(this.folder()), repos = survey?.repos ?? [], many = Boolean(this.root) && repos.length > 1;
    const states = many ? this.states(survey) : {}, strip = many && repos.length <= STRIP_MOST;
    const branch = st.branch ?? (st.oid ? `detached at ${short(st.oid)}` : this.root ? "no commits yet" : "");
    const tab = (view, label) => div().id(`git-view-${view}`).px(9).h(22).flex().items_center().rounded(6).text_size(11.5).cursor_pointer()
      .when(this.view === view, (e) => e.bg(t.selected).text_color(t.foreground)).when(this.view !== view, (e) => e.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => { this.setView(view); cx.notify(); }).child(label);
    const bare = this.bare;
    return v_flex().flex_none().when(!bare, (e) => e.border_b(1).border_color(t.border))
      .child(h_flex().id("git-head").h(bare ? 32 : 42).px(14).gap(6).items_center()
        .on_mouse_down("right", () => this.menu({ kind: "repo", name }))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Git Panel"))
        .child(many
          ? h_flex().id("git-repo").flex_shrink(1).min_w(0).h(24).px(6).gap(3).items_center().rounded(6).text_size(11.5).text_color(t.muted).cursor_pointer().tooltip(`${repos.length} repositories here: choose which one to show`)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => this.menu({ kind: "repos", repos, base: survey.base, states }))
            .child(div().min_w(0).truncate().child(name)).child(svg(CHROME("chevron-down")).size(11).flex_none())
          : div().flex_shrink(1).min_w(0).truncate().text_size(11.5).text_color(t.dim).child(name))
        .child(div().flex_1())
        .when(Boolean(this.root), (e) => e
          .child(this.button(t, "git-fetch", ICON("fetch"), "Fetch every remote", (cx) => this.ask({ op: "fetch" }, cx), { spin: this.busy === "fetch" }))
          .child(this.button(t, "git-pull", ICON("down"), h?.upstream ? `Pull from ${h.upstream} (fast-forward only)` : "No upstream branch to pull from", (cx) => this.pull(cx),
            { off: !h?.upstream || h.gone, label: st.behind ? String(st.behind) : null, spin: this.busy === "pull" }))
          .child(this.button(t, "git-push", ICON("up"), to ? `Push to ${to.label}` : "No remote to push to", (cx) => this.push(cx),
            { off: !to, label: st.ahead ? String(st.ahead) : null, spin: this.busy === "push" }))))
      .when(strip, (e) => e.child(h_flex().flex_wrap().px(12).pb(6).gap(4).children(repos.map((r, i) => this.chip(t, r, i, states[r.root])))))
      .when(Boolean(this.root), (e) => e.child(h_flex().h(32).px(12).pb(6).gap(8).items_center()
        .child(h_flex().id("git-branch-picker-button").flex_1().min_w(0).h(24).px(4).gap(5).items_center().rounded(6)
          .text_size(12).text_color(t.muted).tooltip("Switch branch…").cursor_pointer()
          .hover((e) => e.bg(t.hover)).on_click(() => this.branches())
          .child(svg(CHROME("git-branch")).size(12).flex_none())
          .child(div().min_w(0).truncate().text_color(t.foreground).child(branch))
          .child(svg(CHROME("chevron-down")).size(10).flex_none())
          .when(Boolean(h?.gone), (x) => x.child(missingUpstreamBadge(t, h))))
        .child(h_flex().flex_none().p(2).gap(2).rounded(8).bg(t.raised).child(tab("graph", "Graph")).child(tab("refs", "Refs")))))
      .when(Boolean(this.state), (e) => e.child(div().px(14).py(5).text_size(11.5).bg(t.blocked + "22").text_color(t.foreground).child(`${this.state} in progress: finish or abort it in a terminal. Actions wait until then.`)))
      .when(Boolean(note), (e) => e.child(h_flex().id("git-note").px(14).py(5).gap(8).items_start().text_size(11.5)
        .text_color(note.error ? t.ansi1 : t.muted)
        .child(v_flex().flex_1().min_w(0).child(note.error ?? note.text ?? "")
          .when(Boolean(note.checkout), (x) => x.child(this.button(t, "git-note-checkout", ICON("open"), `Find an open terminal on ${note.checkout}`,
            (cx) => { if (this.note === note) this.ask({ op: "open-checkout", branch: note.checkout }, cx); }, { label: "Go to Open Checkout" })))
          .when(Boolean(note.refresh), (x) => x.child(this.button(t, "git-note-refresh", ICON("fetch"), "Reload this repository",
            (cx) => { if (this.note === note) { this.note = null; this.refresh(cx); } }, { label: "Refresh" })))
          .when(Boolean(note.writer && note.error), (x) => x.child(this.button(t, "git-note-writer", ICON("write"), "Choose commit-message writer",
            () => this.chooseWriter(), { label: "Choose writer…" }))))
        .when(Boolean(note.error), (x) => x.child(div().id("git-note-x").flex_none().cursor_pointer().text_color(t.dim).hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => { this.note = null; cx.notify(); }).child("✕")))));
  }

  // One of the folder's repositories in the strip: its name, a dot when it has changes, and
  // how far it is ahead of its upstream and behind it. A click shows it.
  chip(t, r, i, st) {
    const shown = r.root === this.root;
    const tip = [r.root, st?.branch ? `on ${st.branch}` : null, st ? (st.changes ? `${st.changes} changed` : "nothing to commit") : null].filter(Boolean).join(" · ");
    return h_flex().id(`git-chip-${i}`).flex_none().max_w(170).h(22).px(7).gap(4).items_center().rounded(6).text_size(11.5).cursor_pointer().tooltip(tip)
      .when(shown, (e) => e.bg(t.selected).text_color(t.foreground))
      .when(!shown, (e) => e.text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { if (!shown) { this.choose(r.root); this.refresh(cx); } cx.notify(); })
      .child(div().min_w(0).truncate().child(base(r.root)))
      .when(Boolean(st?.changes), (e) => e.child(div().flex_none().w(6).h(6).rounded(3).bg(t.blocked)))
      .when(Boolean(st?.ahead), (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`↑${st.ahead}`)))
      .when(Boolean(st?.behind), (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`↓${st.behind}`)));
  }

  // A heading of the Refs view: a line above every one but the first, then what the section
  // is and how many it has. A click folds it, but not while a filter holds every section open.
  section(t, s, first, filtering) {
    const count = s.count === s.total ? String(s.total) : `${s.count} of ${s.total}`;
    const head = h_flex().id(`git-sec-${s.name}`).h(ROW).pl(8).pr(2).gap(6).items_center().rounded(6).text_size(11).text_color(t.muted)
      .when(!filtering, (e) => e.cursor_pointer().hover((x) => x.text_color(t.foreground)).on_click((_e, cx) => { this.fold(s.name); cx.notify(); }))
      .child(svg(CHROME(s.open ? "chevron-down" : "chevron-right")).size(11).flex_none().text_color(t.dim))
      .child(div().flex_none().font_medium().child(s.label.toUpperCase()))
      // A remote's name as it is written: names differ by their case.
      .when(Boolean(s.title), (e) => e.child(div().flex_shrink(1).min_w(0).truncate().text_size(11.5).child(s.title)))
      .child(div().flex_none().text_color(t.dim).child(count))
      .child(div().flex_1());
    if (s.kind === "heads" && this.status.oid) {
      head.child(this.button(t, "git-new-branch", CHROME("plus"), "New branch from the current commit…", () => this.name({ what: "branch", at: this.status.oid, go: true })));
    }
    return v_flex().flex_none().when(!first, (e) => e.mt(6).pt(6).border_t(1).border_color(t.border)).child(head);
  }

  // One line of the Refs view: an icon, a name, what is said of it in a dimmer hand, and its
  // marks. `o.keep` stays while the pointer is on the row; `o.after` gives way to `o.acts()`,
  // the row's buttons. `flex_none()`: a row that clips its text has no least height, and
  // without it a long list was squeezed into the room there was, with nothing to scroll.
  line(t, id, o) {
    const hot = this.hot === id && Boolean(o.acts);
    return h_flex().id(id).flex_none().w_full().min_w(0).overflow_hidden().h(ROW).pl(27).pr(hot ? 2 : 8).gap(7).items_center().rounded(6).cursor_pointer()
      .when(Boolean(o.selected), (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((e, cx) => { (e.click_count > 1 && o.twice ? o.twice : o.click)?.(cx); cx.notify(); })
      .on_mouse_down("right", () => o.menu?.())
      .on_hover((hovered, cx) => { if (hovered) this.hot = id; else if (this.hot === id) this.hot = null; cx.notify(); })
      .child(svg(o.icon).size(12).flex_none().text_color(o.tint ?? t.dim))
      .child(div().flex_shrink(1).min_w(0).truncate().when(Boolean(o.strong), (e) => e.font_medium()).child(o.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(o.sub?.(hot) ?? ""))
      .children(o.keep ?? [])
      .children(hot ? o.acts() : o.after ?? []);
  }

  // A pull request's number, with the state of its checks.
  pr(t, pr) {
    return h_flex().flex_none().gap(3).items_center().text_size(10.5).text_color(pr.draft ? t.dim : t.muted)
      .when(Boolean(pr.failure), (el) => el.id(`ci-pr-${pr.number}`).cursor_pointer()
        .tooltip(pr.failure.id ? `Show ${this.words.step.toLowerCase()}` : "Open failed check")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.ask({ op: "failure", run: { ...pr.failure, url: pr.failure.url || pr.url } }, cx); }))
      .child(div().child(`${this.words.sign}${pr.number}`))
      .when(Boolean(pr.checks), (e) => e.child(div().w(6).h(6).rounded(3).bg(checkColor(t, pr.checks))));
  }

  // The Refs view's filter: it stays above the list, which scrolls under it.
  finder(t) {
    return h_flex().flex_none().px(12).pt(this.bare ? 0 : 8).pb(6)
      .child(h_flex().id("git-find").flex_1().min_w(0).h(28).pl(8).pr(2).gap(6).items_center().rounded(8).border_1().border_color(this.finding ? t.accent : t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg(CHROME("search")).size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).child(Input.new(this.find).w_full().text_size(12).text_color(t.foreground)))
        .when(Boolean(this.query), (e) => e.child(this.button(t, "git-find-clear", CHROME("x"), "Clear the filter", () => this.filter("")))));
  }

  // The dialog that names a new branch or tag (naming.js).
  name(n) {
    openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 214, props: { naming: { root: this.root, on: this.on, ...n } } });
  }

  refs(t) {
    const st = this.status, filtering = Boolean(this.query.trim());
    const list = sections(
      { heads: this.heads, remotes: this.remotes, remoteNames: this.remoteNames, tags: this.tags, stashes: this.stashes, branch: st.branch, head: st.oid, merged: this.merged },
      { query: this.query, folded: this.folded, all: this.all });
    const zoom = Number(settings()?.zoom) || 1, wide = (this.size?.width ?? 0) / zoom;
    const small = (text, color, tip) => { const el = div().flex_none().text_size(10.5).text_color(color ?? t.dim).child(text); return tip ? el.tooltip(tip) : el; };
    // The date in a column of its own width, as in the graph: the marks before it line up.
    const ago = (time) => div().flex_none().min_w(AGO).flex().justify_end().text_size(10.5).text_color(t.dim).child(git.ago(time));
    // What is said after a name is left out where only a few letters of it would fit: with the
    // row's marks, and with its buttons while the pointer is on it. Widths are guessed from
    // the number of letters: `marks` is the text of what follows, `kept` of what stays.
    const width = (texts) => texts.reduce((n, m) => n + m.length * 5.6 + 7, 0);
    const sub = (text, name, marks = [], kept = []) => (hot) => {
      const room = wide - 80 - name.length * 6.8 - width(kept) - (hot ? ACTS : AGO + width(marks));
      // A short one is said whole or not at all; of a long one, a good part or nothing.
      return text && room >= Math.min(100, text.length * 5.8 + 4) ? text : "";
    };
    const selected = (sha) => this.sel?.kind === "commit" && (this.sel.sha === sha || this.sel.other === sha);
    const more = (id, menu) => this.button(t, `${id}-more`, ICON("more"), "More actions", () => menu());
    const out = [];
    list.forEach((s, i) => {
      out.push(this.section(t, s, i === 0, filtering));
      for (const row of s.rows) {
        const id = `git-${row.key}`;
        if (s.kind === "heads") {
          const h = row.item, pr = this.pullOf(h), tip = [[`refs/heads/${h.name}`, h.sha]];
          const marks = [], after = [];
          const mark = (text, el) => { marks.push(text); after.push(el); };
          if (row.merged) mark("merged", small("merged", t.dim, `Its commits are all in ${st.branch ?? "the commit checked out"}`));
          if (h.gone) mark("Upstream missing", missingUpstreamBadge(t, h));
          else if (!h.upstream && !row.merged) mark("local", small("local", t.dim, "It has no upstream branch"));
          if (h.ahead) mark(`↑${h.ahead}`, small(`↑${h.ahead}`, t.muted));
          if (h.behind) mark(`↓${h.behind}`, small(`↓${h.behind}`, t.muted));
          after.push(ago(h.time));
          const menu = () => this.menu({ kind: "branch", ...h, pr: pr ?? null });
          const to = (cx) => this.ask({ op: "switch", branch: h.name, expect: { refs: tip } }, cx);
          out.push(this.line(t, id, {
            icon: CHROME(row.current ? "check" : "git-branch"), tint: row.current ? t.accent : null, name: h.name, strong: row.current, selected: selected(h.sha),
            sub: sub(h.subject, h.name, marks, pr ? [`${this.words.sign}${pr.number} `] : []), keep: pr ? [this.pr(t, pr)] : [], after,
            click: () => this.go(h.sha), twice: row.current ? null : to, menu,
            acts: () => [
              ...(row.current ? [] : [h.checkedOut
                ? this.button(t, `${id}-open`, ICON("open"), "Go to the checkout that has it open", (cx) => this.ask({ op: "open-checkout", branch: h.name }, cx), { label: "Go to" })
                : this.button(t, `${id}-switch`, CHROME("check"), `Switch to ${h.name}`, to, { label: "Switch" })]),
              more(id, menu)],
          }));
        } else if (s.kind === "remote") {
          const r = row.item;
          const menu = () => this.menu({ kind: "remote", name: r.name, sha: r.sha, remote: r.remote, short: r.branch, local: row.local });
          out.push(this.line(t, id, {
            icon: ICON("remote"), name: r.branch, selected: selected(r.sha), sub: sub(r.subject, r.branch), after: [ago(r.time)],
            click: () => this.go(r.sha), menu,
            acts: () => {
              // As the branch picker switches to one (`pickBranch()`): to the local branch that
              // tracks this very ref, or to a new one; a local branch of that name tracking
              // something else is said, not switched to. Checked against the tip that was shown.
              const ref = `refs/remotes/${r.name}`;
              const tracking = this.heads.find((h) => h.upstream === r.name && h.name === r.branch) ?? this.heads.find((h) => h.upstream === r.name);
              const to = (cx) => this.ask({ op: "pick-branch", row: { ...r, ref, remote: true }, expect: { branch: st.branch, refs: [[ref, r.sha]] } }, cx);
              // Its local branch is the one checked out: there is nowhere to switch to.
              return [...(tracking && tracking.name === st.branch ? [] : [this.button(t, `${id}-switch`, CHROME("check"), tracking ? `Switch to ${tracking.name}` : `Switch to it as ${r.branch}`, to, { label: "Switch" })]), more(id, menu)];
            },
          }));
        } else if (s.kind === "tags") {
          const tag = row.item, release = this.hub?.releases?.[tag.name];
          const after = [];
          if (release) after.push(small(release.draft ? "draft" : release.pre ? "pre-release" : release.upcoming ? "upcoming release" : release.latest ? "latest release" : "release", release.latest ? t.ansi2 : t.muted));
          after.push(ago(tag.time));
          const menu = () => this.menu({ kind: "tag", name: tag.name, sha: tag.sha, release: release ?? null });
          out.push(this.line(t, id, {
            icon: ICON("tag"), name: tag.name, selected: selected(tag.sha), after,
            click: () => this.go(tag.sha), menu,
            acts: () => [this.button(t, `${id}-show`, ICON("graph"), "Show in Graph", () => this.go(tag.sha, true)), more(id, menu)],
          }));
        } else {
          const x = row.item, same = { refs: [[x.ref, x.sha]] }, on = this.sel?.kind === "stash" && this.sel.sha === x.sha;
          const menu = () => this.menu({ kind: "stash", ref: x.ref, sha: x.sha, subject: x.subject });
          out.push(this.line(t, id, {
            icon: ICON("stash"), name: row.text || x.ref, selected: on, sub: sub(row.note, row.text || x.ref), after: [ago(x.time)],
            // Its files are in the lower half, which is there only for a stash: a second click
            // puts it away again.
            click: () => { if (on) this.unpick(); else { this.shifted = Date.now(); this.pick({ kind: "stash", sha: x.sha }); } },
            twice: () => {}, menu,
            acts: () => [this.button(t, `${id}-apply`, ICON("down"), "Apply, and keep the stash", (cx) => this.ask({ op: "stash-apply", ref: x.ref, expect: same }, cx), { label: "Apply" }), more(id, menu)],
          }));
        }
      }
      if (s.more) out.push(div().id(`git-all-${s.name}`).flex_none().h(24).pl(46).flex().items_center().text_size(11).text_color(t.dim).cursor_pointer().hover((x) => x.text_color(t.foreground))
        .on_click((_e, cx) => { this.all[s.name] = true; cx.notify(); }).child(`Show all ${s.count}`));
    });
    if (!list.length) out.push(div().flex_none().px(8).py(10).text_size(12).text_color(t.dim)
      .child(filtering ? `No branch, tag or stash matches “${this.query.trim()}”` : this.loading ? "Reading the repository…" : "No branches yet"));
    // The mouse's back button goes back to the graph.
    return v_flex().id("git-refs-view").flex_1().min_h(0)
      .on_mouse_down("back", (_e, cx) => { this.setView("graph"); cx.notify(); })
      .child(this.finder(t))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("git-refs").absolute().inset_0().overflow_y_scroll().px(6).pb(6).children(out))
        .child(Scrollbar.vertical("git-refs").absolute().inset_0()));
  }

  // One file of a list in the detail: its mark, its name, its folder, and how much changed.
  // `o.act` is a button shown while the pointer is on the row.
  // A view of its own, so the pointer over it draws it alone: all it shows and what its handlers hold is in `sig`
  // (the rest, the branch and what is picked, is what render() gives the rows' begin()).
  file(t, id, f, o) {
    const sig = `${this.hot === id}\n${f.path}\n${f.mark}\n${f.add}\n${f.del}\n${f.untracked}\n${o.act?.tip}`;
    return this.list ? this.list.row(id, sig, () => this.fileRow(t, id, f, o)) : this.fileRow(t, id, f, o);
  }

  fileRow(t, id, f, o) {
    const hot = this.hot === id, dir = parent(f.path);
    return h_flex().id(id).h(25).flex_none().px(8).gap(7).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { if (this.settled()) o.click(); cx.notify(); })
      .on_mouse_down("right", () => o.menu?.())
      .on_hover((hovered, cx) => { if (hovered) this.hot = id; else if (this.hot === id) this.hot = null; cx.notify(); })
      .child(div().w(10).flex_none().text_size(11).text_color(markColor(t, f.mark)).child(f.mark))
      .child(div().flex_none().max_w(190).truncate().child(base(f.path)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))
      .when(hot && Boolean(o.act), (e) => e.child(this.button(t, `${id}-act`, o.act.icon, o.act.tip, o.act.run)))
      .when(!(hot && o.act) && f.add > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
      .when(!(hot && o.act) && f.del > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
  }

  heading(t, label, after) {
    return h_flex().h(24).flex_none().px(8).gap(6).items_center().text_size(11).text_color(t.dim).child(div().flex_1().child(label.toUpperCase())).children(after ?? []);
  }

  writerButton(t, total) {
    const who = this.writing?.who ?? write.writer(this.writer, this.writerTools);
    this.displayedWriter = this.checkingWriters ? null : who?.id;
    const problem = this.writing ? null : this.writerProblem(who);
    const label = this.checkingWriters && !this.writing ? "Checking writers…" : who?.label ?? "Set up writer…";
    const tip = this.writing ? `${who.label} is writing…` : problem ?? `Send the diff to ${who.label}. Right-click to choose who writes`;
    return h_flex().min_w(0).items_center()
      .child(h_flex().id("git-write").min_w(0).h(24).px(5).gap(4).items_center().rounded(6).text_size(11.5)
        .text_color(this.writing ? t.accent : total ? t.muted : t.dim).tooltip(tip)
        .when(Boolean(total) && !this.writing && !this.checkingWriters, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => { cx.stop_propagation(); this.generate(cx); cx.notify(); })
        .on_mouse_down("right", () => this.chooseWriter())
        .child(this.writing ? svg(CHROME("spinner")).size(13).spin(900) : svg(ICON("write")).size(13).flex_none())
        .when(Boolean(who), (e) => e.child(svg(who.tool === "copilot" ? "icons/copilot.svg" : ICON(who.tool)).size(11).flex_none()
          .when(who.tool === "claude", (icon) => icon.text_color(CLAUDE))))
        .child(div().min_w(0).truncate().child(label)))
      .child(this.button(t, "git-choose-writer", CHROME("chevron-down"), "Choose commit-message writer", () => this.chooseWriter()));
  }

  work(t) {
    const st = this.status, here = { branch: st.branch };
    const total = st.staged.length + st.unstaged.length;
    const count = st.staged.length || st.unstaged.length;
    const commitLabel = st.staged.length ? `Commit ${count} file${count === 1 ? "" : "s"}` : count ? `Commit all (${count})` : "Commit";
    const enabled = Boolean(this.message.trim() && total && !this.busy && !this.state);
    // Just committed, with no new message typed: the button pushes. Only once the graph shows
    // the commit (the push checks the branch is still on what was read).
    const to = this.pushTarget(), h = this.current();
    const offering = Boolean(this.offer && !this.message.trim() && to && h && h.sha === st.oid && (st.ahead > 0 || to.track) && !this.state);
    const pushable = offering && !this.busy;
    const rows = [];
    const list = (group, files) => files.slice(0, FILES).map((f, i) => this.file(t, `git-w-${group}-${i}`, { ...f, ...(this.stats[group][f.path] ?? {}) }, {
      click: () => this.show(f.path, group),
      // As the lists are now: the row may have been drawn before another one changed.
      menu: () => this.menu({ kind: "file", path: f.path, mark: f.mark, staged: group === "staged", work: true, both: this.status.staged.some((x) => x.path === f.path) && this.status.unstaged.some((x) => x.path === f.path) }),
      act: f.mark === "!" ? null : group === "staged"
        ? { icon: CHROME("minus"), tip: "Unstage", run: (cx) => this.ask({ op: "unstage", paths: [f.path], expect: here }, cx) }
        : { icon: CHROME("plus"), tip: "Stage", run: (cx) => this.ask({ op: "stage", paths: [f.path], expect: here }, cx) },
    }));
    const more = (files) => (files.length > FILES ? [div().px(8).h(22).text_size(11).text_color(t.dim).child(`and ${files.length - FILES} more`)] : []);
    if (st.staged.length) {
      rows.push(this.heading(t, `Staged · ${st.staged.length}`, [this.button(t, "git-unstage-all", CHROME("minus"), "Unstage all", (cx) => this.ask({ op: "unstage", expect: here }, cx))]));
      rows.push(...list("staged", st.staged), ...more(st.staged));
    }
    if (st.unstaged.length) {
      rows.push(this.heading(t, `${st.staged.length ? "Not staged" : "Changes"} · ${st.unstaged.length}`, [
        this.button(t, "git-stash-all", ICON("stash"), "Stash all", (cx) => this.ask({ op: "stash", expect: here }, cx)),
        this.button(t, "git-stage-all", CHROME("plus"), "Stage all", (cx) => this.ask({ op: "stage", expect: here }, cx)),
      ]));
      rows.push(...list("unstaged", st.unstaged), ...more(st.unstaged));
    }
    if (!total) rows.push(div().px(8).py(10).text_size(12).text_color(t.dim).child("Committed. Nothing else to commit."));
    return v_flex().size_full().min_h(0)
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("git-work").absolute().inset_0().overflow_y_scroll().p(6).children(rows))
        .child(Scrollbar.vertical("git-work").absolute().inset_0()))
      .when(Boolean(this.drafts.get(this.draftKey)?.suggestion), el => el.child(
        h_flex().px(10).pt(4).child(this.button(t, "git-use-generated", ICON("write"), "Replace the draft with the generated message",
          () => this.useGenerated(), { label: "Use generated message" }))))
      .child(v_flex().flex_none().px(10).pt(10).border_t(1).border_color(t.border)
        .child(h_flex().id("git-message").min_w(0).min_h(32).px(10).py(6).items_start().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          // Cmd+Enter (Ctrl+Enter on Windows and Linux), should the field pass it on instead of saying "submit".
          .on_key_down((e, cx) => { if (e.key === "enter" && (app()?.platform === "macos" ? e.modifiers?.platform : e.modifiers?.control)) { this.commit(cx); cx.stop_propagation(); cx.notify(); } })
          .child(div().flex_1().min_w(0).child(Textarea.new(this.input).w_full().text_size(12).text_color(t.foreground)))))
      .child(h_flex().flex_none().px(10).py(8).gap(6).items_center().justify_between()
        .child(this.writerButton(t, total))
        .child(offering
          ? h_flex().id("git-offer-push").h(32).px(12).gap(5).flex_none().items_center().rounded(8).bg(pushable ? t.solid : t.raised).text_color(pushable ? t.solid_foreground : t.dim).text_size(12)
            .tooltip(`Push to ${to.label}`)
            .when(pushable, (e) => e.cursor_pointer()).on_click((_e, cx) => { if (pushable) this.push(cx); cx.notify(); })
            .child(this.busy === "push" ? "Pushing…" : st.ahead ? `Push ↑${st.ahead}` : "Push")
          : div().id("git-commit").h(32).px(12).flex().flex_none().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12)
            .tooltip("Commit (Cmd+Enter in the message)")
            .when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => { this.commit(cx); cx.notify(); })
            .child(this.busy === "commit" ? "Committing…" : commitLabel)));
  }

  // The files of a commit or a stash, under what is said about it.
  changed(t, sha, top) {
    const d = this.details.get(sha);
    const files = d?.files ?? [];
    const rows = files.slice(0, FILES).map((f, i) => this.file(t, `git-c-${i}`, f, {
      click: () => this.show(f.path, f.untracked ? "untracked" : null),
      menu: () => this.menu({ kind: "file", path: f.path, mark: f.mark, staged: false, work: false }),
    }));
    if (files.length > FILES) rows.push(div().px(8).h(22).text_size(11).text_color(t.dim).child(`and ${files.length - FILES} more`));
    const add = files.reduce((n, f) => n + (f.add || 0), 0), del = files.reduce((n, f) => n + (f.del || 0), 0);
    return div().size_full().relative()
      .child(v_flex().id("git-changed").absolute().inset_0().overflow_y_scroll().p(6)
        .child(top(d))
        .child(this.heading(t, d?.loading || !d ? "Reading…" : d.error ? "Could not be read" : `${files.length} file${files.length === 1 ? "" : "s"}`,
          [div().text_color(t.ansi2).child(add ? `+${add}` : ""), div().text_color(t.ansi1).child(del ? `−${del}` : "")]))
        .children(rows))
      .child(Scrollbar.vertical("git-changed").absolute().inset_0());
  }

  detail(t) {
    const s = this.sel;
    if (!s) return div().p(14).text_size(12).text_color(t.dim).child(this.root ? "Select a commit to see what it changed" : "");
    if (s.kind === "work") return this.work(t);
    if (s.kind === "stash") {
      const stash = this.stashes.find((x) => x.sha === s.sha);
      if (!stash) return div();
      const same = { refs: [[stash.ref, stash.sha]] };
      // In the Refs view the lower half is there for the stash only, so it can be put away.
      const put = this.view === "refs";
      return this.changed(t, s.sha, () => v_flex().px(8).pt(4).pb(6).gap(6)
        .child(h_flex().gap(6).items_start()
          .child(div().flex_1().min_w(0).text_color(t.foreground).child(stash.subject || stash.ref))
          .when(put, (e) => e.child(this.button(t, "git-stash-close", CHROME("x"), "Close", () => this.unpick()))))
        .child(h_flex().gap(4).items_center().text_size(11).text_color(t.dim)
          .child(div().flex_1().child(`${stash.ref} · ${git.when(stash.time)}`))
          .child(this.button(t, "git-stash-apply", ICON("down"), "Apply, and keep the stash", (cx) => this.ask({ op: "stash-apply", ref: stash.ref, expect: same }, cx), { label: "Apply" }))
          .child(this.button(t, "git-stash-pop", ICON("down"), "Apply, and drop the stash", (cx) => this.ask({ op: "stash-pop", ref: stash.ref, expect: same }, cx), { label: "Pop" }))));
    }
    const pair = this.pair();
    if (pair) return this.changed(t, `${pair.from.sha}..${pair.to.sha}`, (d) => this.compared(t, pair, d));
    const c = this.commits[this.index.get(s.sha)];
    if (!c) return div();
    const runInfo = this.hub?.runs?.[c.sha];
    return this.changed(t, c.sha, (d) => {
      const body = (d?.body ?? c.subject).split("\n"), rest = unwrap(body.slice(1).join("\n").trim());
      return v_flex().px(8).pt(4).pb(6).gap(5)
        .child(div().text_color(t.foreground).font_medium().child(body[0] || c.subject))
        .when(Boolean(rest), (e) => e.child(div().text_size(12).text_color(t.muted).child(rest.length > 1200 ? `${rest.slice(0, 1200)}…` : rest)))
        .child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child(`${c.author} · ${git.when(c.time)}`))
          .when(Boolean(runInfo), (e) => e.child(h_flex().id("git-run").flex_none().gap(4).items_center().cursor_pointer().hover((x) => x.text_color(t.foreground)).tooltip(`${runInfo?.name} · ${runInfo?.state === "fail" ? `Show ${this.words.step.toLowerCase()}` : `Open ${this.words.run.toLowerCase()}`}`)
            .on_click((_e, cx) => this.ask(runInfo.state === "fail" ? { op: "failure", run: runInfo } : { op: "url", url: runInfo.url }, cx))
            .child(div().w(6).h(6).rounded(3).bg(checkColor(t, runInfo?.state)))
            .child(div().child(runInfo?.state === "fail" ? "failed" : ["running", "waiting"].includes(runInfo?.state) ? runInfo.state : "passed"))))
          .child(h_flex().id("git-sha").flex_none().gap(3).items_center().cursor_pointer().hover((x) => x.text_color(t.foreground)).tooltip("Copy the commit ID")
            .on_click((_e, cx) => this.ask({ op: "copy", text: c.sha }, cx))
            .child(div().font_family(settings().font_family ?? "JetBrains Mono").child(short(c.sha)))
            .child(svg(ICON("copy")).size(10))));
    });
  }

  // Above the files two commits differ by: the two of them, the older one first. A click on
  // one scrolls the graph to its row. `d`: what was read of them.
  compared(t, pair, d) {
    const mono = settings().font_family ?? "JetBrains Mono";
    const end = (label, c) => h_flex().id(`git-end-${label}`).h(20).mx(-4).px(4).gap(6).items_center().rounded(5).text_size(11.5).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip("Show in the graph")
      .on_click((_e, cx) => { this.reveal(c.sha); cx.notify(); })
      .child(div().flex_none().w(28).text_size(10).text_color(t.accent).child(label))
      .child(div().flex_none().text_size(11).text_color(t.dim).font_family(mono).child(short(c.sha)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(c.subject))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(git.ago(c.time)));
    return v_flex().px(8).pt(4).pb(6).gap(5)
      .child(div().text_color(t.foreground).font_medium().child("Changes between two commits"))
      .child(v_flex().gap(1).child(end("from", pair.from)).child(end("to", pair.to)))
      // Not one after the other: the diff is of one commit's files with the other's.
      .when(Boolean(d?.apart), (e) => e.child(div().text_size(11).text_color(t.muted)
        .child("Separate lines of history: what only the first commit has shows as removed.")));
  }

  // The lower half's height, from `split`: before it was ever dragged, 42% of the panel
  // between 170 and 460 px, as it always was.
  lower(tall) {
    const want = this.split === null ? Math.max(170, Math.min(460, tall * SPLIT)) : tall * this.split;
    return Math.round(Math.max(SPLIT_LEAST, Math.min(tall - SPLIT_LEAST - 80, want)));
  }

  // The line between the graph and the lower half: dragged, it moves; a double-click puts it
  // back where it was at first. It reaches 3 px above the line, over the graph's last row.
  splitter(t, lower) {
    return div().id("git-split").absolute().left(0).right(0).top(-4).h(7).cursor_row_resize()
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        if (e.click_count > 1) { this.split = null; this.remember("split", ""); this.dragging = null; cx.notify(); return; }
        // The next frame draws the window's observers: the drag follows the pointer from there.
        this.dragging = { y: e.position.y, from: lower };
        cx.notify();
      });
  }

  // The pointer moved with the line held. Positions come in the window's pixels.
  drag(m, zoom, tall, cx) {
    const d = this.dragging;
    if (!d) return;
    // Its release went outside the window and was never seen.
    if (m.pressed_button !== "left") { this.drop(cx); return; }
    // Kept inside lower()'s limits, so dragging back past one moves the line at once.
    const to = Math.max(SPLIT_LEAST, Math.min(tall - SPLIT_LEAST - 80, d.from + (d.y - m.position.y) / zoom));
    this.split = to / tall;
    cx.notify();
  }

  drop(cx) {
    if (!this.dragging) return;
    this.dragging = null;
    if (this.split !== null) this.remember("split", String(this.split));
    cx.notify();
  }

  render(cx) {
    if (this.other) return this.other.render(cx);
    for (const [name, value] of Object.entries(this.pending)) localStorage.setItem(name, value);
    this.pending = {};
    const shown = this.shows();
    if (shown && this.key() !== this.context) this.after(cx, async (cx) => { if (this.key() !== this.context) this.refresh(cx); });
    const index = shown && shared("git-panel.index-changed");
    if (index && index.at !== this.indexChange && index.root === this.root && (index.on ?? null) === this.on) {
      this.indexChange = index.at;
      this.after(cx, async (cx) => { this.stale = true; this.refresh(cx); });
    }
    // A menu or a dialog left something to do. Taken in a task: only one copy gets it.
    if (ops.waiting()) this.after(cx, async (cx) => {
      const r = ops.take((r) => r.root === this.root && (r.on ?? null) === (this.on ?? null));
      if (r) { await this.act(r, cx); cx.notify(); }
    });
    const t = theme();
    const pair = this.pair();
    // What every file row is drawn from, or acts on: when it changes, all are drawn again.
    this.list?.begin(`${this.root}\n${this.on}\n${this.status?.branch}\n${this.status?.oid}\n${this.view}\n${this.sel?.kind}\n${this.sel?.sha}\n${pair?.from.sha}\n${pair?.to.sha}\n${Object.values(t).join()}`);
    // The size comes in the window's pixels: at a zoom, more of them than the panel's own.
    const zoom = Number(settings()?.zoom) || 1, tall = (this.size?.height ?? 700) / zoom;
    const lower = this.lower(tall);
    // Bare in the sheet, as Herdr's own Changes: no frame of its own, a 32 px header with no
    // line. A window (`props().overlay`, a pinned folder) is never in the sheet; `props().bare`
    // says so outright.
    const p = props(), bare = this.bare = p?.bare === true || (!p?.overlay && !this.pin && inSheet());
    const el = v_flex().id("git-panel").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .when(!bare, (e) => e.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
        // In the filter, Escape empties it, and with nothing in it gives the keyboard back.
        else if (e.key === "escape" && this.finding) {
          if (this.query) this.filter(""); else { this.finding = false; this.handle.focus(); }
          cx.stop_propagation(); cx.notify();
        }
      })
      .when(Boolean(this.dragging), (e) => e
        .on_window_mouse_move((m, cx) => this.drag(m, zoom, tall, cx))
        .on_window_mouse_up("left", (_m, cx) => this.drop(cx)))
      .child(this.head(t));
    if (!this.root) el.child(div().p(14).text_color(t.dim).child(this.error ?? (this.loading ? "Reading the repository…" : "No folder")));
    else el
      .child(this.view === "refs" ? this.refs(t) : this.graph(t))
      // Under the Refs list only for a stash, whose files the list can't show: a branch's
      // row says what its commit is, and the list has the panel's height for itself.
      .when(this.view !== "refs" || this.sel?.kind === "stash", (e) => e
        .child(div().flex_none().relative().h(lower).border_t(1).border_color(this.dragging ? t.accent : t.border)
          .child(this.list ? this.list.guard(() => this.detail(t)) : this.detail(t))
          .child(this.splitter(t, lower))));
    this.list?.end();
    const tasks = this.tasks;
    this.tasks = [];
    for (const body of tasks) this.after(cx, body);
    return el;
  }
}
