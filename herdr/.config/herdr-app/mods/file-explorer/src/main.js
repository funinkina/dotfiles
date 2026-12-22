// A lazy file browser for the focused pane's folder. A click on a file opens it in a tab of its
// own (the `repo-changes` mod): its diff, or its text. The file of the tab in front is
// highlighted, or the closed folder it is in.
// A changed file has its line counts, and a deleted one stays listed.
// Each entry has its file type's icon; what its repository ignores is faded, and a folder with
// changes inside has a dot. Right-click an entry for its diff or external apps, to rename it,
// duplicate it, move it to the Trash or make a new file or folder by it (menu.js). Right-click
// the header or the room under the list for the project and the folder shown.
// Drag an entry onto a folder, or under the list for the top folder, to move it, or onto a
// terminal to paste its path there: its name follows the pointer (Herdr's own file drag).
// Cmd-click (Ctrl-click off macOS) and Shift-click select several rows (selection.js), and so do
// Shift+↑/↓: a drag, the menu and the delete key then take all of them.
// Files dropped from Finder, pasted from the clipboard or picked (the menu's "Add Files…") are
// copied in.
// The key command `file-explorer.undo` takes back the last move, rename or Trash (all the items
// of one, when there were several); `file-explorer.copy-path` and
// `file-explorer.copy-relative-path` copy the selected rows' paths; `file-explorer.delete` moves
// them to the Trash, or where there is none, asks and deletes them for good.
// Modified from Herdr's `files` mod (version 0.1.16, Apache-2.0): see NOTICE at the repository root.
import { Rows } from "./rows.js";
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, pickFiles, theme, settings, window, props, layout, openOverlay, notify, nextCommand, keys, checking, run, shared, setShared } from "herdr";
import Menu, { any } from "./menu.js";
import Naming from "./naming.js";
import Confirm, { askToDelete } from "./confirm.js";
import { toggle, range, ordered, prune, outermost, landing, plan, steps, undoOf, names } from "./selection.js";
import { fileIcon, folderIcon } from "./icons.js";
import * as ops from "./ops.js";
import { formatShortcut } from "./shortcut.js";
import { sh } from "./sh.js";
import { openFile } from "../../repo-changes/open.js";

const MOD = "file-explorer";
// The mod that shows a file, one tab each.
const EDITOR = "repo-changes";
const CLEAR = "#00000000";
// How far the pointer goes from where it was pressed before the press is a drag, in window
// pixels: where Herdr's own drag begins too.
const DRAG_FROM = 2;
// The header's height with its border: under it, the pointer is over the list. Bare (in the
// sheet, as Herdr 0.1.19 draws its own Files there) it is 32 and has no border.
const HEAD = 43, BARE_HEAD = 32;
// How long the last change can be taken back. The key for it works wherever the keyboard is,
// so one pressed by habit, long after, must find nothing.
const UNDO_FOR = 5 * 60000;
const NONE = new Set();

// Herdr 0.1.21 uses AppKit and the Windows system setting for click counts.
// Both its Linux backends use 400 ms. The mod API exposes the count alone.
async function doubleClickMs(platform) {
  if (platform === "linux") return 400;
  const result = await (platform === "macos"
    ? exec("/usr/bin/osascript", ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); Math.ceil($.NSEvent.doubleClickInterval * 1000)'], { timeout: 2000 })
    : exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SystemInformation]::DoubleClickTime"], { timeout: 2000 })
  ).catch(() => null);
  const ms = Number(result?.stdout);
  return result?.code === 0 && Number.isFinite(ms) && ms > 0 ? ms : 1000;
}

// Whether this mod's block in the layout is inside the `sheet`, where Herdr 0.1.19 draws its own
// Files bare (`props: { bare: true }`). This one takes no new props: views with the same props
// share `localStorage`. One walk of the layout a draw, and only from `render()`.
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

// What a folder shows for the changes inside it: the one kind they all are, a conflict if there
// is one, else "M".
const mix = (a, b) => (!a || a === b ? b : a === "U" || b === "U" ? "U" : "M");
const markColor = (t, mark) => (mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked);

// What went wrong, as a toast's title.
function failed(r) {
  if (r.op === "clip") return "Couldn't copy it to the clipboard";
  if (r.op === "trash") return `Couldn't move it to the ${ops.trashName()}`;
  if (r.op === "copy") return "Couldn't duplicate it";
  if (r.op === "make") return `Couldn't create the ${r.dir ? "folder" : "file"}`;
  if (r.op === "restore") return "Couldn't put it back";
  if (r.op === "delete") return r.paths?.length > 1 ? "Couldn't delete them" : "Couldn't delete it";
  const what = ops.parent(r.from) === ops.parent(r.to) ? "rename" : "move";
  return r.undo ? `Couldn't undo the ${what}` : `Couldn't ${what} it`;
}

// The same for `k` of the `n` items of a batch (selection.js `steps()`), `r` one of those missed.
function failedMany(r, k, n) {
  const of = `${k} of ${n} items`;
  if (r.op === "trash") return `Couldn't move ${of} to the ${ops.trashName()}`;
  if (r.op === "restore") return `Couldn't put ${of} back`;
  return r.undo ? `Couldn't move ${of} back` : `Couldn't move ${of}`;
}

// The secondary modifier of a click: Cmd on macOS, Ctrl elsewhere (as GPUI's `secondary`).
const secondary = (m) => Boolean(window()?.platform === "macos" ? m?.platform : m?.control);

// The request that takes `r` back, once it has been done (`done`: what ops.perform said), or null.
function reverse(r, done) {
  if (r.undo) return null;
  if (r.op === "move") return { op: "move", root: r.root, on: r.on, from: r.to, to: r.from, undo: true };
  if (r.op === "trash" && done.trashed) return { op: "restore", root: r.root, on: r.on, trashed: done.trashed, to: r.from, undo: true };
  return null;
}

// The key bound to an action, when there is one, as Herdr's own labels write it
// ("cmd-z": "⌘Z" on a Mac, "Super Z" elsewhere).
function keyOf(action) {
  const bound = keys().find(k => k.action === action && !k.keys.includes(" "));
  return bound ? formatShortcut(bound.keys, window()?.platform === "macos") : null;
}
// The key bound to undo: said after a drop.
const undoKey = () => keyOf(`${MOD}.undo`);

