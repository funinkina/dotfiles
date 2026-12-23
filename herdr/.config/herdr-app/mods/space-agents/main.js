// Herdr's sidebar lists (sheet-side) as one: each space with its agents under it, then the past
// Claude sessions of its folder, to open again. Made from Herdr
// 0.1.21's sheet-side; its footer and menus are still used from there. With props { part: "top" } it is
// the row above: the name, and the buttons. One file, since an import can't cross a stow link.
import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents as readAgents, appHome, checking, exec, focused, hc, home, keys, layout, layoutOptions as readOptions, machines, notify, openOverlay, panes as readPanes, pickFolder, props, readTextFile, run, setAgentOrder, setShared, shared, spaces as readSpaces, terminals as readTerminals, theme, watchFolder, window } from "herdr";

// While the list is drawn, each of Herdr's lists is read once: a read copies all of it.
let drawing = null;
const once = (name, read) => () => drawing ? drawing[name] ??= read() : read();
// A title is looked at with every drawing: what was found is kept.
const kept = find => { const known = new Map(); return s => { if (!known.has(s)) { if (known.size > 500) known.clear(); known.set(s, find(s)); } return known.get(s); }; };
const spaces = once("spaces", readSpaces), panes = once("panes", readPanes), agents = once("agents", readAgents), terminals = once("terminals", readTerminals), layoutOptions = once("options", readOptions);

// ---- the sidebar itself (sidebar.js, menus.js)

const SIDEBAR = { id: "sidebar" };
const DEFAULT_SIDEBAR_WIDTH = 268;
const expanded = width => typeof width === "number" && width >= 160;
const railWidth = () => window()?.platform === "macos" ? 76 : 44;
const sidebarMode = () => layoutOptions().sidebar_button === "hide" ? "hide" : "rail";
const sidebarWidthKey = (name = shared("layout")) => JSON.stringify(["sidebar.width", name]);
const resizeSidebar = px => run("layout.resize", { ...SIDEBAR, px });
// A hidden sidebar leaves the sheet at the window's edge, so a margin takes its place.
// Both changes go out together: one resize for the terminals, not two.
const MARGIN = { id: "sheet-left-margin" };
const hideSidebar = () => { run("layout.hide", SIDEBAR); run("layout.show", MARGIN); };
const showSidebar = () => { run("layout.show", SIDEBAR); run("layout.hide", MARGIN); };

function rememberWidth(root, sidebar) {
  if (!sidebar || (!sidebar.hidden && expanded(sidebar.size?.px))) return;
  const key = sidebarWidthKey();
  if (expanded(shared(key))) return;
  const source = root?.cloned_from?.name;
  const inherited = [
    sidebar.size?.px,
    source ? shared(sidebarWidthKey(source)) : null,
    shared("sidebar.width"),
  ].find(expanded);
  if (inherited !== undefined) setShared(key, inherited);
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}


function toggleSidebar() {
  const root = layout();
  const sidebar = findNode(root, SIDEBAR.id);
  if (!sidebar) return;
  const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
  if (sidebar.hidden || !expanded(width)) {
    rememberWidth(root, sidebar);
    const remembered = shared(sidebarWidthKey());
    resizeSidebar(expanded(width) ? width : expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    if (sidebar.hidden) showSidebar();
    return;
  }
  setShared(sidebarWidthKey(), width);
  if (sidebarMode() === "hide") hideSidebar();
  else resizeSidebar(railWidth());
}

function formatShortcut(keys, mac) {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"], ["alt", "alt"], ["shift", "shift"], ["fn", "function"],
    ["cmd", "platform"], ["super", "platform"], ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([...Object.entries(labels), ["escape", "Esc"], ["pageup", "Page Up"], ["pagedown", "Page Down"]]);
  const lowerAscii = text => text.replace(/[A-Z]/g, letter => letter.toLowerCase());

  return (keys ?? "").split(/\p{White_Space}+/u).filter(Boolean).map(stroke => {
    const parts = stroke.split("-");
    const held = new Set();
    let key;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const lower = lowerAscii(part);
      const mod = modifier.get(lower);
      if (mod) {
        held.add(mod);
      } else if (i === parts.length - 1) {
        if (/^[A-Z]$/.test(part)) held.add("shift");
        key = lower;
      } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
        key = "-";
        break;
      } else if (parts[i + 1].length > 1 && parts[i + 1].startsWith(">")) {
        key = part;
        i++;
      } else {
        return stroke;
      }
    }
    // A modifier-only stroke presses the first held key in GPUI's priority order.
    if (key === undefined) {
      key = ["shift", "control", "alt", "platform", "function"].find(mod => held.has(mod));
      if (key === undefined) return stroke;
      held.delete(key);
    }
    const first = [...key][0] ?? "";
    const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
    return [...Object.keys(labels).filter(mod => held.has(mod)).map(mod => labels[mod]), label].join(mac ? "" : " ");
  }).join(", ");
}

function icon(name, size) {
  return svg(name.includes("/") ? `mods/${name}.svg` : `mods/workspace-chrome/${name}.svg`).size(size).flex_none();
}

// ---- spaces (spaces.js)

