import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, checking, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, layoutOptions, settings, focused, exec, appHome, agents, nextCommand, notify, setBadge } from "herdr";

// Herdr's sidebar.js, inlined: an import can't cross a stow link.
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


// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

// The agents waiting for you: those that need you, then those that finished unseen, longest wait first.
const WAITING = ["blocked", "done"];
export const waiting = (list) => list.filter(a => WAITING.includes(a.status))
  .sort((a, b) => WAITING.indexOf(a.status) - WAITING.indexOf(b.status) || a.since - b.since);

export default class Tabs extends View {
  init(_props, cx) {
    // Opened as the popup listing tabs scrolled out of view.
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    // Or as a tab's right-click menu.
    if (props()?.target) {
      this.menu = { target: props().target, at: 0, focus: cx.focus_handle() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
    this.running = { subagents: 0, shells: 0 };
    this.closing = new Set();
    this.count(cx);
    // Only while something may run: a session that waits starts nothing.
    cx.timer.every(2500, cx => { this.watch(); if (window()?.visible !== false && (this.busy || this.running.subagents || this.running.shells)) this.count(cx); });
    if (checking()) return;
    // Here, not in the sidebar: a hidden mod gets no commands, and the tab bar always shows.
    cx.spawn(async cx => {
      for (;;) this.jump(await nextCommand(), cx);
    });
  }

  // The Dock icon's count, and the last two agents in use.
  watch() {
    if (checking()) return;
    const list = agents(), badge = String(waiting(list).length || "");
    if (badge !== this.badge) setBadge(this.badge = badge);
    const now = list.find(a => a.focused)?.address;
    if (now && now !== this.agent) [this.previous, this.agent] = [this.agent, now];
  }

  jump(command, cx) {
    if (command.startsWith("close")) return this.close(command, cx);
    // From the sidebar's subagent rows, which have no panel of their own to open.
    if (command === "panel-subagents") return this.choosePanel(spaces().find(s => s.active), "subagents", cx);
    // ⌘B: fold the sidebar to its rail, or open it again, as its button does.
    if (command === "sidebar") return toggleSidebar();
    this.watch();
    const list = agents();
    let to;
    if (command === "waiting") {
      const queue = waiting(list);
      to = queue[(queue.findIndex(a => a.focused) + 1) % queue.length];
      if (!to || to.focused) return notify({ title: to ? "No other agent is waiting for you" : "No agent is waiting for you" });
    } else if (command === "back") {
      // From a file's tab: the agent you left for it.
      to = list.find(a => a.address === (list.some(b => b.focused) ? this.previous : this.agent));
    }
    if (to) run("pane.focus", { pane: to.pane });
  }

  // "close-<tab>", "close" (the tab in use) or "close-pane" (the pane in use). A new terminal in the same
  // folder takes the place of an agent's tab, and of a space's last one: Herdr closes the space with it.
  async close(command, cx) {
    const all = spaces(), here = all.find(s => s.active)?.tabs.find(tab => tab.active);
    if (command === "close-pane" && here?.panes !== 1) return run("pane.close");
    const id = ["close", "close-pane"].includes(command) ? here?.id : command.slice("close-".length);
    const space = all.find(s => s.tabs.some(tab => tab.id === id));
    if (!space || this.closing.has(id)) return; // a second press must not open a second one
    const tab = space.tabs.find(tab => tab.id === id);
    if (space.tabs.length === 1 || tab.panes === 1 && agents().some(a => a.tab === id)) {
      // Gone from the bar at once: the new tab takes a process to make (run() doesn't say which tab it made; the command line does).
      this.closing.add(id);
      cx?.notify();
      let made;
      this.placing = (this.placing ?? 0) + 1; // the new tab takes this one's place, not the end
      // The folder may be gone (a removed worktree): then Herdr chooses.
      for (const folder of [panes().find(p => p.tab === id && p.cwd)?.cwd ?? space.folder, undefined]) {
        made = await exec("herdr-app", ["do", "tab.new", JSON.stringify({ space: space.id, folder, focus: space.active && tab.active })]).catch(e => ({ code: 1, stderr: String(e) }));
        if (made.code === 0) break;
      }
      if (made.code !== 0) { this.placing--; this.closing.delete(id); cx?.notify(); return notify({ title: "Couldn't close the tab", body: made.stderr, level: "error" }); }
      // Where the tab is now: it may have been moved while the new one opened.
      const at = spaces().find(s => s.id === space.id)?.tabs.find(tab => tab.id === id)?.index ?? tab.index;
      let fresh; try { fresh = JSON.parse(made.stdout).tab; } catch {}
      if (fresh && space.tabs.length > 1) run("tab.move", { id: fresh, index: at });
      this.placing--;
    }
    run("tab.close", { id });
    // A close that was refused: the tab is shown again. (One that is gone has left `closing` already.)
    cx?.timer.after(2000, cx => { if (this.closing.delete(id)) cx.notify(); });
  }

  // A new tab goes last, whichever tab was in use (Herdr puts one opened in view next to it). Only in a space
  // seen before: the tabs of a new space, or those there at start, stay where they are.
  toEnd(cx) {
    const seen = this.seen ??= new Map(); // space -> its tab ids
    for (const s of spaces()) {
      const known = seen.get(s.id);
      seen.set(s.id, new Set(s.tabs.map(tab => tab.id)));
      if (!known || this.placing) continue;
      for (const tab of s.tabs) if (!known.has(tab.id) && tab.index !== s.tabs.length) cx.timer.after(0, () => run("tab.move", { id: tab.id, index: s.tabs.length }));
    }
  }

  // How many subagents and shells the session in use has running: asked when it starts or stops working, and while any run.
  count(cx) {
    if (this.counting) return;
    const f = focused();
    this.terminal = f?.shown ?? f?.terminal ?? f?.agent ?? this.terminal;
    const claude = agents().some(a => a.address === this.terminal && a.app === "claude-code");
    if (!claude) { if (this.running.subagents || this.running.shells) { this.running = { subagents: 0, shells: 0 }; cx.notify(); } return; }
    this.counting = true;
    cx.spawn(async cx => {
      const [subagents = 0, shells = 0] = (await exec("sh", [`${appHome()}/mods/subagents/scan.sh`, "counts", this.terminal]).catch(() => null))?.stdout.split(" ").map(Number) ?? [];
      this.counting = false;
      const now = focused(), shown = now?.shown ?? now?.terminal ?? now?.agent ?? this.terminal;
      if (shown !== this.terminal) return this.count(cx); // another session came into use meanwhile: its counts, not these
      if (subagents !== this.running.subagents || shells !== this.running.shells) { this.running = { subagents, shells }; cx.notify(); }
    });
  }

  // The scroll position only settles after layout: look once things have moved.
  measure(cx) {
    if (!this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, cx => {
      this.measuring = null;
      // Size observers schedule a fresh measurement when the strip gets space.
      const next = this.hidden(), key = e => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
    });
  }

  // Tabs at least partly scrolled out of view on each side, nearest first.
  hidden() {
    const off = this.scroll.offset().x, view = this.scroll.viewport_size().width;
    const left = [], right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The first space follows the saved layout clicks. Only a space switch
  // restores a panel from the tab row's own store.
  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    const stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  // Herdr's own menu closes the space with its last tab.
  renderTabMenu(t) {
    const { target: { id, space }, at, focus } = this.menu;
    const items = [["Rename", "square-pen", "tab.rename", { id }], ["New tab", "plus", "tab.new", { space }], ["Close", "x", `my-tabs.close-${id}`]];
    const close = () => closeOverlay(props().overlay), pick = ([, , command, args]) => { close(); run(command, args); };
    return v_flex().id("tab-menu").track_focus(focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if (e.key === "enter") pick(items[at]);
        else if (e.key === "up" || e.key === "down") this.menu.at = (at + (e.key === "down" ? 1 : items.length - 1)) % items.length;
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(items.map((item, i) => h_flex().id(`tab-menu-${i}`).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
        .when(i === at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).active(s => s.bg(t.selected)).on_click(() => pick(item))
        .child(svg(`mods/workspace-chrome/${item[1]}.svg`).size(14).flex_none().text_color(t.muted)).child(item[0])));
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const tabs = (spaces().find(s => s.active)?.tabs ?? []).filter(tab => this.menu.ids.includes(tab.id));
    const pick = tab => { close(); run("tab.select", { id: tab.id }); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
        const program = lead?.program;
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).active(s => s.bg(t.selected)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
          .when(tab.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])));
      }));
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.menu.target ? this.renderTabMenu(t) : this.renderMenu(t);
    this.watch();
    this.toEnd(cx);
    const space = spaces().find(p => p.active);
    // A tab being closed is gone at once; its id is forgotten once Herdr has closed it.
    const live = new Set(spaces().flatMap(s => s.tabs.map(tab => tab.id)));
    for (const id of this.closing) if (!live.has(id)) this.closing.delete(id);
    const shown = (space?.tabs ?? []).filter(tab => !this.closing.has(tab.id));
    // The session in use, and whether it works: its counts are asked again when either changes.
    const f = focused(), now = f?.shown ?? f?.terminal ?? f?.agent ?? this.terminal, working = agents().some(a => a.address === now && a.status === "working");
    if (now !== this.terminal || working !== this.busy) { this.terminal = now; this.busy = working; cx.timer.after(0, cx => this.count(cx)); }
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const enabled = ["files", "changes", "pulls", "shells", "subagents"];
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 8; // ends with the panel under it
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - left - right - restore - captionWidth - 28;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = 64 + 86 + 76 + 96 + 122 + 4 * 2;
    const iconWidths = enabled.length * 32 + 4 * 2;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/my-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const item = (c, i) => {
      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);
      const program = lead?.program;
      const name = label(c, lead);
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const tab = h_flex().id(`tab-${c.id}`).h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!programSheet, el => el.hover(s => s.bg(t.hover)).active(s => s.bg(t.selected)))
        .text_color(ink)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (!from) return; // the press was on the close button
          if (from !== c.id && this.shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_hover((on, cx) => { if (on) this.hovered = c.id; else if (this.hovered === c.id) this.hovered = null; cx.notify(); })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "my-tabs", kind: "popup", width: 200, height: 103, props: { target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        // Its room is kept on every tab, so that none grows under the pointer.
        // A click's cx ends at close()'s first await, so it runs in a task of its own.
        .when(!squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().opacity(c.active || this.hovered === c.id ? 1 : 0).text_color((c.active && closeInk) || t.dim).hover(s => s.text_color(ink))
          .accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); cx.spawn(cx => this.close(`close-${c.id}`, cx)); }).child(svg("mods/pane/close.svg").size(12))));
      return h_flex().id(`tab-slot-${c.id}`).relative().h(TAB_HEIGHT).items_start().flex_none()
        .when(c.active && !compact, el => el.px(9))
        // A rename or status dot on this or an earlier tab can push the active one out.
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .child(tab)
        .when(c.active && !compact, el => el.child(foot("left").left(0)))
        .when(c.active && !compact, el => el.child(foot("right").right(0)));
    };
    this.shown = shown;
    const ids = new Set(shown.map(tab => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id)), hiddenRight = this.edges.right.filter(id => ids.has(id));
    // How many tabs are off that side; a click lists them.
    const more = (side, hidden) => div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center().when(side === "left", el => el.mr(4)).when(side === "right", el => el.ml(4).mr(6))
      .child(h_flex().id(`more-${side}`).h(22).px(7).items_center().rounded(11).text_size(11.5).font_medium()
        .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected))
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "my-tabs", kind: "popup", width: 220,
          height: Math.min(310, hidden.length * 31 + 10), props: { hidden } }))
        .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    const rect = () => PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = side => div().absolute().top(0).h_full().w(36).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect(), Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, enabled, cx);
    const panelButton = (id, name, icon, count = this.running[id]) => {
      const running = this.running[id], label = count ? `${name} ${count}` : name;
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).active(s => s.bg(t.selected)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(running ? svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.working).spin(900) : svg(icon).size(14))
        .when(panelLabels, el => el.child(label));
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    const bar = h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.measure(cx); })
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).active(s => s.bg(t.selected)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0, el => el.child(fade("left")))
        .when(hiddenRight.length > 0, el => el.child(fade("right"))))
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .child(div().flex_1())
      // In the middle of the bar, unlike the tabs, which stand on the sheet.
      .child(h_flex().h_full().flex_none().items_center().gap(2)
        .when(panelIcons, el => el.child(panelButton("subagents", "Subagents", "mods/subagents/subagents.svg")))
        .when(panelIcons, el => el.child(panelButton("shells", "Shells", "mods/subagents/shells.svg")))
        .when(panelIcons, el => el.child(panelButton("pulls", "PRs", "mods/pulls/pulls.svg", shared("pulls.mine"))))
        .when(panelIcons, el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        .when(panelIcons, el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
    return bar;
  }
}