// A mod pane (the editor) is in no folder: while one has the focus, the panel goes on showing
// the folder of the terminal that had it before, in that tab. With nothing held (a reload of
// the mod empties `held`, and a tab can come back with its mod pane focused) it is the tab's
// first terminal's, else the space's first terminal's. The space's `folder` is the last
// resort: it is where the space was made, often another project.
const held = new Map();
function terminalFolder(space, tab) {
  const all = panes().filter(p => p.terminal && p.cwd), tabs = new Set((space?.tabs ?? []).map(t => t.id));
  return (all.find(p => p.tab === tab) ?? all.find(p => tabs.has(p.tab)))?.cwd ?? null;
}
function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const before = pane?.mod && (held.get(pane.tab) ?? held.get(space?.id));
  if (before) return before;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const at = { cwd: pane?.cwd || f?.cwd || terminalFolder(space, pane?.tab ?? f?.tab) || space?.folder, on, space: space?.id };
  if (pane && !pane.mod) held.set(pane.tab, at).set(space?.id, at);
  return at;
}
const key = () => JSON.stringify(location());
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const script = `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
      & { param($p)
        @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object {
          $dir = $_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))
          @{ name=$_.Name; dir=$dir; gitMarker=($dir -and (Test-Path -LiteralPath (Join-Path $_.FullName '.git'))) }
        }) | ConvertTo-Json -Compress
      } '${path.replace(/['‘’‚‛]/g, "$&$&")}'`;
    const r = await exec("powershell", ["-NoProfile", "-Command", script], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = `n=0
    for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do
      [ -e "$p" ] || [ -L "$p" ] || continue
      name=\${p##*/}
      [ "$name" = .git ] && continue
      kind=f
      if [ -d "$p" ]; then
        kind=d
        if [ -d "$p/.git" ] || [ -f "$p/.git" ]; then kind=g; fi
      fi
      printf "%s\\0%s\\0" "$kind" "$name"
      n=$((n+1)); [ "$n" -gt 500 ] && break
    done
    test -d "$1"`;
  let r;
  try { r = await sh(["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] !== "f", gitMarker: fields[i] === "g" });
  return out;
}

async function gitRoot(cwd, on, atRoot = false) {
  const args = ["rev-parse", "--show-toplevel"];
  if (atRoot) args.push("--show-prefix");
  const r = await exec("git", args, { cwd, on }).catch(() => null);
  if (r?.code !== 0) return null;
  // Check for an empty prefix: a directory with a stray .git can resolve to its parent repo.
  const end = atRoot ? /\r?\n\r?\n$/ : /\r?\n$/;
  return end.test(r.stdout) ? r.stdout.replace(end, "") : null;
}

// One git scan of a repository at a time, shared by every copy of this panel (as Herdr's own
// Files and Changes share theirs, from 0.1.18). A scan that took long is reused for longer: a
// folder watch waits until `watchAt`, a poll until `pollAt`. While the window isn't active none
// starts, unless `allowInactive`.
// The key is this mod's own: its scan lists what git ignores too (`--ignored=matching`), which
// Herdr's (`herdr.repoStatus.v2`) doesn't. Made once, and found again after a reload.
const scans = globalThis[Symbol.for("file-explorer.repoStatus.v1")] ??= new Map();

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
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would see it.
          // An ignored folder is listed alone ("!! node_modules/"), not file by file.
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignored=matching"], { cwd: root, on });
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

// Lines added and deleted in each changed file of a repository, by its path there.
async function lineCounts(root, on, status) {
  const entries = status?.code === 0 ? status.stdout.split("\0").filter(e => e && !e.startsWith("!!")) : [], lines = new Map();
  if (entries.some(e => !e.startsWith("??"))) {
    const diff = against => exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "diff", against, "--numstat", "-z", "--no-renames"], { cwd: root, on });
    let r = await diff("HEAD");
    if (r.code !== 0) r = await diff("--cached"); // no commit yet
    for (const entry of r.stdout.split("\0")) {
      const [add, del, ...path] = entry.split("\t");
      if (path.length) lines.set(path.join("\t"), { add: Number(add) || 0, del: Number(del) || 0 });
    }
  }
  // git counts no lines in untracked files.
  // shortcut: one over 1 MB shows no count, so a big log isn't read on every refresh.
  const fresh = entries.filter(e => e.startsWith("??") && !e.endsWith("/")).slice(0, 1000).map(e => `./${e.slice(3)}`);
  if (fresh.length) {
    const r = await sh(["-c", `find "$@" -type f -size -2048 -exec grep -cI '' /dev/null {} +`, "sh", ...fresh], { cwd: root, on });
    for (const line of r.stdout.split("\n")) {
      const at = line.lastIndexOf(":");
      if (line.startsWith("./")) lines.set(line.slice(2, at), { add: Number(line.slice(at + 1)), del: 0 });
    }
  }
  return lines;
}

function gitMarks(status, root, checkout = root, lines = new Map()) {
  const marks = {}, changed = {}, ignored = new Set();
  let marked = 0, rootMark;
  if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean)) {
    const xy = entry.slice(0, 2), relative = entry.slice(3), path = ops.under(root, relative);
    if (xy === "!!") { if (ignored.size < TOTAL) ignored.add(path.replace(/\/$/, "")); }
    else if (marked++ < TOTAL) {
      const mark = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
      marks[path] = { mark, path: relative, group: xy[1] === " " ? "staged" : "unstaged", ...lines.get(relative) };
      rootMark = mix(rootMark, mark);
      for (let dir = ops.parent(path); dir.length > root.length; dir = ops.parent(dir)) changed[dir] = mix(changed[dir], mark);
    }
  }
  return { root, checkout, marks, changed, ignored, rootMark };
}

const EMPTY_GIT = gitMarks(null);
// A number for an object, the same while it is the same object.
const IDS = new WeakMap();
let ids = 0;
// What a git status says of each folder's own entries, by folder: a folder's rows change only with these.
const BY_DIR = new WeakMap();
function byDir(git) {
  let map = BY_DIR.get(git);
  if (map) return map;
  BY_DIR.set(git, map = new Map());
  const note = (path, what) => { const dir = ops.parent(path); map.set(dir, `${map.get(dir) ?? ""}\n${path}${what}`); };
  for (const path in git.marks) { const m = git.marks[path]; note(path, `:${m.mark}:${m.add}:${m.del}:${m.path}:${m.group}`); }
  for (const path in git.changed) note(path, `/${git.changed[path]}`);
  for (const path of git.ignored) note(path, "!");
  return map;
}
const idOf = o => { if (!o) return 0; let id = IDS.get(o); if (!id) IDS.set(o, id = ++ids); return id; };