const spaceLocations = (sp, ps) => drawing && sp === drawing.spaces && ps === drawing.panes ? drawing.locations ??= locate(sp, ps) : locate(sp, ps);
function locate(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map(s => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

const PALETTE = [
  ["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"],
  ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"],
];
const DEFAULT_COLOR = PALETTE[0][0];
// A colored square with the space's first letter, or its leading emoji. Theme colors can be
// too pale under a letter, so color names map to one strong color per hue, light and dark alike.
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const lettersOn = () => layoutOptions().space_marks === "letter";
// The color a space shows: the swatches in its menu use the same one.
const markFill = (t, color) => lettersOn() && STRONG[color ?? DEFAULT_COLOR] || colorFill(t, color);
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
// Spaces with a logo in place of their letter, by name.
const LOGOS = { redacto: "mods/space-agents/redacto.svg" };
const letterMark = (name, fill, size, text) => LOGOS[name.toLowerCase()] ? image(LOGOS[name.toLowerCase()]).size(size).flex_none() : h_flex().size(size).flex_none().rounded(5).bg(fill)
  .items_center().justify_center().text_size(text).font_bold()
  // White on the strong colors; on a custom color, whichever of white or near-black reads better.
  .text_color(/^#[0-9a-f]{6}$/i.test(fill) && !Object.values(STRONG).includes(fill) && luminance(fill) > 0.18 ? "#1b1b1b" : "#ffffff")
  .child(EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?"));

const colorFill = (t, color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
  ? color : t[color ?? DEFAULT_COLOR] ?? t[DEFAULT_COLOR];

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

// A space speaks up only when something in it needs you.
function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

function tone(t, status) {
  return t[status] ?? t.unknown;
}

async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter(m => !m.temporary) : null;
}

// Without a view of its own (the rail's cells, `herdr-app check`), a row is drawn with its list.
const inline = (_key, _sig, build) => build();
const redrawOwn = cx => cx.notify();

class SpaceList {
  constructor(cx, persist) {
    this.persist = persist;
    this.git = {}; // location key -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // location key -> when it was last looked at
    this.unsure = new Set(); // locations git couldn't answer for (a machine away)
    this.pending = new Set(); // locations to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its location key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.lazy = inline;
    this.redraw = redrawOwn;
    this.activeAt = -1; // the active space's place among the list's children (headers and rows), -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false;
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    try { this.closed = new Set(JSON.parse(localStorage.getItem("spaces.closed") ?? "[]")); } catch { this.closed = new Set(); }
    if (checking()) return;
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });
  }

  // Folds these spaces, and no others.
  close(ids) {
    this.closed = new Set(ids);
    this.save("spaces.closed", [...this.closed]);
  }

  toggle(id) {
    const ids = new Set(this.closed);
    if (!ids.delete(id)) ids.add(id);
    this.close(ids);
  }

  save(key, value) {
    if (this.persist) localStorage.setItem(key, JSON.stringify(value));
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces(), ms = machines();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, ms) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations) if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const keys = new Set(placeByKey.keys());
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && !this.folded.has(machine)
        && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
          // Another version may have re-paired the machine while this store was inactive.
          let repaired = false;
          for (const machine of known) {
            if (machine.state !== "connected" || !Object.hasOwn(this.reconnecting, machine.name)) continue;
            if (this.reconnecting[machine.name].busy) continue;
            delete this.reconnecting[machine.name];
            repaired = true;
          }
          if (repaired) this.save("machines.reconnecting", this.reconnecting);
        }
      } catch {}
      cx.notify();
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = this.reconnecting[name] ??= { machine, removed: false };
    state.busy = true;
    state.error = null;
    this.save("machines.reconnecting", this.reconnecting);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ask = async args => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || "Couldn't connect.");
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          this.save("machines.reconnecting", this.reconnecting);
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        this.save("machines.folded", [...this.folded]);
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      this.save("machines.reconnecting", this.reconnecting);
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  menu(w) {
    openOverlay({ mod: "sheet-side", kind: "popup", width: 216, height: 260, props: { menu: "space", space: w.id } });
  }

  orderingDue(now, ms) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => ms.some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(sp, ms) {
    const { locations } = spaceLocations(sp, panes());
    const now = Date.now();
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      if (!this.shown.has(w.id) && (key in this.git || now - (this.born[w.id] ??= now) > 1500))
        this.shown.add(w.id);
      return { w, i, g: this.git[key] ?? null };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const worktrees = new Map();
    for (const r of list) {
      if (!nested(r)) continue;
      if (!worktrees.has(r.g.repo)) worktrees.set(r.g.repo, []);
      worktrees.get(r.g.repo).push({ ...r, tree: true });
    }
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: false });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      for (const k of worktrees.get(r.g.repo) ?? []) out.push(k);
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = () => JSON.stringify([order, target, ms]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key() || this.orderingDue(now, ms)) {
      const moved = new Set();
      this.ordering = { key: key(), at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows, under a header per machine once one isn't this computer.
  grouped(t, collapsed, sp, ms, colors, inside) {
    const rows = this.ordered(sp, ms);
    inside.order(rows.map(r => r.w.id));
    const fromIndex = this.pressed === null ? -1 : sp.findIndex(s => s.id === this.pressed);
    const draw = r => {
      const fill = markFill(t, colors[r.w.id]);
      const closed = !collapsed && this.closed.has(r.w.id);
      const focused = !closed && inside.focused(r.w.id), dragged = this.pressed === r.w.id || this.over === r.w.id;
      const own = [r.w.name, r.w.tabs?.map(tab => tab.id).join(), r.w.active, r.w.status, r.i, r.tree, r.g && Object.values(r.g), fill, collapsed, closed, focused, dragged && [this.pressed, this.over, fromIndex], lettersOn(), this.hovered === r.w.id];
      // One child per space, so activeAt still counts spaces. A space that reads the same is one view, rows and all.
      return this.lazy(`group-${r.w.id}`, closed || !inside.sig ? own : own.concat(inside.sig(r.w.id)), () => v_flex().flex_none().gap(collapsed ? 6 : 1)
        .child(this.lazy(`space-${r.w.id}`, own, () => collapsed ? this.compact(r, t, fill) : this.row(r, t, fill, fromIndex, sp, focused)))
        .children(closed ? [] : inside.rows(r.w.id, r.tree)));
    };
    // Where the active space's row lands among the children this returns: the list scrolls by its direct
    // children, and machine headers, login notes and loading rows count too.
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map(r => r.w.machine).filter(Boolean), ...this.machines.map(m => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = m => {
      const layout = ms.find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    const loadingRow = m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center().when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim).child(collapsed ? "…" : "Loading…");
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);
    }
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find(k => k.name === m) ?? repair?.machine;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/workspace-chrome/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex().id(`machine-${m ?? "local"}`).h(26).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().text_size(11).text_color(t.dim)
        .when(collapsed, el => el.mt(4).w(RAIL_CELL).justify_center().rounded(6).tooltip(login ? `${m} needs a login: run ${login}. Click for Copy.` : m ? `${m} · ${connected ? "connected" : (machine?.state ?? "asleep").replace(/_/g, " ")}` : "This computer"))
        .cursor_pointer().hover(s => s.bg(t.hover)).active(s => s.bg(t.selected))
        .on_click((_e, cx) => {
          if (collapsed && login) { run("app.settings", { section: "machines" }); return; }
          folded ? this.folded.delete(m) : this.folded.add(m);
          this.save("machines.folded", [...this.folded]);
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, el => el.child(div().id(`machine-logout-${m}`)
          .flex_none().text_color(t.blocked).tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "machine-add", kind: "dialog", width: 560 }); }).child("⚠")))
        .when(!collapsed, el => el.child(icon))
        .when(collapsed, el => el.child(div().relative().flex_none().child(icon).when(Boolean(m), el => el.child(badge))))
        .when(!collapsed, el => el.child(div().flex_1().truncate().child(m ?? "This computer"))
          .when(!connected && !rebuilt && !login, el => el.child(div().flex_none().child((machine?.state ?? "asleep").replace(/_/g, " "))))
          .when(rebuilt, el => el.child(h_flex().flex_none().gap(3).items_center()
            .child(div().max_w(140).truncate().child(repair?.error || "rebuilt ·"))
            .child(div().id(`machine-connect-${m}`).text_color(repair?.error ? t.blocked : t.muted)
              .hover(s => s.text_color(t.foreground))
              .tooltip(repair?.error || "This machine was rebuilt or replaced. Click to connect to the new one.")
              .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
              .child(repair?.busy ? "Connecting…" : "Connect"))))
          .when(connected, el => el.child(div().id(`machine-add-${m ?? "local"}`).flex_none().px(4).rounded(4).hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected))
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.new", { machine: m ?? "" }); }).child("+")))
          .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()));
      const empty = h_flex().id(`machine-new-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).gap(7).items_center().rounded(7)
        .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected))
        .on_click(() => run("space.new", { machine: m ?? "" }))
        .when(collapsed, el => el.w(RAIL_CELL).rounded(6).justify_center().tooltip(`New space on ${m ?? "this computer"}`)
          .child(h_flex().size(18).rounded(5).border_1().border_color(t.dim).items_center().justify_center()
            .child(svg("mods/workspace-chrome/plus.svg").size(10))))
        .when(!collapsed, el => el.child(svg("mods/workspace-chrome/plus.svg").size(12)).child("New space there"));
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login ? [v_flex().px(8).pb(6).gap(3).flex_none()
        .child(div().text_size(11).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
          .child(div().id(`machine-login-copy-${m}`).flex_none().px(5).py(2).rounded(4)
            .text_size(11).text_color(t.foreground).bg(t.raised).cursor_pointer().hover(s => s.bg(t.hover)).active(s => s.bg(t.selected))
            .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
            .child(this.copiedLogin === login ? "Copied" : "Copy")))] : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : mine.findIndex(r => r.w.active);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  // The branch after the name, unless the name already says it (a worktree is named after its
  // branch), and how far it is from its remote; the tooltip has the repo too. When the row is full,
  // it and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const where = same(raw) ? "" : raw;
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(h_flex().id(`space-branch-${name}`).min_w(0).max_w(120).gap(5).items_center().tooltip(`${g.name} \u00b7 ${where}`)
        .when(!tree, (e) => e.child(icon("branch", 11))).child(div().min_w(0).truncate().child(where))))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree }, t, fill, fromIndex, sp, agentFocused) {
    const on = w.active;
    const emoji = EMOJI.exec(w.name)?.[0], closed = this.closed.has(w.id);
    const letters = lettersOn(), stop = (_e, cx) => cx.stop_propagation();
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .pl(tree ? 22 : 8)
      .pr(8)
      .h(36)
      .when(i > 0 && !tree, (el) => el.mt(12))
      .flex_none()
      .justify_center()
      .rounded(9)
      .on_hover((over, cx) => {
        if (over) this.hovered = w.id;
        else if (this.hovered === w.id) this.hovered = null;
        cx.notify();
      })
      // The focused agent's own row is the highlighted one.
      .when(on && !agentFocused, (el) => el.bg(t.selected))
      .when(!on || agentFocused, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromIndex < i, line => line.bottom(0))
          .when(fromIndex > i, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        const source = spaces().find(s => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.over !== over) {
          this.over = over;
          this.redraw(cx);
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex(s => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) run("space.select", { id: w.id });
        this.redraw(cx);
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.child(h_flex().w(20).flex_none().justify_center().text_color(t.dim).child(icon("branch", 13))))
          .when(!tree && letters, el => el.child(letterMark(w.name, fill, 20, 11)))
          .when(!tree && !letters, el => el.child(h_flex().w(20).flex_none().items_center().justify_center()
            .child(emoji ? div().text_size(13).child(emoji) : div().size(9).rounded(3).bg(fill))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).child(emoji && !tree ? w.name.slice(emoji.length).trimStart() : w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          // What its folded agents would have said.
          .when(closed && ["blocked", "working", "done"].includes(w.status), el => el.child(mark(t, w.status)))
          .when(this.hovered === w.id, el => el.child(rowButton(t, `space-tab-${w.id}`, "plus", "New tab here", () => {
            const { cwd } = spaceLocations([w], panes()).locations[0];
            run("tab.new", { space: w.id, ...(cwd ? { folder: cwd } : {}) });
          })))
          .child(h_flex().id(`space-fold-${w.id}`).w(14).h(20).flex_none().items_center().justify_center().text_color(t.dim).cursor_pointer()
            .hover(s => s.text_color(t.foreground)).tooltip(closed ? "Unfold" : "Fold")
            .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); this.toggle(w.id); this.redraw(cx); })
            .child(icon(closed ? "chevron-right" : "chevron-down", 13))),
      );
  }

  compact({ w }, t, fill) {
    const emoji = EMOJI.exec(w.name)?.[0];
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .tooltip(w.name)
      // The same mark as the open list (the color dot a size up), so a folded space is still recognised.
      .child(lettersOn() ? letterMark(w.name, fill, 18, 10.5)
        : emoji ? div().text_size(14).child(emoji)
        : div().size(12).rounded(4).bg(fill).opacity(w.active ? 1 : 0.75))
      .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  rows(t, collapsed, sp, inside) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    // Absent spaces can be on a machine whose layout has not loaded yet.
    if (sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name))) {
      const ids = new Set(sp.map(p => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);
    return this.grouped(t, collapsed, sp, ms, colors, inside);
  }
}

// ---- agents (agents.js)

const rank = { blocked: 4, done: 3, working: 2, idle: 1 };
const urgency = status => rank[status] ?? 0;

// Keep the same title rules as the shipped Agents list.
const clean = kept(s => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim());
const isPath = kept(title => /^[~/]|^[A-Za-z]:\\/.test((title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "")));

function labelsFor(list) {
  const leads = new Map();
  for (const pane of panes()) {
    if (!pane.terminal) continue;
    const lead = leads.get(pane.tab);
    if (!lead || (!lead.program?.agent && (pane.program?.agent || (!lead.focused && pane.focused)))) leads.set(pane.tab, pane);
  }
  const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
  const counts = new Map();
  for (const a of list) counts.set(a.tab, (counts.get(a.tab) ?? 0) + 1);
  const labels = new Map();
  const seen = new Map();
  for (const a of list) {
    const tab = tabs.get(a.tab);
    const many = counts.get(a.tab) > 1;
    const lead = many ? a : leads.get(a.tab);
    const program = lead?.program?.name;
    const live = clean(lead?.title);
    const path = isPath(lead?.title);
    const telling = live && live !== (lead?.terminal ?? lead?.address) && live !== program && !path && !live.includes("@") && live.toLowerCase() !== lead?.program?.key;
    const label = tab ? ((tab.name === program || !tab.named || many) && telling ? live : tab.name) : a.title || a.program?.name || "";
    const detail = /^\d+$/.test(label) ? null : label;
    const key = `${a.space_name}\u0001${detail}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    labels.set(a.address, { label, detail, key });
  }
  for (const entry of labels.values()) {
    if (entry.detail === null && seen.get(entry.key) > 1) entry.detail = entry.label;
  }
  return labels;
}

function age(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(t.foreground)
    : image(program.icon).size(size).flex_none();
}

// The button at the end of a row.
const rowButton = (t, id, glyph, label, action) => h_flex().id(id).size(20).flex_none().items_center().justify_center().rounded(5)
  .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected)).cursor_pointer().tooltip(label)
  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
  .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(icon(glyph, 13));

// Ends a terminal: the tab it has to itself (the tab bar closes it, and keeps its space), or its pane. Asks first unless it is only a shell.
function end({ pane, tab, program }, name) {
  const alone = spaces().flatMap(s => s.tabs).find(one => one.id === tab)?.panes === 1;
  if (program?.shell) return alone ? run(`my-tabs.close-${tab}`) : run("pane.close", { pane });
  openOverlay({ mod: "confirm", kind: "dialog", width: 420, height: 180, props: {
    title: `Close ${name}?`, detail: "It is still running, and stops.",
    command: alone ? { name: `my-tabs.close-${tab}` } : { name: "pane.close", args: { pane } } } });
}

function mark(t, status) {
  if (status === "blocked") return h_flex().size(16).flex_none().items_center().justify_center().rounded_full()
    .bg(t.blocked).text_color(t.background).text_size(10.5).font_bold().child("!");
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "working") return slot.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900));
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(dot.border(1.5).border_color(t.ansi2));
  if (status === "past") return slot.child(svg("mods/workspace-chrome/clock.svg").size(11).text_color(t.dim).opacity(0.7));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

// mark() a size down, for the folded sidebar's corner badges.
function badge(t, status) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(8).text_color(t.working).spin(900);
  const dot = div().size(6).rounded_full();
  return status === "idle" ? dot.border(1.5).border_color(t.ansi2) : dot.bg(t[status] ?? t.dim);
}

// An agent's row: its title at LINE.top, with a line about it below.
const ROW = 52, LINE = { top: 6, height: 20 };

// A row's status in one column at the list's left edge, under the spaces' marks, however far in the row starts.
const gutter = (t, status, { top, height }) => h_flex().absolute().left(8).top(top).h(height).w(20).items_center().justify_center().child(mark(t, status));