export default class Files extends View {
  init(_props, cx) {
    // Opened by itself as a popup or a dialog: the menu, the name prompt, the delete question.
    const p = props();
    const Other = p?.menu ? Menu : p?.naming ? Naming : p?.confirm ? Confirm : null;
    if (Other) {
      this.other = new Other();
      this.other.init(cx);
      return;
    }
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.tree = [];
    this.cursor = null;
    this.kept = new Map(); // folder -> { stamp, paths, parts, kids }: its rows as last gone through
    this.pass = 0; // counts the drawings
    this.edits = 0; // counts the changes made inside a folder's list (the list itself stays the same one)
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set();
    this.git = EMPTY_GIT;
    this.nestedGit = new Map(); // status for expanded checkouts, by their tree path
    this.inIgnored = false; // the folder shown is itself inside an ignored one
    this.top = null; // the repo's top folder, null outside a repo
    // The entry pressed: { path, name, dir, x, y } (where, in the window). Once the pointer has
    // left that spot it is `moving`; `out`: the pointer is outside the panel now (follow()).
    this.drag = null;
    this.over = null; // where it would land: { dir } (a folder's path, "" for the top), null: nowhere
    this.last = null; // the request that takes back the last move, rename or Trash (a batch, after several), or null
    this.lastAt = 0; // when it was done
    this.turn = 0; // counts the changes begun, so that one ending late doesn't speak for the last
    // The rows selected with Cmd/Ctrl-click, Shift-click or Shift+↑/↓ (paths, as `this.tree`),
    // and where a range begins. Empty: the keyboard's row (`cursor`) is the one acted on.
    this.selection = new Set();
    this.anchor = null;
    this.refresh(cx);
    // Background work: not in a check, which would leave the timer and the loop stranded.
    if (checking()) return;
    this.list = new Rows(cx);
    cx.timer.every(500, cx => {
      const requested = !p?.overlay && shared("file-explorer.folder")?.request;
      if (requested && key() !== this.context?.key) this.refresh(cx);
      else this.refreshIfDue(cx);
      if (requested) this.publishFolder();
    });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "undo") this.undo(cx);
        if (command === "focus") { this.handle.focus(); cx.notify(); }
        if (command === "reveal") this.reveal(cx);
        if (command === "copy-path" || command === "copy-relative-path") this.copySelected(cx, command === "copy-relative-path");
        if (command === "delete") this.removeSelected(cx);
      }
    });
  }

  // Refreshes when it is time to: the window came back to the front after something changed,
  // the folder changed and the last scan's wait is over, or the poll is due. Never while the
  // window isn't active, or while a load runs.
  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  // Watches the folder shown (here only), for as long as it is shown: the watch is the
  // context's, and cancelled when another folder is shown.
  watchRoot(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          // A cancelled watch answers with nothing.
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const cwd = path ? ops.under(root, path) : root;
    let entries = [];
    try { entries = await directory(cwd, on); }
    catch (e) { if (!path) throw e; } // an open folder that went away
    for (const entry of entries) {
      if (!entry.gitMarker) continue;
      if (!this.current(context) || (path && !this.folders.has(path))) return;
      entry.repo = await gitRoot(ops.under(cwd, entry.name), on, true);
    }
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
    this.listDeleted();
  }

  // Puts the files git says are deleted, and their folders, in the lists read from disk.
  listDeleted() {
    for (const [dir, list] of this.entries) this.entries.set(dir, list.filter(e => !e.gone));
    const added = new Set(), top = ops.under(this.root, "");
    for (const { marks } of [this.git, ...this.nestedGit.values()]) for (const [file, { mark }] of Object.entries(marks)) {
      if (mark !== "D" || !file.startsWith(top)) continue;
      for (let path = file.slice(top.length), dir = false; path; path = ops.parent(path), dir = true) {
        const list = this.entries.get(ops.parent(path));
        if (!list || list.some(e => e.name === ops.base(path))) continue;
        list.push({ name: ops.base(path), dir, gone: true });
        added.add(list);
      }
    }
    for (const list of added) list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
  }

  // A folder's entries as they are on disk, uncut (drop()).
  listFolder(path, on) {
    return directory(path, on);
  }

  entry(path) {
    const name = ops.base(path);
    return this.entries.get(ops.parent(path))?.find(entry => entry.name === name);
  }

  // `force`: this panel just changed a file (act(), bring()). The scan is then made after the
  // change, also while the window isn't active.
  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders });
        // At most 64 folders can have a watch waiting: the one no longer shown lets go.
        this.context.watch?.pending?.cancel();
      }
      this.cursor = this.scrollTo = null;
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.git = EMPTY_GIT; this.nestedGit = new Map(); this.error = null; this.limited = false;
      this.inIgnored = false; this.top = null; this.drag = null; this.over = null;
      // What undo takes back, and what was selected, are of the folder that was shown.
      this.last = null;
      this.selection = new Set(); this.anchor = null;
      this.loading = false; this.again = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    // A change that lands while a load runs (a move just made) is read by one more load, forced
    // if any of the asks was.
    if (this.loading) { this.again = this.again === "force" || force ? "force" : true; return; }
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    // The scan, the watch and the git calls run for real: not in a check.
    if (checking()) return;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watchRoot(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          // Moved or put in the Trash since the load began: there is nothing to list.
          if (path && !this.folders.has(path)) continue;
          await this.loadFolder(path, context);
        }
        const root = await gitRoot(cwd, on);
        if (!this.current(context)) return;
        const repos = new Map();
        if (root) repos.set("", root);
        // Closed ones too: their dot says whether to open them.
        for (const [dir, list] of this.entries) for (const e of list) if (e.repo) repos.set(ops.join(dir, e.name), e.repo);
        const nestedGit = new Map();
        let git = EMPTY_GIT, watchAt = Infinity, pollAt = Infinity, deferredWatchAt = Infinity;
        let covered = dirtyAtListing;
        for (const [path, repo] of repos) {
          const scan = await repoStatus(repo, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started } = scan;
          pollAt = Math.min(pollAt, scan.pollAt);
          watchAt = Math.min(watchAt, scan.watchAt);
          covered = Math.min(covered, started);
          if (dirtyAtListing > started) deferredWatchAt = Math.min(deferredWatchAt, scan.watchAt);
          // The scan reused began before what had to be seen: one more, at the next tick.
          if (request.urgent && request.after > started) context.catchUp = true;
          const lines = await lineCounts(repo, on, status).catch(() => undefined);
          if (!this.current(context)) return;
          if (path) nestedGit.set(path, gitMarks(status, ops.under(cwd, path), repo, lines));
          else git = gitMarks(status, root, root, lines);
        }
        // Retry a watch that reused an older scan when that repository's cooldown ends.
        context.watchAt = Number.isFinite(deferredWatchAt) ? deferredWatchAt : Number.isFinite(watchAt) ? watchAt : Date.now();
        context.pollAt = Number.isFinite(pollAt) ? pollAt : Date.now() + 10000;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.git = git; this.nestedGit = nestedGit; this.top = root; this.error = null;
        this.listDeleted();
        this.inIgnored = [...git.ignored].some(path => ops.within(cwd, path));
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) {
          this.loading = false;
          if (this.again) { const forced = this.again === "force"; this.again = false; this.refresh(cx, forced); }
        }
        cx.notify();
      }
    });
  }

  // The menu is this mod again, as a popup (menu.js). No entry means the project alone.
  menu(entry) {
    this.pendingPreview = null;
    if (!this.root) return;
    const project = this.top ?? this.root;
    const m = {
      root: this.root, on: this.on, path: entry?.path ?? null, dir: Boolean(entry?.dir),
      project, repo: this.top, tab: focused()?.tab ?? null, diff: entry?.diff ?? null, history: entry?.history ?? null,
      // Several selected: all of them (Copy Path), and the outermost (the Trash, Copy).
      ...(entry?.paths ? { paths: entry.paths, selection: entry.selection } : {}),
    };
    // A popup is as tall as its items; height is only the most.
    if (any(m)) openOverlay({ mod: MOD, kind: "popup", width: 236, height: 620, props: { menu: m } });
  }

  // Runs what the menu, a dialog, a drop or a key asked for (ops.js), then shows what became of
  // it. A request for several items (several moves, several to the Trash, a batch to take back)
  // is run one item at a time (selection.js `steps()`), and undo takes all of it back at once.
  act(r, cx) {
    if (r.op === "add" || r.op === "paste" || r.op === "pick") return this.bring(r, cx);
    // These change no file: the tree, and what undo takes back, stay as they are.
    const quiet = r.op === "open" || r.op === "clip";
    // One change at a time: one begun while another runs could act on a name the first is
    // about to change.
    if (!quiet && this.changing) return notify({ title: "Still busy", body: "Wait for the last change in Files to finish" });
    // While a change runs there is nothing to take back: not the one before it either, which
    // is no longer the last. If it fails, and nothing else began meanwhile, that one is again.
    const before = this.last, turn = quiet ? this.turn : ++this.turn;
    if (!quiet) { this.last = null; this.changing = true; }
    const list = steps(r);
    cx.spawn(async cx => {
      try { await this.runSteps(r, list, quiet, before, turn, cx); }
      finally { if (!quiet) this.changing = false; }
    });
  }

  // act()'s work, one step after another.
  async runSteps(r, list, quiet, before, turn, cx) {
    const done = [], missed = [];
    for (const step of list) {
      const result = await ops.perform(step);
      if (result.error) { missed.push({ step, result }); continue; }
      done.push({ step, result });
      if (quiet) continue;
      if (step.root === this.root && (step.on ?? null) === (this.on ?? null)) {
        if (step.op === "move") this.moved(step.from, step.to); else if (step.op === "trash") this.gone(step.from);
        else if (step.op === "delete") for (const path of step.paths) this.gone(path);
        else if (step.op === "make") this.made(step.to, Boolean(step.dir));
      }
      if (list.length > 1) cx.notify();
    }
    if (missed.length) {
      const { step, result } = missed[0];
      if (list.length === 1) notify({ title: result.title ?? failed(step), body: result.error, level: "error" });
      else notify({ title: failedMany(step, missed.length, list.length), body: `“${ops.base(step.from ?? step.to ?? "")}”: ${result.error}`, level: "error" });
    }
    if (quiet) {
      if (done.length && r.op === "clip") notify(r.paths?.length > 1
        ? { title: `Copied ${r.paths.length} items`, body: `Paste them in ${ops.filesApp()}, or in a folder here` }
        : { title: `Copied “${ops.base(r.from ?? r.paths?.[0] ?? "")}”`, body: `Paste it in ${ops.filesApp()}, or in a folder here` });
      return cx.notify();
    }
    // Only the last thing done can be taken back: after a duplicate, nothing can.
    if (turn === this.turn) {
      if (done.length) { this.last = undoOf(done, reverse); this.lastAt = Date.now(); }
      // A permanent delete that failed may still have deleted some of its paths: the files
      // changed since the record before it, so that record is not brought back.
      else if (!r.undo && r.op !== "delete") this.last = before;
    }
    if (done.length) {
      const first = done[0].step;
      // A new file is made to be written: it opens in the editor.
      if (first.op === "make" && !first.dir && first.root === this.root && (first.on ?? null) === (this.on ?? null)) this.open(first.to, cx);
      this.report(done.map(d => d.step), turn === this.turn && Boolean(this.last));
    }
    this.refresh(cx, true);
    cx.notify();
  }

  // Says what a change did (`done`: the steps that worked, all of one kind). A drop and the Trash
  // are easy to do by accident: they say what went where, and the undo key when there is
  // something to take back (`undoable`). An undo says what it did.
  report(done, undoable) {
    const r = done[0], n = done.length, key = undoable ? undoKey() : null;
    const body = (...parts) => [...parts, key && `${key} to undo`].filter(Boolean).join(" · ");
    const where = ops.parent(r.to ?? "") || ops.base(r.root), name = ops.base(r.to ?? "");
    if (r.op === "trash") {
      const trash = ops.trashName();
      if (n === 1) notify({ title: `Moved “${ops.base(r.from)}” to the ${trash}`, body: body() });
      else notify({ title: `Moved ${n} items to the ${trash}`, body: body(names(done.map(d => d.from))) });
    }
    else if (r.op === "delete") notify(r.paths.length === 1
      ? { title: `Deleted “${ops.base(r.paths[0])}”`, body: "For good: there is no Trash here" }
      : { title: `Deleted ${r.paths.length} items`, body: `${names(r.paths)}, for good: there is no Trash here` });
    else if (r.dropped) notify(n === 1 ? { title: `Moved “${name}”`, body: body(`to ${where}`) } : { title: `Moved ${n} items`, body: body(`to ${where}`) });
    else if (r.op === "restore") notify(n === 1 ? { title: `Put “${name}” back`, body: `in ${where}` } : { title: `Put ${n} items back`, body: names(done.map(d => d.to)) });
    else if (r.undo && n > 1) notify({ title: `Moved ${n} items back`, body: names(done.map(d => d.to)) });
    else if (r.undo && ops.parent(r.from) === ops.parent(r.to)) notify({ title: `Renamed “${ops.base(r.from)}” back`, body: `to “${name}”` });
    else if (r.undo) notify({ title: `Moved “${name}” back`, body: `to ${where}` });
  }

  // Copies files from elsewhere on this computer into the folder `r.to`: the ones dropped from
  // Finder or File Explorer (`r.sources`), the ones on the clipboard ("paste"), or the ones picked
  // in the system's file picker ("pick"). Each keeps its name, and is refused if taken.
  bring(r, cx) {
    cx.spawn(async cx => {
      let sources = r.sources ?? [];
      if (r.op === "paste") {
        const got = await ops.clipboardFiles();
        if (got.error) return notify({ title: "Couldn't paste", body: got.error, level: "error" });
        if (!got.paths.length) return notify({ title: "Nothing to paste", body: `The clipboard holds no files: copy some in ${ops.filesApp()} first` });
        sources = got.paths;
      }
      if (r.op === "pick") {
        // A request is taken while the panel draws: the picker opens once that is over.
        await cx.sleep(0);
        let got;
        try { got = await pickFiles({ prompt: "Add", multiple: true }); }
        catch (e) { return notify({ title: "Couldn't add files", body: String(e?.message ?? e), level: "error" }); }
        // Cancelled.
        if (!got?.length) return;
        sources = got;
      }
      const made = [], missed = [];
      // As in act(): nothing to take back while this runs, nor after it unless it all failed.
      const before = this.last, turn = ++this.turn;
      this.last = null;
      for (const source of sources) {
        const done = await ops.perform({ op: "add", root: r.root, on: r.on, to: r.to, source });
        // A file from File Explorer has `\` between its parts: `base` looks for `/`.
        if (done.error) missed.push({ name: ops.base(ops.slashes(source)), error: done.error }); else made.push(done.name);
      }
      if (made.length) {
        // The folder that took them opens, so they are seen.
        if (r.to && r.root === this.root && (r.on ?? null) === (this.on ?? null)) this.folders.add(r.to);
        notify({ title: made.length === 1 ? `Copied “${made[0]}”` : `Copied ${made.length} items`, body: `to ${r.to || ops.base(r.root)}` });
      }
      else if (turn === this.turn) this.last = before;
      if (missed.length) notify({ title: missed.length === 1 ? `Couldn't copy “${missed[0].name}”` : `Couldn't copy ${missed.length} items`, body: missed[0].error, level: "error" });
      this.refresh(cx, true);
      cx.notify();
    });
  }

  // Files dragged in from outside the app were let go over the folder `to`.
  dropped(paths, to, cx) {
    this.drag = null;
    this.over = null;
    this.act({ op: "add", root: this.root, on: this.on, to, sources: paths }, cx);
  }

  // The rows a key acts on: the ones selected, in the order drawn, else the keyboard's row.
  // `outer`: a folder selected with something inside it stands for both (what moves or goes).
  chosen(outer) {
    const picked = this.selection?.size ? ordered(this.tree, this.selection) : [];
    if (picked.length) return outer ? outermost(picked) : picked;
    return this.cursor && this.tree.includes(this.cursor) ? [this.cursor] : [];
  }

  // The keys `file-explorer.copy-path` and `file-explorer.copy-relative-path`: the paths of the
  // rows selected (one a line), else of the keyboard's row, as the menu's Copy Path and Copy
  // Relative Path copy them. They count only while the tree has the keyboard: without it,
  // nothing is copied.
  copySelected(cx, relative) {
    if (!this.root || !this.handle.is_focused()) return;
    const paths = this.chosen(false);
    if (paths.length) ops.copyPaths(cx, this.root, paths, relative);
  }

  // The key `file-explorer.delete`: the rows selected, else the keyboard's row, go to the Trash
  // at once, as in Finder (undo brings them back); where there is none (Linux, WSL, another
  // machine) they are deleted for good, after a question. Only while the tree has the keyboard.
  removeSelected(cx) {
    if (!this.root || !this.handle.is_focused()) return;
    this.pendingPreview = null;
    const paths = this.chosen(true);
    if (!paths.length) return;
    if (ops.canTrash(this.on)) this.act(paths.length === 1
      ? { op: "trash", root: this.root, on: this.on, from: paths[0] }
      : { op: "trash", root: this.root, on: this.on, paths }, cx);
    else askToDelete(this.root, this.on, paths.map(path => ({ path, dir: Boolean(this.entry(path)?.dir) })));
  }

  // Takes back the last move, rename or Trash, once.
  undo(cx) {
    // Kept for later while a change runs, which act() refuses to start beside it.
    if (this.changing) return notify({ title: "Still busy", body: "Wait for the last change in Files to finish" });
    const r = this.last;
    this.last = null;
    if (r && Date.now() - this.lastAt < UNDO_FOR) this.act(r, cx);
  }

  // No drag is under way, whatever was pressed before.
  still(cx) {
    if (!this.drag && !this.over) return;
    this.drag = null;
    this.over = null;
    cx.notify();
  }

  // An entry has a new path: what was open in it stays open, and it shows in its new place
  // at once (the reload that follows only confirms it).
  moved(from, to) {
    const swap = path => path === from ? to : path.startsWith(from + "/") ? to + path.slice(from.length) : path;
    if (this.cursor) this.cursor = swap(this.cursor);
    if (this.anchor) this.anchor = swap(this.anchor);
    if (this.selection?.size) this.selection = new Set([...this.selection].map(swap));
    const entry = this.take(from);
    this.folders = new Set([...this.folders].map(swap));
    this.entries = new Map([...this.entries].map(([path, list]) => [swap(path), list]));
    const list = this.entries.get(ops.parent(to));
    if (entry && list) {
      this.edits++;
      list.push({ ...entry, name: ops.base(to) });
      list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    }
  }

  // A new entry: the folder it is in opens, so it is seen, and it shows there at once.
  made(path, dir) {
    const into = ops.parent(path), list = this.entries.get(into);
    if (into) this.folders.add(into);
    if (list && !list.some(e => e.name === ops.base(path))) {
      this.edits++;
      list.push({ name: ops.base(path), dir });
      list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    }
  }

  gone(path) {
    if (this.cursor && ops.within(this.cursor, path)) this.cursor = ops.parent(path);
    if (this.selection?.size) this.selection = new Set([...this.selection].filter(p => !ops.within(p, path)));
    this.take(path);
    for (const folder of [...this.folders]) if (ops.within(folder, path)) { this.folders.delete(folder); this.entries.delete(folder); }
  }

  // Takes an entry out of its folder's list, and returns it.
  take(path) {
    const list = this.entries.get(ops.parent(path)), at = list?.findIndex(e => e.name === ops.base(path)) ?? -1;
    this.edits++;
    return at < 0 ? null : list.splice(at, 1)[0];
  }

  // What a press on the row `path` drags: the rows selected when it is one of several, a folder's
  // own contents left out (it takes them with it), else that row alone.
  grab(path, entry) {
    const sel = this.selection ?? NONE;
    const items = sel.size > 1 && sel.has(path)
      ? outermost(ordered(this.tree, sel)).map(p => ({ path: p, name: ops.base(p), dir: Boolean(this.entry(p)?.dir) }))
      : [{ path, name: entry.name, dir: Boolean(entry.dir) }];
    return { path, name: entry.name, dir: entry.dir, items };
  }

  // A left press on a row. Cmd (Ctrl off macOS) adds it to the selection or takes it out, Shift
  // selects the rows from the anchor to it: they only select, the release opens and folds
  // nothing (`select`). A plain press on a row outside the selection selects it alone; on one of
  // several selected it keeps them, for a drag of all of them, and the release of a click (no
  // drag) leaves that row alone. Either way the press begins a drag (see `release()`).
  press(e, path, entry, cx) {
    this.pendingPreview = null; // A held second press must cancel before its release.
    const m = e.modifiers ?? {}, flip = secondary(m), extend = Boolean(m.shift) && !flip;
    const sel = this.selection ?? NONE;
    this.scrollTo = null;
    this.handle.focus();
    this.over = null;
    const at = { x: e.position.x, y: e.position.y };
    if (flip || extend) {
      // A range begins at the anchor while something is selected, else at the keyboard's row.
      const from = sel.size && this.tree.includes(this.anchor) ? this.anchor : this.tree.includes(this.cursor) ? this.cursor : null;
      if (extend) { this.selection = range(this.tree, from, path); this.anchor = from ?? path; }
      else { this.selection = toggle(sel, path, from); this.anchor = path; }
      this.cursor = path;
      this.drag = this.selection.has(path) ? { ...this.grab(path, entry), ...at, select: true } : null;
    } else {
      if (!(sel.size > 1 && sel.has(path))) this.selection = new Set();
      this.cursor = this.anchor = path;
      this.drag = { ...this.grab(path, entry), ...at };
    }
    cx.notify();
  }

  // Every left press bubbles here, including on the header and tree padding. A row
  // already started its own drag on this press. A drag from an earlier press is stale.
  panelPress(e, cx) {
    this.pendingPreview = null;
    const d = this.drag;
    if (d && (d.x !== e.position.x || d.y !== e.position.y)) this.still(cx);
  }

  // A drag is over `dir`. It can land there unless it is where every entry dragged already is,
  // or inside one of them.
  aim(dir, cx) {
    const d = this.drag;
    const next = d && landing(d.items ?? [{ path: d.path, name: d.name, dir: d.dir }], dir) ? dir : null;
    if (next === (this.over?.dir ?? null)) return;
    this.over = next === null ? null : { dir: next };
    cx.notify();
  }

  // The button went up: a drop where the drag was aimed, else a click on what was pressed. A
  // click with Cmd or Shift (`select`) has selected and does nothing more; a plain one leaves the
  // row alone selected (none drawn as selected) and opens or folds it, as it always has.
  release(cx, path, clickCount) {
    const d = this.drag, o = this.over;
    this.drag = null;
    this.over = null;
    if (d && o) this.drop(d, o.dir, cx);
    else if (d && !d.moving && d.path === path && !d.select) {
      this.selection = new Set();
      if (d.dir) this.toggle(path, cx);
      else if (this.usesDefaultApp(path)) {
        if (clickCount === 1) this.waitToPreview(path, cx);
        else if (clickCount === 2) {
          this.act({ op: "open", app: "default", path: ops.under(this.root, path), dir: false }, cx);
        }
      } else this.open(path, cx);
    }
    cx.notify();
  }

  usesDefaultApp(path) {
    if (!this.root || this.on) return false;
    const extensions = shared("file-explorer.externalExtensions");
    if (!Array.isArray(extensions) || !extensions.length) return false;
    const name = ops.base(path).toLowerCase();
    return extensions.some(ext => typeof ext === "string" && ext.startsWith(".") && name.length > ext.length && name.endsWith(ext));
  }

  waitToPreview(path, cx) {
    const click = this.pendingPreview = { tab: focused()?.tab, context: this.context };
    const start = Date.now();
    if (!this.clickTiming || start >= this.clickTiming.until) {
      this.clickTiming = { ms: doubleClickMs(window()?.platform), until: start + 30000 };
    }
    cx.spawn(async cx => {
      const interval = await this.clickTiming.ms;
      if (this.pendingPreview !== click) return;
      await cx.sleep(Math.max(0, start + interval - Date.now()));
      if (this.pendingPreview !== click) return;
      this.pendingPreview = null;
      if (focused()?.tab === click.tab && this.current(click.context) && this.handle.is_focused()
          && window()?.active !== false && this.cursor === path && this.tree.includes(path)) this.open(path, cx);
    });
  }

  // What was dragged lands in `dir`, every entry through MOVE, one at a time. Checked first, all
  // of them (selection.js `plan()`): a name taken, two of one name, a folder into itself refuse
  // the whole drop, so it never stops halfway for a reason seen before it began.
  // Several are checked against the folder as it is on disk, listed again: the tree has no
  // listing of a folded folder, and one cut short at PER_FOLDER. One alone is checked by MOVE.
  drop(d, dir, cx) {
    const items = d.items ?? [{ path: d.path, name: d.name, dir: d.dir }];
    const folds = !this.on && ["macos", "windows"].includes(window()?.platform);
    const { root, on, context } = this;
    const go = (listing, cx) => {
      const p = plan(items, dir, listing, folds);
      if (p.error) return notify({ title: items.length === 1 ? "Couldn't move it" : `Couldn't move ${items.length} items`, body: p.error, level: "error" });
      if (p.moves.length === 1) this.act({ op: "move", root, on, from: p.moves[0].from, to: p.moves[0].to, dropped: true }, cx);
      else if (p.moves.length) this.act({ op: "move", root, on, moves: p.moves, dropped: true }, cx);
    };
    if (items.length === 1) return go(this.entries.get(dir), cx);
    cx.spawn(async cx => {
      let listing;
      try { listing = await this.listFolder(dir ? ops.under(root, dir) : root, on); }
      catch (e) { return notify({ title: `Couldn't move ${items.length} items`, body: `${dir || "The top folder"} could not be read: ${e}`, level: "error" }); }
      // The panel went on to another folder meanwhile: the drop was for the one it showed.
      if (this.context !== context) return;
      go(listing, cx);
      cx.notify();
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try {
            await this.loadFolder(path, context);
            if (this.current(context) && this.entries.get(path)?.some(e => e.repo)) this.refresh(cx);
          }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // Opens a file in a tab of its own, or goes to the one it has in this space. Which tab has
  // which file is kept in shared state, for the next click and for activeFile().
  open(path, cx) {
    if (!this.root) return;
    const file = ops.under(this.root, path);
    const git = [this.git, ...this.nestedGit.values()].filter(g => g.root && ops.within(file, g.root)).sort((a, b) => b.root.length - a.root.length)[0];
    cx.spawn(() => openFile({ file, root: git?.checkout ?? this.root, path: file.slice(ops.under(git?.root ?? this.root, "").length), on: this.on ?? null }));
  }

  // The row that stands for the file the tab's editor shows (its `file-editor.shown`): the
  // file's own, or the closed folder it is in, the topmost one. A path under the folder shown,
  // or null: the tab has no editor, the editor no file, or the file is not under this folder.
  activeFile() {
    const tab = focused()?.tab, s = tab ? shared(`${EDITOR}.shown`)?.[tab] : null;
    if (!this.root || typeof s?.path !== "string" || (s.on ?? null) !== (this.on ?? null)) return null;
    const prefix = this.root.replace(/\/+$/, "") + "/";
    if (!s.path.startsWith(prefix)) return null;
    // An editor that went without a word (a crash) left its file behind.
    if (!panes().some(p => p.tab === tab && p.mod === EDITOR)) return null;
    return s.path.slice(prefix.length);
  }

  shown(path) {
    if (!path) return null;
    for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
      if (!this.folders.has(path.slice(0, at))) return path.slice(0, at);
    }
    return path;
  }

  reveal(cx) {
    const path = this.activeFile();
    if (!path) return notify({ title: "Cannot reveal this file", body: "The active editor file must be inside the folder shown in Files." });
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) this.folders.add(path.slice(0, i));
    this.handle.focus();
    this.cursor = this.scrollTo = path;
    this.refresh(cx, true);
    cx.notify();
  }

  treeKey(e, cx) {
    if (!this.handle.is_focused()) return;
    this.pendingPreview = null;
    const m = e.modifiers ?? {};
    const at = this.tree.indexOf(this.cursor), path = this.tree[at];
    // Shift+↑/↓: the selection grows or shrinks from the anchor to the row the keyboard moves to.
    if (m.shift && !m.control && !m.alt && !m.platform && (e.key === "up" || e.key === "down")) {
      if (!this.tree.length) return;
      const next = this.tree[Math.max(0, Math.min(this.tree.length - 1, at + (e.key === "down" ? 1 : -1)))];
      const from = this.selection?.size && this.tree.includes(this.anchor) ? this.anchor : path ?? next;
      this.anchor = from;
      this.selection = range(this.tree, from, next);
      this.cursor = next;
      this.scroll.scroll_to_item(this.tree.indexOf(next));
      cx.stop_propagation();
      cx.notify();
      return;
    }
    if (Object.values(m).some(Boolean)) return;
    let next = path;
    if (e.key === "escape") {
      const pane = focused()?.pane;
      if (pane) run("pane.focus", { pane });
    } else if (!this.tree.length) return;
    else if (e.key === "down" || e.key === "up") {
      next = this.tree[Math.max(0, Math.min(this.tree.length - 1, at + (e.key === "down" ? 1 : -1)))];
    } else if (e.key === "left") {
      if (this.folders.has(path)) this.toggle(path, cx);
      else if (path) next = ops.parent(path) || path;
    } else if (e.key === "right" || e.key === "enter") {
      if (this.entry(path ?? "")?.dir) {
        if (e.key === "enter" || !this.folders.has(path)) this.toggle(path, cx);
        else if (ops.parent(this.tree[at + 1] ?? "") === path) next = this.tree[at + 1];
      } else if (path && e.key === "enter") this.open(path, cx);
    } else return;
    if (next) { this.cursor = next; this.scroll.scroll_to_item(this.tree.indexOf(next)); }
    // A plain arrow leaves the keyboard's row alone selected (none drawn as selected), as a click.
    if (e.key !== "enter" && e.key !== "escape") { this.selection = new Set(); this.anchor = this.cursor; }
    cx.stop_propagation();
    cx.notify();
  }

  // The rows, each folder's gone through only if something in it changed since it last was.
  listRows(t, highlight, dragAll) {
    // What changes rows of one folder only, by folder: the open, the selected, the highlighted and the dragged in it.
    let keep = null;
    if (this.list?.wake && this.root) {
      keep = new Map();
      const note = (path, what) => { const dir = ops.parent(path); keep.set(dir, `${keep.get(dir) ?? ""}\n${what}${path}`); };
      const several = dragAll ? dragAll.join("\n") : "";
      for (const path of this.folders) note(path, "o");
      for (const path of this.selection) note(path, `s${several}`);
      if (highlight) note(highlight, "h");
      if (this.drag?.moving && !this.drag.out) for (const item of this.drag.items ?? [this.drag]) note(item.path, "d");
      // What changes rows in a way no folder's own stamp says: then every folder is gone through.
      const key = `${this.list.gen}\n${this.edits}\n${[...this.nestedGit.values()].map(idOf)}`;
      if (key !== this.keptKey) { this.kept.clear(); this.keptKey = key; }
    }
    const list = this.rows("", 0, [], t, { dark: settings().dark !== false, ignored: this.inIgnored, git: this.git, highlight, dragAll, keep });
    // A folder not gone through this time is no longer shown: its rows' views are let go, so it is not kept either.
    for (const [prefix, seg] of this.kept) if (seg.pass !== this.pass) this.kept.delete(prefix);
    this.pass++;
    return list;
  }

  // `s`: what every row needs. { dark, ignored: it is inside an
  // ignored folder, git: marks from the enclosing repo, shown: the row to highlight (shown()) }
  rows(prefix, depth, out, t, s) {
    if (out.length >= TOTAL || depth > 40) return out;
    const d = this.drag, aim = this.over?.dir ?? null, sel = this.selection ?? NONE;
    // Faded while dragged: the entry pressed, or all those a drag of several takes.
    const dragged = d?.moving && !d.out ? new Set((d.items ?? [d]).map(i => i.path)) : NONE;
    const entries = this.entries.get(prefix) ?? [];
    // A folder whose rows read as when they were last gone through is not gone through again: their views are shown as they are.
    const stamp = s.keep ? `${idOf(entries)} ${depth} ${s.ignored} ${byDir(s.git).get(prefix ? ops.under(this.root, prefix) : this.root.replace(/\/+$/, "")) ?? ""} ${out.length + PER_FOLDER < TOTAL ? "" : out.length} ${s.keep.get(prefix) ?? ""} ${!aim ? "" : ops.within(prefix, aim) ? `in ${aim}` : ops.parent(aim) === prefix ? `at ${aim}` : ""}` : null;
    const kept = stamp && this.kept.get(prefix);
    if (kept?.stamp === stamp) {
      kept.pass = this.pass;
      for (let i = 0; i < kept.parts.length; i++) {
        this.tree.push(kept.paths[i]); kept.parts[i].used = true; out.push(kept.parts[i].view);
        if (kept.kids[i]) this.rows(kept.paths[i], depth + 1, out, t, { ...s, ...kept.kids[i] });
      }
      return out;
    }
    const seg = { stamp, pass: this.pass, paths: [], parts: [], kids: [] };
    let whole = Boolean(stamp);
    for (const entry of entries) {
      if (out.length >= TOTAL) { whole = false; break; }
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      const absolute = ops.under(this.root, path);
      const git = s.git, nested = entry.repo ? this.nestedGit.get(path) : null;
      const change = git.marks[absolute];
      // A folder's own mark (a submodule) counts as a change inside it.
      let mark = (entry.dir ? git.changed[absolute] : null) ?? change?.mark;
      if (nested?.rootMark) mark = mix(mark, nested.rootMark);
      const ignored = s.ignored || git.ignored.has(absolute);
      // A drop goes into the folder the pointer is on, or the one the file under it is in.
      const into = entry.dir ? path : prefix;
      const target = aim !== null && aim !== "" && ops.within(path, aim);
      // Selected with Cmd, Ctrl or Shift: its own color, apart from the editor's file and the hover.
      const picked = sel.has(path);
      this.tree.push(path);
      // All a row is drawn from, and what its handlers hold.
      // One number for most rows: cheap to make and to compare, as this runs for every row of every drawing.
      const flags = depth << 12 | (open && 1) | (entry.dir && 2) | (entry.gone && 4) | (entry.repo && 8) | (ignored && 16) | (target && (path === aim ? 96 : 32)) | (picked && 128) | (path === s.highlight && 256) | (dragged.has(path) && 512);
      const sig = mark || change || (picked && s.dragAll) ? `${flags}\n${mark}\n${change?.add}\n${change?.del}\n${change?.path}\n${change?.group}\n${picked && s.dragAll}` : flags;
      const build = () => { const icon = entry.dir ? folderIcon(entry.name, s.dark) : fileIcon(entry.name, s.dark);
        return h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer()
        .when(target, el => el.bg(path === aim ? t.selected : t.hover))
        .when(!target && picked, el => el.bg(t.selection))
        .when(!target && !picked && path === s.highlight, el => el.bg(t.selected))
        .when(!target && !picked && path !== s.highlight, el => el.hover(st => st.bg(t.hover)))
        .when(dragged.has(path), el => el.opacity(0.5))
        // Herdr's file drag: the name follows the pointer, and a terminal takes it as a path:
        // all those selected, from one of them. The move within the list is this panel's own,
        // on the same press.
        .drag_paths(picked && s.dragAll ? s.dragAll : [absolute], { on: this.on ?? null })
        // Drawn again at once: from that draw on, the panel watches the window (follow(), ended()).
        .on_mouse_down("left", (e, cx) => this.press(e, path, entry, cx))
        .on_mouse_move((e, cx) => { if (this.drag) { this.stir(e, cx); this.aim(into, cx); } })
        // The drop is on this row, wherever the last move was seen. A drop from Finder never
        // gets here: on_drop runs first, and stops the release.
        .on_mouse_up("left", (e, cx) => { this.aim(into, cx); this.release(cx, path, e.click_count); })
        .on_mouse_down("right", (_e, cx) => {
          // One of several selected: the menu is for all of them.
          const sel = this.selection ?? NONE; // as it is now: the row may have been drawn before it changed
          if (sel.size > 1 && sel.has(path)) {
            const paths = ordered(this.tree, sel);
            const selection = outermost(paths).map(p => ({ path: p, dir: Boolean(this.entry(p)?.dir) }));
            return this.menu({ paths, selection });
          }
          // Any other row is selected alone, and has its own menu.
          if (this.selection?.size) this.selection = new Set();
          this.cursor = this.anchor = path;
          cx?.notify();
          const diff = !entry.dir && change ? { root: git.checkout, path: change.path, group: change.group } : null;
          // A file git has: not one it ignores, and not a new one (mark A), which no commit changed.
          const tracked = !entry.dir && git.root && !ignored && change?.mark !== "A" && absolute.startsWith(`${git.root}/`);
          const history = tracked ? { root: git.checkout, path: absolute.slice(git.root.length + 1) } : null;
          this.menu({ path, dir: entry.dir, diff, history });
        })
        .on_drop((e, cx) => this.dropped(e.paths, into, cx))
        .child(entry.dir ? svg(`mods/file-explorer/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(image(icon).size(16).flex_none().when(ignored, el => el.opacity(0.45)))
        .child(div().flex_1().min_w(0).truncate().text_color(ignored || entry.gone ? t.dim : t.foreground).child(entry.name))
        .when(Boolean(entry.repo) && ignored, el => el.child(div().id(`repo-${path}`).size(14).flex_none()
          .tooltip("Nested Git repository · ignored by the enclosing repository")
          .child(image(`mods/file-explorer/icons/gitignore_${s.dark ? "dark" : "light"}.svg`).size(14))))
        .when(!entry.dir && change?.add > 0, el => el.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${change.add}`)))
        .when(!entry.dir && change?.del > 0, el => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${change.del}`)))
        // A file says what happened to it; a folder only that something inside changed.
        .when(Boolean(mark), el => el.child(entry.dir ? div().size(7).mx(1).flex_none().rounded(4).bg(markColor(t, mark)) : div().text_size(11).text_color(markColor(t, mark)).child(mark))); };
      const made = this.list ? this.list.row(path, sig, build) : build(), part = this.list?.parts.get(path);
      out.push(made);
      if (!part || made !== part.view) whole = false; // drawn in place this once: gone through again next time
      const kid = entry.dir && open ? { ignored: !entry.repo && ignored, git: entry.repo ? nested ?? EMPTY_GIT : git } : null;
      seg.paths.push(path); seg.parts.push(part); seg.kids.push(kid);
      if (kid) this.rows(path, depth + 1, out, t, { ...s, ...kid });
    }
    if (whole) this.kept.set(prefix, seg); else this.kept.delete(prefix);
    return out;
  }

  // The room under the list: a drop there goes to the top folder. Right-click: the project.
  tail() {
    return div().id("files-tail").flex_1().min_h(24)
      // A press here drags nothing: it also ends a drag whose release was never seen.
      .on_mouse_down("left", () => { this.pendingPreview = null; this.drag = null; this.over = null; })
      .on_mouse_move((e, cx) => { if (this.drag) { this.stir(e, cx); this.aim("", cx); } })
      .on_mouse_up("left", (_e, cx) => { this.aim("", cx); this.release(cx); })
      // Taken here, not left to the list around it: a drop from Finder is a release too, and this
      // element's own on_drop runs before its on_mouse_up, and stops it.
      .on_drop((e, cx) => this.dropped(e.paths, "", cx))
      .on_mouse_down("right", () => this.menu());
  }

  // The pointer moved, anywhere in the window, with an entry pressed: on_window_mouse_move on
  // the panel's root, so `e.local_position` is against the panel's box (both in window pixels).
  // Only what is drawn follows from where it is: outside the panel, or over its header, nothing
  // is aimed at; outside, nothing is faded. The drag itself goes on, and may come back.
  follow(e, cx) {
    const d = this.drag;
    if (!d) return;
    // No button held: the release was never seen (the drag went out of the window and ended
    // there, where Herdr hears nothing more of it). What is left of it must not be a drop.
    if (e.pressed_button !== "left") return this.still(cx);
    this.stir(e, cx);
    const l = e.local_position, b = e.bounds;
    const out = l.x < 0 || l.y < 0 || l.x >= b.width || l.y >= b.height;
    // The header is in the panel's pixels: at a zoom, the window has more of them.
    if (out || l.y < (this.bare ? BARE_HEAD : HEAD) * (Number(settings()?.zoom) || 1)) this.aim(null, cx);
    if (out !== Boolean(d.out)) { d.out = out; cx.notify(); }
  }

  // The left button went up, anywhere in the window: every drag of this panel ends with it.
  // Herdr's window observers run between GPUI's capture and bubble phases, so this comes before
  // the handlers of the same release in the panel: a row's or the tail's on_mouse_up, which drop
  // or click (release()), and an on_drop, which takes a drop from Finder (dropped()) and stops
  // the release there. Ending the drag here would take it from them. So it ends once the release
  // has been through them, a step later, unless one of them ended it, or a new press began
  // another.
  ended(cx) {
    const d = this.drag;
    if (d) cx.timer.after(0, cx => { if (this.drag === d) this.still(cx); });
  }

  // The pointer moved with an entry pressed: far enough from the press, the drag is `moving`,
  // and the entry is faded.
  stir(e, cx) {
    const d = this.drag;
    if (!d.moving && Math.hypot(e.position.x - d.x, e.position.y - d.y) > DRAG_FROM) { d.moving = true; cx.notify(); }
  }

  // Answer only a live tab menu. Publish in the same draw as the folder
  // header, or from the panel's normal timer while another panel is shown.
  publishFolder() {
    const folder = shared("file-explorer.folder");
    if (!folder?.request || folder.tab !== focused()?.tab) return;
    const root = this.root ?? null, on = this.on ?? null;
    if (folder.root !== root || folder.on !== on) setShared("file-explorer.folder", { ...folder, root, on });
  }

  render(cx) {
    if (this.other) return this.other.render(cx);
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    if (!props()?.overlay && !checking()) this.publishFolder();
    // A menu or a dialog left something to do. Taken in a task: only one copy gets it.
    // Waits one step first, in its own scope and outside the draw: act() notifies. A second render
    // meanwhile finds nothing to take.
    if (ops.waiting()) cx.spawn(async cx => { await cx.sleep(0); const r = ops.take(); if (r) this.act(r, cx); });
    const t = theme();
    const active = this.activeFile(), shown = this.shown(active);
    const reveal = shared("file-explorer.reveal");
    // Begun in the draw: the task waits `cx.sleep(0)` first, out of the draw and still this
    // panel. Not `await null`, whose continuation can run under another mod (one job queue).
    if (reveal && reveal.tab === focused()?.tab) cx.spawn(async cx => {
      await cx.sleep(0);
      if (shared("file-explorer.reveal")?.at !== reveal.at) return;
      setShared("file-explorer.reveal", null);
      if (Date.now() - reveal.at < 10000 && focused()?.tab === reveal.tab &&
          shared("file-editor.shown")?.[reveal.tab]?.path === reveal.path &&
          (this.on ?? null) === reveal.on) this.reveal(cx);
    });
    this.tree = [];
    
    const highlight = this.handle.is_focused() ? this.cursor ?? shown ?? this.entries.get("")?.[0]?.name : shown;
    // What a drag from a row of several selected hands a terminal: all of their paths.
    const dragAll = this.root && this.selection.size > 1 ? outermost([...this.selection]).map(p => ops.under(this.root, p)) : null;
    // What every row is drawn from: when it changes, all are drawn again.
    this.list?.begin(`${settings().dark}\n${this.on}\n${this.git.root}\n${this.git.checkout}\n${this.root}\n${[...this.nestedGit].map(([path, git]) => `${path}:${git?.root}:${git?.checkout}`)}\n${Object.values(t).join()}`);
    const list = this.listRows(t, highlight, dragAll);
    this.list?.end();
    // What is no longer drawn (moved, trashed, gone in a refresh, in a folder folded) is no
    // longer selected.
    this.selection = prune(this.selection, this.tree);
    if (this.scrollTo) {
      const index = this.tree.indexOf(this.scrollTo);
      if (index >= 0) { this.scroll.scroll_to_item(index); this.scrollTo = null; }
      else if (!this.loading) {
        this.scrollTo = null;
        cx.spawn(async cx => { await cx.sleep(0); notify({ title: "File is outside the visible tree", body: this.error || "The file is missing or the folder listing reached its limit." }); });
      }
    }
    if (!this.scrollTo && !this.tree.includes(this.cursor)) this.cursor = this.tree.includes(shown) ? shown : this.tree[0] ?? null;
    // Bare in the sheet, as Herdr's own Files: no frame of its own, a 32 px header with no line.
    // A window (`props().overlay`) is never in the sheet; `props().bare` says so outright.
    const p = props(), bare = this.bare = p?.bare === true || (!p?.overlay && inSheet());
    return v_flex().id("files").track_focus(this.handle).on_key_down((e, cx) => this.treeKey(e, cx)).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      // Only while an entry is pressed: every move in the window is a call into the script.
      .when(Boolean(this.drag), el => el
        .on_window_mouse_move((e, cx) => this.follow(e, cx))
        .on_window_mouse_up("left", (_e, cx) => this.ended(cx)))
      // A release is not always seen (outside the window), and a drag left behind would turn a
      // later release into a drop. So every press that is not the one that began the drag ends
      // it too: here (a row's own press comes first, and is this very event), and anywhere else
      // in the window. A window can be pressed with no move seen before it (back from another
      // Space), so this stays beside follow()'s.
      .on_mouse_down("left", (e, cx) => this.panelPress(e, cx))
      .on_mouse_down_out((_e, cx) => { this.pendingPreview = null; this.still(cx); })
      .child(h_flex().id("files-head").h(bare ? BARE_HEAD : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .on_mouse_down("right", () => this.menu())
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.root?.split(/[\\/]/).pop() ?? ""))
        .when(Boolean(active), el => el.child(h_flex().id("files-reveal").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .hover(st => st.bg(t.hover)).tooltip("Reveal active file in Files").on_click((_e, cx) => this.reveal(cx))
          .child(svg("mods/file-explorer/reveal.svg").size(15).text_color(t.muted)))))
      .child(v_flex().id("files-tree").track_scroll(this.scroll).flex_1().min_h(0).overflow_y_scrollbar().p(5).border_1().border_color(this.over?.dir === "" ? t.accent : CLEAR).rounded_b(10)
        // A release here that no row took (the padding) ends the drag at once; ended() would a
        // step later, once it watches the window (the draw after the press).
        .on_mouse_up("left", (_e, cx) => this.still(cx))
        // From Finder, anywhere a row didn't take it: the top folder.
        .on_drop((e, cx) => this.dropped(e.paths, "", cx))
        .children(list)
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))
        .child(this.tail()));
  }
}