// Agent address -> helpers folded (true) or shown (false), as the person last chose. Read fresh
// each time: several copies of this mod share the store, and none may write over another's click.
function helperChoices() {
  try {
    const value = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
const saveHelperChoices = choices => localStorage.setItem("helpers.folded", JSON.stringify(choices));

// "claude-haiku-4-5-20251001" -> "Haiku 4.5", as the Subagents panel names them.
const modelName = (id = "") => id.replace(/^claude-|-\d{8}$/g, "").replace(/^[a-z]/, c => c.toUpperCase()).replace("-", " ").replace(/-/g, ".");

const hasAbout = a => a.app === "claude-code" && !a.address.includes("/");
const SCAN = `${appHome()}/mods/subagents/scan.sh`, CONTEXT = `${home()}/.cache/claude-context`;
const CONTEXT_HIGH = 60, CONTEXT_FULL = 85; // as the pane header colors them

// Rows start in line with the space's name; a worktree's further in.
const indentOf = tree => tree ? 51 : 37;

class AgentList {
  constructor(cx, persist) {
    this.persist = persist;
    this.pendingPins = new Map();
    this.writingPins = new Set();
    this.restoringPins = new Set();
    try { this.changed = JSON.parse(localStorage.getItem("agents.changed") ?? "{}"); }
    catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};

    this.about = {}; // agent address -> its session, how full its context is, in %, and a line on what it does or said
    this.seen = {}; // agent address -> the state its line was last read in
    this.stale = new Set(); // agents whose line is to be read again
    this.gone = []; // sessions whose agent has just gone, for the past ones
    this.lazy = inline;
    this.redraw = redrawOwn;
    if (!persist) return;
    cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });
    // statusline.sh saves a session's context each time it says something: its line is read then, and nothing polls.
    cx.spawn(async cx => {
      for (;;) {
        let ids;
        try { ids = (await watchFolder(CONTEXT)).map(base); }
        catch { await cx.sleep(4000); } // no such folder yet: as often as it used to be asked
        // One that isn't a known session's is a new one's, after /clear.
        const known = ids && Object.entries(this.about).filter(([, s]) => ids.includes(s.id)).map(([address]) => address);
        for (const address of known?.length ? known : Object.keys(this.seen)) this.stale.add(address);
        this.read(cx);
      }
    });
  }

  // Each stale agent's session, context and line. From Claude's files, so not for a terminal on another machine.
  read(cx) {
    const all = terminals();
    for (const address of this.stale) {
      const k = all.find(k => k.address === address), known = this.about[address] ?? {};
      this.stale.delete(address);
      if (!k || !(address in this.seen)) continue; // its agent went meanwhile
      if (known.busy) { known.again = true; continue; }
      (this.about[address] = known).busy = true;
      cx.spawn(async cx => {
        try {
          const pid = k.foreground?.pid;
          let session = {};
          try { session = JSON.parse(await readTextFile(`${home()}/.claude/sessions/${pid}.json`)) ?? {}; } catch {}
          // The terminal's program isn't Claude itself (a script started it): asked once per program.
          const id = session.sessionId ?? (known.pid === pid ? known.id : (await exec("sh", [SCAN, "id", address])).stdout.trim());
          const context = id && await readTextFile(`${CONTEXT}/${id}`).catch(() => null);
          const text = id ? (await exec("sh", [SCAN, "about", id, JSON.stringify(k.report ?? {})])).stdout.trim() : "";
          const subs = id ? (await exec("sh", [SCAN, "subs", id])).stdout.split("\n").flatMap(line => {
            try { const { file, title, state, model, started, updated } = JSON.parse(line); return [{ file, title, state, model, started, updated }]; } catch { return []; }
          }).sort((a, b) => (a.state === "running") - (b.state === "running") || a.started - b.started).reverse() : [];
          const next = { pid, id, cwd: session.cwd ?? k.cwd, context, full: parseInt(context) || 0, text: text || (known.id === id && known.text) || "", subs,
            subsKey: subs.map(s => [s.file, s.state, s.title, s.model].join("|")).join("\n") };
          if (this.about[address] !== known) return; // its agent went meanwhile
          const changed = next.full !== known.full || next.text !== known.text || next.subsKey !== known.subsKey;
          const told = next.context !== known.context;
          Object.assign(known, next);
          // The pane header shows it, and reads no file of its own.
          if (told) setShared("claude.context", Object.fromEntries(Object.entries(this.about).map(([address, s]) => [address, s.context])));
          if (changed) cx.notify();
        } catch {}
        known.busy = false;
        // What came while it was read is read after a pause: a working session writes all the time. So is one whose subagents run.
        if (known.again || known.subs?.some(s => s.state === "running")) { known.again = false; await cx.sleep(3000); if (this.about[address] === known) { this.stale.add(address); this.read(cx); } }
      });
    }
  }

  // Called with each drawing of the list: an agent whose state changed is read again, and one that went leaves its session.
  note(list, all) {
    const next = {}, pids = new Map(all.map(k => [k.address, k.foreground?.pid]));
    for (const a of list.filter(hasAbout)) {
      next[a.address] = `${a.status} ${a.since} ${pids.get(a.address)}`;
      if (next[a.address] !== this.seen[a.address]) this.stale.add(a.address);
    }
    for (const address of Object.keys(this.about)) if (!(address in next)) {
      const { id, cwd } = this.about[address], title = this.titles?.[address];
      if (id && cwd && title) this.gone.push({ id, cwd, title, at: Math.floor(Date.now() / 1000), running: false });
      delete this.about[address];
    }
    this.titles = Object.fromEntries(list.map(a => [a.address, clean(a.title)]));
    this.seen = next;
    return this.stale.size > 0 || this.gone.length > 0;
  }

  restorePins(all) {
    const stored = localStorage.getItem("agents.pendingPins");
    if (!stored) return;
    let pins;
    try { pins = JSON.parse(stored); } catch { return; }
    if (!Array.isArray(pins) || !pins.length) return;

    const live = new Map(all.filter(terminal => terminal.state === "live").map(terminal => [terminal.address, terminal]));
    // The core's label is the confirmation, even if the write was sent earlier.
    const pending = pins.filter(address => {
      if (typeof address !== "string" || !address) return false;
      const terminal = live.get(address);
      if (!terminal || terminal.labels?.["herdr.pinned"]) {
        this.restoringPins.delete(address);
        return !terminal;
      }
      if (!this.restoringPins.has(address)) {
        this.restoringPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length !== pins.length) localStorage.setItem("agents.pendingPins", JSON.stringify(pending));
  }

  togglePin(agent, cx) {
    const request = this.pendingPins.get(agent.address);
    this.writePin(agent.address, !(request?.visible ? request.pinned : agent.pinned), cx);
  }

  writePin(address, pinned, cx) {
    const request = { pinned, accepted: false, visible: true };
    this.pendingPins.set(address, request);
    this.hovered = null;
    this.redraw(cx);
    // The feedback can expire while an older request still holds up this one.
    cx.timer.after(4000, cx => {
      if (this.pendingPins.get(address) !== request) return;
      request.visible = false;
      if (request.accepted) this.pendingPins.delete(address);
      this.redraw(cx);
    });

    // Use the same core label as terminal.pin, with a result we can check.
    // Serialize clicks on one row so a slow pin cannot overwrite a newer unpin.
    if (this.writingPins.has(address)) return;
    this.writingPins.add(address);
    cx.spawn(async cx => {
      try {
        for (let next = this.pendingPins.get(address); next; next = this.pendingPins.get(address)) {
          let accepted = false;
          try {
            const result = await hc(["label", address, `herdr.pinned=${next.pinned ? "1" : ""}`]);
            accepted = result.code === 0;
          } catch {}
          if (this.pendingPins.get(address) !== next) continue;
          if (accepted && next.visible) next.accepted = true;
          else this.pendingPins.delete(address);
          this.redraw(cx);
          break;
        }
      } finally {
        this.writingPins.delete(address);
      }
    });
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const status = a.status === "done" ? "idle" : a.status;
      const previous = this.changed[a.address];
      if ((previous?.s ?? previous?.status) === status) continue;
      this.changed[a.address] = { s: status, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const addresses = new Set(list.map(a => a.address));
    for (const [address, entry] of Object.entries(this.changed)) {
      if (!addresses.has(address) && now - entry.at > 30 * 86400000) {
        delete this.changed[address];
      }
    }
    // A fold outlives its agent only as long as the agent's age record does.
    if (this.persist) {
      const choices = helperChoices();
      const stale = Object.keys(choices).filter(a => !addresses.has(a) && !(a in this.changed));
      if (stale.length) { for (const a of stale) delete choices[a]; saveHelperChoices(choices); }
    }
    if (this.persist) localStorage.setItem("agents.changed", JSON.stringify(this.changed));
  }

  row(t, a, { label, detail }, members, duration, indent, folded, forced) {
    const toggle = (_e, cx) => {
      cx.stop_propagation();
      saveHelperChoices({ ...helperChoices(), [a.address]: !folded });
      this.redraw(cx);
    };
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
    const { full = 0, text = "" } = this.about[a.address] ?? {}, two = hasAbout(a), blocked = a.status === "blocked";
    const pic = appIcon(a.program, 15, t);
    const title = detail ?? (/^\d+$/.test(label) ? a.program?.name || label : label);
    const helperStatus = members.reduce((top, kid) => urgency(kid.status) > urgency(top) ? kid.status : top, null);
    return v_flex().id(`agent-${a.address}`).relative().h(two ? ROW : 34).pl(indent).pr(10).gap(1).rounded(9).flex_none().justify_center()
      .when(a.status === "working", el => el.bg(t.working + "0d"))
      .when(blocked, el => el.bg(t.blocked + "14"))
      .when(a.focused, el => el.bg(t.accent + "1f").child(div().absolute().left(0).top(10).bottom(10).w(3).rounded_full().bg(t.accent)))
      .hover(s => s.bg(t.hover)).active(s => s.bg(t.selected)).cursor_pointer()
      .tooltip([[blocked && "Needs you", a.space_name, detail, machine].filter(Boolean).join(" · "), text].filter(Boolean).join("\n"))
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(h_flex().h(LINE.height).gap(8).items_center()
        .when(Boolean(pic), el => el.child(div().id(`agent-icon-${a.address}`).flex_none().child(pic)
          .when(members.length > 0 && !forced, icon => icon.on_click(toggle))))
        .child(h_flex().flex_1().min_w(0).items_center().gap(5)
          .child(div().min_w(0).truncate().text_color(t.foreground).when(a.focused, el => el.font_medium()).child(title)))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(members.length > 0, el => el.child(h_flex().id(`helper-fold-${a.address}`).gap(2).flex_none().items_center()
          .text_size(11.5).text_color(folded ? t[helperStatus] ?? t.dim : t.dim)
          .when(!forced, btn => btn.h(18).px(3).rounded(4).cursor_pointer()
            .hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected))
            .on_click(toggle).tooltip(folded ? "Show helpers" : "Hide helpers"))
          .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(11))
          .when(folded, btn => btn.child(String(members.length)))))
        .when(this.hovered === a.address, el => el.child(
          div().id(`pin-${a.address}`).p(2).rounded(4).flex_none().text_color(t.dim).cursor_pointer()
            .hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected))
            .tooltip(a.pinned ? "Unpin" : "Pin to the top of its space")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.togglePin(a, cx);
            })
            .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(13)))
          .child(rowButton(t, `end-${a.address}`, "file-explorer/trash", "Close", () => end(a, title))))
        .when(full >= CONTEXT_HIGH, el => el.child(div().id(`context-${a.address}`).flex_none().text_size(11.5).text_color(full >= CONTEXT_FULL ? t.ansi1 : t.ansi3)
          .tooltip("Context used").child(`${full}%`)))
        .when(this.hovered !== a.address, el => el.child(div().flex_none().text_size(11.5).text_color(blocked ? t.blocked : t.dim).child(duration))))
      .when(two, el => el.child(div().h(18).pl(pic ? 23 : 0).truncate().text_size(12).text_color(a.focused ? t.muted : t.dim).child(text)))
      .child(gutter(t, a.status, two ? LINE : { top: 7, height: 20 }));
  }

  subRow(t, parent, { terminal: k, status, lines }, shown, listed, indent) {
    const pic = appIcon(k.program, 14, t);
    return h_flex().id(`helper-${parent}-${k.address}`).relative().h(30).pl(indent + 20).pr(10).rounded(9).flex_none().items_center()
      .when(k.address === shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).active(s => s.bg(t.selected)).cursor_pointer()
      .on_click(() => run(listed.has(k.address) ? "pane.focus" : "terminal.peek", { terminal: k.address }))
      .children(lines.map(line => div().self_start().mt(-4).w(9).h(19).mr(4).flex_none()
        .when(Boolean(line), el => el.border_l(1.5).border_color(t.input))
        .when(line === "└" || line === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().min_w(0).truncate().text_color(k.address === shown ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(gutter(t, status, { top: 5, height: 20 }));
  }

  // One of Claude's own subagents, under its session's row: a click shows it in the Subagents panel.
  subagentRow(t, a, s, indent) {
    return h_flex().id(`sub-${a.address}-${s.file}`).relative().h(30).pl(indent + 20).pr(10).rounded(9).flex_none().items_center()
      .hover(st => st.bg(t.hover)).active(st => st.bg(t.selected)).cursor_pointer().tooltip([s.title, modelName(s.model)].filter(Boolean).join(" · "))
      .on_click(() => {
        run("pane.focus", { pane: a.pane });
        setShared("subagents.pick", { file: s.file, at: Date.now() });
        run("my-tabs.panel-subagents");
      })
      .child(div().self_start().mt(-4).w(9).h(19).mr(4).flex_none().border_l(1.5).border_b(1.5).rounded_bl(6).border_color(t.input))
      .child(image("icons/claude.svg").size(14).mr(8).flex_none().opacity(s.state === "running" ? 0.9 : 0.45))
      .child(div().flex_1().min_w(0).truncate().text_color(s.state === "running" ? t.foreground : t.muted).child(s.title))
      .child(div().flex_none().ml(8).text_size(11.5).text_color(t.dim).child(modelName(s.model)))
      .child(gutter(t, s.state === "running" ? "working" : s.state === "done" ? "done" : "idle", { top: 5, height: 20 }));
  }

  // What SpaceList draws under each space: rows(space, tree), whether the focused agent is there, and the order.
  inside(t, rail) {
    const all = terminals();
    if (this.persist) this.restorePins(all);
    const list = agents().map(agent => {
      const request = this.pendingPins.get(agent.address);
      if (!request?.visible) return agent;
      if (request.accepted && agent.pinned === request.pinned) {
        this.pendingPins.delete(agent.address);
        return agent;
      }
      return { ...agent, pinned: request.pinned };
    });
    const listed = new Map(list.map(a => [a.address, a.status]));
    const families = new Map();
    for (const k of all) {
      if (!k.parent || k.state !== "live") continue;
      if (!families.has(k.parent)) families.set(k.parent, []);
      families.get(k.parent).push(k);
    }
    const tree = (parent, lead = []) => {
      const members = families.get(parent) ?? [];
      return members.flatMap((k, i) => {
        const last = i === members.length - 1;
        const status = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
        return [{ terminal: k, status, lines: [...lead, last ? "└" : "├"] }, ...tree(k.address, [...lead, last ? "" : "│"])];
      });
    };
    const helpers = new Map(list.map(a => [a.address, tree(a.address)]));
    const nested = new Set([...helpers.values()].flatMap(ks => ks.map(k => k.terminal.address)));
    const now = Date.now();
    this.track(list, now);
    this.due = this.persist && this.note(list, all);
    const titles = labelsFor(list), shown = focused()?.agent, choices = helperChoices();
    const top = list.filter(a => rail || a.pinned || !nested.has(a.address));
    const spaced = Map.groupBy([...top.filter(a => a.pinned), ...top.filter(a => !a.pinned)], a => a.space), under = id => spaced.get(id) ?? [];
    const helpersOn = layoutOptions().helpers === "folded";
    // Its subagents that run, or ended in the last 10 minutes.
    const subsOf = a => (this.about[a.address]?.subs ?? []).filter(s => s.state === "running" || now - s.updated < 600e3);
    // What an agent's row, and its helpers' rows, are drawn from.
    const sigOf = a => { const about = this.about[a.address], kids = helpers.get(a.address), label = titles.get(a.address);
      return [a.address, a.status, a.focused, a.pinned, a.pane, a.tab, a.space_name, a.tab_name, a.program?.key, a.program?.name, this.hovered === a.address, label.label, label.detail, age(now - this.changed[a.address].at),
        choices[a.address], about?.full, about?.text, subsOf(a).map(s => [s.file, s.state, s.title, s.model]), kids.map(k => [k.status, k.lines, k.terminal.address, k.terminal.name || k.terminal.template || k.terminal.program?.name, k.terminal.program?.key, listed.has(k.terminal.address)])]; };
    return {
      sig: id => [rail, shown, helpersOn].concat(...under(id).map(sigOf)),
      focused: id => !rail && top.some(a => a.space === id && a.focused),
      order: ids => setAgentOrder(ids.flatMap(under).map(a => a.address)),
      rows: (id, tree) => under(id).flatMap(a => {
        // A fixed cell centered in the rail: the rail is wider where window buttons sit above it.
        if (rail) return [this.lazy(`agent-${a.address}`, ["rail", a.status, a.focused, a.pane, a.space_name, a.tab_name, a.program?.key], () => railCell(h_flex().id(`agent-${a.address}`).relative().w(RAIL_CELL).h(26)
          .rounded(6).flex_none().items_center().justify_center().when(a.focused, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).active(s => s.bg(t.selected))
          .tooltip(`${a.space_name} · ${a.tab_name}`).on_click(() => run("pane.focus", { pane: a.pane }))
          .child(appIcon(a.program, 15, t) ?? div().text_color(t.muted).child("•"))
          // The status as a badge on the icon's corner, so the icon stays in line with the spaces' marks.
          .child(h_flex().absolute().right(3).bottom(2).size(10).rounded_full().items_center().justify_center().bg(a.focused ? t.selected : t.chrome).child(badge(t, a.status)))))];
        const kids = helpers.get(a.address), subs = subsOf(a);
        const forced = kids.some(k => k.status === "blocked");
        // Until the person chooses, the layout's option decides; a helper that needs you always shows.
        const folded = (choices[a.address] ?? helpersOn) && !forced;
        const indent = indentOf(tree), duration = age(now - this.changed[a.address].at), { full, text } = this.about[a.address] ?? {};
        return [this.lazy(`agent-${a.address}`, [indent, folded, forced].concat(sigOf(a)),
          () => this.row(t, a, titles.get(a.address), [...subs.map(s => ({ status: s.state === "running" ? "working" : "idle" })), ...kids], duration, indent, folded, forced)),
          ...(folded ? [] : subs.map((s, i) => this.lazy(`sub-${a.address}-${s.file}`, [s.state, s.title, s.model, indent],
            () => this.subagentRow(t, a, s, indent)))),
          ...(folded ? [] : kids.map(k => this.lazy(`helper-${a.address}-${k.terminal.address}`, [k.status, k.lines, k.terminal.name || k.terminal.template || k.terminal.program?.name, k.terminal.address === shown, listed.has(k.terminal.address), indent],
            () => this.subRow(t, a.address, k, shown, listed, indent))))];
      }),
    };
  }
}

// The folder each space on this computer is in: its repo's, when it is in one.
const repoTop = kept(repo => JSON.parse(repo)[1].replace(/\/\.git$/, ""));
function places(git) {
  const sp = spaces(), { locations } = spaceLocations(sp, panes());
  return sp.flatMap((s, i) => {
    const { machine, cwd, key } = locations[i];
    if (machine || !cwd) return [];
    const top = git[key]?.repo && repoTop(git[key].repo);
    return [{ id: s.id, dir: top && within(cwd, top) ? top : cwd }];
  });
}

// The terminals with no row as an agent or under one: shells, servers, editors.
function shells() {
  const known = new Set(agents().map(a => a.address)), all = terminals().filter(k => k.state === "live");
  // Grows while it is walked, so a helper's helpers count too.
  for (const address of known) for (const k of all) if (k.parent === address) known.add(k.address);
  const tabs = new Map(spaces().flatMap(s => s.tabs.map(tab => [tab.id, { tab, space: s }])));
  return panes().flatMap(p => {
    const at = p.terminal && !known.has(p.terminal) && tabs.get(p.tab);
    return at ? [{ ...p, space: at.space.id, shown: p.focused && at.tab.active && at.space.active,
      label: p.name || (at.tab.named && at.tab.name) || p.program?.name || p.title }] : [];
  });
}

const shellRow = (t, p, indent) => h_flex().id(`shell-${p.terminal}`).relative().h(32).pl(indent).pr(8).gap(8).rounded(9).flex_none().items_center()
  .when(p.shown, el => el.bg(t.accent + "1f").child(div().absolute().left(0).top(9).bottom(9).w(3).rounded_full().bg(t.accent))).hover(s => s.bg(t.hover)).active(s => s.bg(t.selected)).cursor_pointer().tooltip(p.cwd ?? p.title)
  .on_click(() => run("pane.focus", { pane: p.pane }))
  .child(h_flex().w(15).flex_none().child(appIcon(p.program, 15, t) ?? div()))
  .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p.label))
  .child(gutter(t, "idle", { top: 6, height: 20 }))
  .child(rowButton(t, `end-${p.terminal}`, "file-explorer/trash", "Close", () => end(p, p.label)));

// ---- past Claude sessions

const PAST_SHOWN = 3, PAST_MOST = 50;
const within = (path, dir) => path === dir || path.startsWith(`${dir.replace(/\/+$/, "")}/`);

class PastList {
  constructor(cx, persist) {
    this.list = [];
    this.stamp = "";
    this.closed = []; // sessions whose tab has just closed: listed at once, until the files say so too
    this.memo = {};
    this.lazy = inline;
    this.redraw = redrawOwn;
    this.opened = new Map(); // session -> when it was clicked: its row goes until it is seen running
    try { this.open = new Set(JSON.parse(localStorage.getItem("past.open") ?? "[]")); } catch { this.open = new Set(); }
    if (!persist) return;
    this.read(cx);
    let due = 10, before = 0;
    cx.timer.every(1000, cx => {
      const now = agents().length;
      if (now < before) due = 2; // one ended: its files say so once its program is gone
      before = now;
      if (--due > 0 || !window()?.visible) return;
      due = 10;
      this.read(cx);
    });
  }

  read(cx) {
    if (this.reading) return;
    this.reading = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("python3", [`${appHome()}/mods/space-agents/past.py`, this.stamp], { timeout: 30000 });
        if (r.code === 0 && r.stdout) {
          const [stamp, ...lines] = r.stdout.trim().split("\n");
          this.list = lines.map(line => JSON.parse(line)).sort((a, b) => b.at - a.at);
          this.stamp = stamp;
          cx.notify();
        }
      } catch {}
      this.reading = false;
    });
  }

  // Space -> its sessions: those of the folder it is in (its repo, when in one) and of the folders
  // under it, unless another space is nearer. The home folder has only its own, or it would have all.
  bySpace(git) {
    const at = places(git), now = Date.now(), titles = agents().map(a => clean(a.title));
    // A closed tab's session is listed for a while even if the files don't have it yet: Claude is still stopping.
    this.closed = this.closed.filter(s => now - s.at * 1000 < 15000);
    const list = this.closed.length ? [...this.closed.filter(s => !this.list.some(known => known.id === s.id)), ...this.list] : this.list;
    const hidden = [...[...this.opened].filter(([, at]) => now - at < 20000).map(([id]) => id), ...list.filter(s => s.running && titles.includes(clean(s.title))).map(s => s.id)];
    // The same answer until one of these changes: the list is drawn far more often.
    const key = [this.stamp, at.map(p => p.id + p.dir), hidden, this.closed.map(s => s.id)].join("|");
    if (key === this.memo.key) return this.memo.out;
    const out = new Map();
    for (const s of list) {
      if (hidden.includes(s.id)) continue;
      const near = at.filter(({ dir }) => dir === home() ? s.cwd === dir : within(s.cwd, dir));
      const depth = Math.max(...near.map(({ dir }) => dir.length));
      for (const { id, dir } of near) if (dir.length === depth) out.set(id, [...(out.get(id) ?? []), s]);
    }
    this.memo = { key, out, n: (this.memo.n ?? 0) + 1 }; // n: which answer this is, for those who draw from it
    return out;
  }

  rows(t, space, list, indent) {
    const all = this.open.has(space), more = list.length - PAST_SHOWN;
    const now = Date.now();
    const rows = list.slice(0, all ? PAST_MOST : PAST_SHOWN).map(s => { const ago = age(now - s.at * 1000); return this.lazy(`past-${space}-${s.id}`, [s.title, s.cwd, ago, indent], () => h_flex().id(`past-${space}-${s.id}`).relative().h(30).pl(indent).pr(10).gap(8).rounded(9).flex_none().items_center()
      .hover(st => st.bg(t.hover)).active(st => st.bg(t.selected)).cursor_pointer().tooltip(`Open again · ${s.title} · ${s.cwd}`)
      .on_click((_e, cx) => {
        this.opened.set(s.id, Date.now());
        run("tab.new", { space, folder: s.cwd, argv: ["claude", "--resume", s.id] });
        this.redraw(cx);
      })
      .child(image("icons/claude.svg").size(15).flex_none().opacity(0.4))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(s.title))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(ago))
      .child(gutter(t, "past", { top: 5, height: 20 }))); });
    if (more > 0) rows.push(this.lazy(`past-more-${space}`, [all, more, indent], () => h_flex().id(`past-more-${space}`).h(26).pl(indent).pr(10).gap(8).rounded(9).flex_none().items_center()
      .text_size(11.5).text_color(t.dim).cursor_pointer().hover(st => st.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        if (all) this.open.delete(space); else this.open.add(space);
        const live = new Set(spaces().map(s => s.id));
        localStorage.setItem("past.open", JSON.stringify([...this.open].filter(id => live.has(id))));
        this.redraw(cx);
      })
      .child(h_flex().w(15).flex_none().justify_center().child(icon(all ? "chevron-down" : "chevron-right", 11)))
      .child(all ? "Show fewer" : `${Math.min(more, PAST_MOST - PAST_SHOWN)} more`)));
    return rows;
  }
}

// ---- the list (main.js)

// A row as a view of its own: the pointer over it, or a change to it, draws that row again and not the whole list.
const LISTS = new Map(); // list -> its rows, by key
class Row extends View {
  init({ list, key }) { this.row = LISTS.get(list)?.get(key); }
  render() { return this.row?.build() ?? div(); }
}

export default class SpaceAgents extends View {
  init(_props, cx) {
    this.part = props()?.part;
    if (this.part === "top") return;
    const persist = !checking();
    this.spaces = new SpaceList(cx, persist);
    this.agents = new AgentList(cx, persist);
    this.past = new PastList(cx, persist);
    this.scroll = ScrollHandle.new();
    this.rows = new Map(); // key -> { build, sig: what its view shows, next: what it should, view, used }
    if (!persist) return;
    const list = `${Date.now()}-${LISTS.size}`;
    LISTS.set(list, this.rows);
    const row = (key, sig, build) => this.row(key, sig, build), redraw = cx => { cx.notify(); this.again = true; this.wake?.(); };
    for (const part of [this.spaces, this.agents, this.past]) Object.assign(part, { lazy: row, redraw });
    // Views can't be made or told to draw while this is being drawn: it is done right after.
    this.wake = () => { this.woken = true; this.resume?.(); };
    cx.spawn(async cx => {
      for (let failed = 0; failed < 3;) {
        while (!this.woken) await new Promise(resume => { this.resume = resume; });
        this.woken = false;
        try {
          const made = [];
          for (const view of this.lost?.splice(0) ?? []) try { view.release(); } catch {}
          for (const [key, part] of this.rows) {
            if (!part.used) { part.view?.release(); this.rows.delete(key); }
            else if (!part.view) made.push([part, cx.new(Row, { list, key }), part.next, key]);
            else if (part.sig !== part.next) { cx.notify(part.view); part.sig = part.next; }
          }
          // A turn that fails takes the views it made with it: they are shown from the next turn on.
          if (made.length) await cx.sleep(0);
          // A drawing in the meantime may have let go of its row: its view is released, not kept.
          for (const [part, view, sig, key] of made) if (this.rows.get(key) === part) Object.assign(part, { view, sig }); else view.release();
          // An icon or image that loads after a view's first frame shows only when it is drawn again.
          // Only a view still listed: telling a released one to draw fails the turn, and Herdr then releases what that turn made.
          if (made.length) cx.timer.after(500, cx => { for (const [part, view, , key] of made) if (this.rows.get(key) === part && part.view === view) cx.notify(view); });
          if (this.agents.gone.length) { this.past.closed.push(...this.agents.gone.splice(0)); this.again = true; }
          this.agents.read(cx);
          // A changed row was drawn with the list, and has its view from the next drawing on.
          if (this.again) cx.notify();
          this.again = false;
        } catch {
          // Whatever went wrong, no view is trusted: all are drawn in place, and made again.
          failed++;
          for (const part of this.rows.values()) try { part.view?.release(); } catch {}
          this.rows.clear();
          cx.notify();
        }
      }
      this.wake = null;
    });
  }

  // A row's view, once it shows what `sig` says; until then (one frame) the row is drawn here.
  row(key, sig, build) {
    if (!this.wake) return build();
    let row = this.rows.get(key);
    if (row?.used) return build(); // asked for twice: a view can be shown once
    if (!row) this.rows.set(key, row = {});
    row.used = true; row.next = this.look + sig.join("\u0001");
    // A space's rows are asked for while it is drawn: they are its own, and in use whenever its view is.
    row.build = !key.startsWith("group-") ? build : () => { const outer = this.inner; this.inner = row.inner = []; try { return build(); } finally { this.inner = outer; } };
    this.inner?.push(key);
    if (row.view && row.sig === row.next) {
      for (const inner of row.inner ?? []) { const part = this.rows.get(inner); if (part) part.used = true; }
      return row.view;
    }
    this.due = true;
    return row.build();
  }

  button(t, id, glyph, label, action) {
    return h_flex().id(id).size(26).flex_none().items_center().justify_center().rounded(7)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected)).cursor_pointer().tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action).child(icon(glyph, 15));
  }

  top(t, narrow, mac, width) {
    const lights = mac && !window()?.fullscreen; // the window's buttons, at the left of this row
    const fold = formatShortcut(keys().find(k => k.section === "global" && k.action === "my-tabs.sidebar")?.keys, mac);
    const toggle = this.button(t, "sheet-sidebar-toggle", "sidebar", `${narrow ? "Expand sidebar" : sidebarMode() === "hide" ? "Hide sidebar" : "Fold sidebar"}${fold ? ` · ${fold}` : ""}`, toggleSidebar);
    if (narrow) {
      const rail = h_flex().size_full().justify_center();
      return lights && window()?.titlebar === "none" ? rail : rail.pt(11).items_center().child(toggle);
    }
    // pt(11): in line with the tab labels. The logo is centred on the sidebar, whatever is at its ends.
    return h_flex().size_full().relative().pt(11).pr(8).items_center().justify_end()
      .when(!lights || width >= 240, el => el.child(h_flex().absolute().inset_0().pt(11).gap(8).items_center().justify_center()
        .child(image("frame/welcome/herdr.png").size(22).rounded(5).flex_none())
        .child(div().text_size(16).font_medium().text_color(t.foreground).child("Herdr"))))
      .child(toggle);
  }

  title(t, needs) {
    return h_flex().gap(6).items_center().child("Spaces")
      .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`)));
  }

  heading(t, title) {
    return h_flex().h(34).flex_none().pl(8).items_center().justify_between()
      .text_size(11.5).font_medium().text_color(t.dim).child(title);
  }

  // Herdr's own "New space" opens the folder you are in, a second time: this asks which, and goes
  // to its space if it has one.
  newSpace(cx) {
    cx.spawn(async () => {
      try {
        const folder = (await pickFolder({ prompt: "Open Space" }))?.replace(/(.)\/+$/, "$1");
        if (!folder) return;
        const open = places(this.spaces.git).find(({ dir }) => dir === folder);
        if (open) run("space.select", { id: open.id }); else run("space.new", { folder, machine: "" });
      } catch (e) { notify({ title: "Couldn't open the space", body: String(e?.message ?? e), level: "error" }); }
    });
  }

  revealSpace() {
    if (this.spaces.activeAt >= 0) this.scroll.scroll_to_item(this.spaces.activeAt);
  }

  cancelSpaceDrag(cx) {
    if (this.spaces.pressed === null) return;
    this.spaces.pressed = this.spaces.over = null;
    cx.notify();
  }

  spaceList(t, narrow) {
    const allSpaces = spaces(), ids = allSpaces.map(s => s.id), current = allSpaces.find(s => s.active)?.id;
    // The last drawing threw, maybe at a view Herdr had released: this one draws every row in place, and they are made again.
    if (this.drawing) { this.lost = [...this.lost ?? [], ...[...this.rows.values()].map(row => row.view).filter(Boolean)]; this.rows.clear(); }
    this.drawing = true;
    for (const row of this.rows.values()) row.used = false;
    this.due = Boolean(this.lost?.length);
    this.look = Object.values(t).join(); // a theme's colors are in each row
    const others = narrow ? [] : shells(), allClosed = ids.every(id => this.spaces.closed.has(id)), needs = agents().filter(a => a.status === "blocked").length;
    const inside = this.agents.inside(t, narrow), past = narrow ? new Map() : this.past.bySpace(this.spaces.git);
    const shellsOf = Map.groupBy(others, p => p.space), minute = Math.floor(Date.now() / 60000);
    const shellSig = p => [p.terminal, p.pane, p.tab, p.label, p.shown, p.cwd ?? p.title, p.program?.key];
    const spaceRows = this.spaces.rows(t, narrow, allSpaces, { ...inside,
      // The minute for the ages (they move with nothing else), and past.memo for a space's past sessions.
      sig: id => [minute, this.past.memo.n, this.past.open.has(id)].concat(inside.sig(id), ...(shellsOf.get(id) ?? []).map(shellSig)),
      focused: id => inside.focused(id) || others.some(p => p.space === id && p.shown),
      rows: (id, tree) => [...inside.rows(id, tree), ...(shellsOf.get(id) ?? []).map(p => this.row(`shell-${p.terminal}`, shellSig(p).concat(tree), () => shellRow(t, p, indentOf(tree)))),
        ...this.past.rows(t, id, past.get(id) ?? [], indentOf(tree))] });
    if (this.due || this.agents.due || [...this.rows.values()].some(row => !row.used)) this.wake?.();
    if (current !== this.revealed || this.spaces.activeAt !== this.revealedAt || this.narrow !== narrow) {
      this.revealed = current;
      this.revealedAt = this.spaces.activeAt;
      this.narrow = narrow;
      this.revealSpace();
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") this.cancelSpaceDrag(cx);
      })
      .child(this.row("heading", [narrow, needs, allClosed, current, ids], () => this.heading(t, narrow ? "" : this.title(t, needs)).mt(1).mx(narrow ? 0 : 8)
        .when(narrow, el => el.justify_center().pl(0))
        .child(h_flex().flex_none().gap(2)
          .when(!narrow, el => el
            .child(this.button(t, "sheet-only", "space-agents/only", "Fold all but the current space", (_e, cx) => { this.spaces.close(ids.filter(id => id !== current)); this.spaces.redraw(cx); }))
            .child(this.button(t, "sheet-fold", "space-agents/fold", allClosed ? "Unfold all" : "Fold all", (_e, cx) => { this.spaces.close(allClosed ? [] : ids); this.spaces.redraw(cx); })))
          .child(this.button(t, "sheet-new-space", "plus", "New space…", (_e, cx) => this.newSpace(cx))))))
      .child(v_flex().id("sheet-spaces").flex_1().min_h(0).gap(narrow ? 6 : 2).px(narrow ? 0 : 8)
        .overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .on_size_change((_size, cx) => {
          if (this.spaces.activeAt < 0) return;
          this.revealSpace();
          cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => this.cancelSpaceDrag(cx))
        .children(spaceRows))
      .when(narrow, el => el.child(h_flex().h(28).flex_none().items_center().justify_center()
        .child(div().id("space-agents-expand").text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Expand sidebar")
          .on_click(toggleSidebar).child("»"))));
  }

  render() {
    const root = layout(), node = findNode(root, SIDEBAR.id), width = node?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    if (this.part !== "top") try { drawing = {}; const list = this.spaceList(theme(), !expanded(width)); this.drawing = false; return list; } finally { drawing = null; }
    rememberWidth(root, node);
    return this.top(theme(), !expanded(width), window()?.platform === "macos", width);
  }
}
