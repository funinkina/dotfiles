import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Scrollbar, TextView, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { focused, exec, appHome, theme, window, props, run, settings, layout, shared } from "herdr";

const HERE = `${appHome()}/mods/subagents`, SCAN = `${HERE}/scan.sh`;
const lines = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
const scan = async (...args) => lines((await exec("sh", [SCAN, ...args])).stdout);

// The terminal in use; a shown replacement or an agent block counts.
const target = () => { const f = focused(); return f?.shown ?? f?.terminal ?? f?.agent ?? null; };

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = find(child, id); if (found) return found; }
}

// Whether this panel is the one open, in a layout that stacks them.
function open(id) {
  const root = layout(), body = find(root, "panel-body");
  return !body || (body.active === id && !find(root, "panel")?.hidden);
}

const ROW = 50, ROWS = 5, PICK = "subagents.pick";

// "claude-haiku-4-5-20251001" -> "Haiku 4.5"
export const modelName = (id) => id.replace(/^claude-|-\d{8}$/g, "").replace(/^[a-z]/, (c) => c.toUpperCase()).replace("-", " ").replace(/-/g, ".");

function elapsed(from, to) {
  const s = Math.max(0, Math.round((to - from) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m` : `${Math.floor(s / 86400)}d ${Math.floor(s / 3600) % 24}h`;
}

function mark(state, t) {
  if (state === "running") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
  const color = state === "done" ? t.ansi2 : state === "stopped" || state === "blocked" || state === "error" ? t.ansi1 : t.dim;
  return div().size(12).flex_none().flex().items_center().justify_center().child(div().size(6).rounded(3).bg(color));
}

function row({ state, title, detail, time, model, on }, t) {
  const line = (left, right) => h_flex().gap(8).items_center().child(left.flex_1().min_w(0).truncate()).child(div().flex_none().text_size(11).text_color(t.muted).child(right));
  return h_flex().h(ROW).px(8).py(5).gap(8).items_start().flex_none().rounded(7).cursor_pointer()
    .when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).active((s) => s.bg(t.selected))
    .child(div().pt(4).flex_none().child(mark(state, t)))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(line(div().text_color(t.foreground).child(title), time))
      .child(line(div().text_size(11).text_color(t.dim).child(detail), model ?? "")));
}

// The panel's frame: its title, how many run, and the list.
// `list` holds what the rows are of; `id`, `make` and `pick` give one's key, what its row says, and what a click does.
function panel(name, list, { id, make, pick }, running, empty, t) {
  const bare = props()?.bare === true;
  return v_flex().id(name).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
    .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
    .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
      .child(div().font_medium().child(name))
      .when(running > 0, (e) => e.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${running} running`))))
    // Only the rows in view are drawn, however many there are.
    .child(div().flex_none().p(6).border_b(1).border_color(t.border)
      .when(list.length > 0, (e) => e.child(div().relative().h(Math.min(list.length, ROWS) * ROW)
        .child(v_virtual_list(`${name}-rows`, list.length, ROW, (i) => id(list[i]), (range) => list.slice(range.start, range.end).map((item) => row(make(item), t))).size_full()
          .on_item_click((key, cx) => { const item = list.find((item) => id(item) === key); if (item) pick(item, cx); }))
        .child(Scrollbar.vertical(`${name}-rows`).absolute().inset_0())))
      .when(!list.length, (e) => e.child(div().p(8).text_color(t.dim).child(empty))));
}

const ago = (at, now) => `${elapsed(at, now).split(" ")[0]} ago`;
// Whether a list that reads the same must be drawn again: its times move while one runs, or ended a moment ago.
const moving = (list, now) => list.some((a) => a.state === "running" || now - (a.updated ?? a.ended ?? 0) < 90e3);

// The open subagent's steps, as a view of their own: its text is costly to lay out, and the list above is drawn far more often.
const PANELS = new Map();
class Steps extends View {
  init({ panel }) { this.panel = PANELS.get(panel); }
  render() { return this.panel.stepList(theme()); }
}

class Subagents {
  init(_props, cx) {
    this.agents = []; this.past = []; this.pastAt = 0; this.steps = []; this.open = null; this.loaded = null; this.follow = true;
    this.scroll = ScrollHandle.new();
    PANELS.set(`${PANELS.size}`, this);
    this.view = cx.new(Steps, { panel: `${PANELS.size - 1}` });
    this.refresh(cx);
  }

  // The steps' own view is drawn again when they, or what is said of the last one, changed.
  redraw(cx) {
    const live = this.agents.find((a) => a.file === this.open)?.state === "running", shown = `${this.loaded}|${this.open}|${live}`;
    if (shown !== this.shownSteps) { this.shownSteps = shown; this.live = live; cx.notify(this.view); }
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      const before = JSON.stringify([this.agents, this.error, this.open]);
      try {
        const rank = (a) => (a.state === "running" ? 0 : 1);
        // History costs more to read and rarely changes: once a minute.
        this.terminal = target() ?? this.terminal;
        const [{ session }, ...live] = await scan("live", this.terminal ?? "");
        if (session !== this.session) { this.session = session; this.pastAt = 0; this.past = []; this.agents = []; this.picked = null; this.show(null); }
        if (Date.now() - this.pastAt > 60e3) { this.past = await scan("past", this.terminal ?? ""); this.pastAt = Date.now(); }
        // By name: Claude moves a session's folder when it enters a worktree.
        const name = (a) => a.file.split("/").pop(), listed = new Set(live.map(name));
        this.agents = [...live, ...this.past.filter((a) => !listed.has(name(a)))].sort((a, b) => rank(a) - rank(b) || b.started - a.started);
        this.error = null;
        // One clicked in the sidebar, within the last 10 s.
        const want = shared(PICK);
        if (want?.at && want.at !== this.wanted && Date.now() - want.at < 10e3 && this.agents.some((a) => a.file === want.file)) {
          this.wanted = want.at; this.picked = want.file; this.show(want.file);
        }
        // Move on to the newest running one, unless the user picked this one or it's still going.
        const open = this.agents.find((a) => a.file === this.open);
        if (!open || (open.state !== "running" && this.picked !== this.open)) this.show(this.agents.find((a) => a.file)?.file ?? this.open);
        await this.load();
      } catch (e) { this.error = String(e); }
      this.loading = false;
      this.redraw(cx);
      if (JSON.stringify([this.agents, this.error, this.open]) !== before || moving(this.agents, Date.now())) cx.notify();
    });
  }

  async load() {
    const file = this.open, bytes = this.agents.find((a) => a.file === file)?.bytes, version = `${file}|${bytes}`;
    // One that dropped off the list keeps the steps it had.
    if (!file || bytes === undefined || version === this.loaded) return;
    const found = await scan("show", file);
    if (this.open !== file) return;
    const results = new Map(found.filter((s) => s.kind === "result").map((s) => [s.id, s]));
    const steps = found.filter((s) => s.kind !== "result").map((s) => (s.kind === "tool" ? { ...s, result: results.get(s.id) } : s));
    const view = this.scroll.viewport_size().height;
    this.follow = !this.loaded?.startsWith(`${file}|`) || this.scroll.offset().y + view >= this.scroll.content_size().height - 40;
    this.steps = steps; this.loaded = version;
    if (this.follow) this.scroll.scroll_to_item(steps.length - 1);
  }

  show(file) {
    if (this.open === file) return;
    this.open = file; this.steps = []; this.loaded = null;
  }

  pick({ file, terminal }, cx) {
    // Only Claude leaves a transcript to show here.
    if (!file) return run("terminal.peek", { terminal });
    this.picked = file;
    this.show(file);
    cx.spawn(async (cx) => {
      try { await this.load(); } catch (e) { this.error = String(e); }
      this.redraw(cx);
      cx.notify();
    });
    this.redraw(cx);
    cx.notify();
  }

  stepList(t) {
    return v_flex().id("subagent-steps").size_full().overflow_y_scroll().track_scroll(this.scroll).px(14).pb(14).gap(7)
      .children(this.steps.map((s, i) => this.step(s, i, this.live, t)));
  }

  step(s, i, live, t) {
    if (s.kind === "text" && s.who === "user") {
      return v_flex().w_full().flex_none().p(10).gap(4).rounded(8).bg(t.raised)
        .child(div().text_size(11).text_color(t.muted).child(i ? "Message" : "Task"))
        .child(div().w_full().text_color(t.muted).child(s.text.length > 3000 ? s.text.slice(0, 3000) + "…" : s.text));
    }
    if (s.kind === "text") return div().w_full().flex_none().py(2).child(TextView.markdown(`text-${i}`, s.text).raw_html(false).selectable(true));
    const failed = s.result?.error;
    return v_flex().w_full().flex_none().gap(2)
      .child(h_flex().w_full().gap(8).items_center()
        .child(mark(failed ? "error" : s.result ? "done" : live ? "running" : "stopped", t))
        .child(div().flex_none().font_medium().text_color(t.ansi4).child(s.name))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(s.text.replace(/\s+/g, " "))))
      .when(failed && Boolean(s.result.text), (e) => e.child(div().w_full().pl(20).text_size(11).text_color(t.ansi1).child(s.result.text)));
  }

  render() {
    const t = theme(), now = Date.now();
    const running = this.agents.filter((a) => a.state === "running").length;
    const shown = this.agents.find((a) => a.file === this.open);
    const about = (a) => [a.type, a.terminal && `terminal ${a.terminal}`].filter(Boolean).join(" · ");
    const make = (a) => ({ state: a.state, title: a.title, on: Boolean(a.file) && a.file === this.open,
      time: a.started ? elapsed(a.started, a.state === "running" ? now : a.updated) : "",
      detail: a.state === "running" && a.step ? a.step : [a.state, a.state !== "running" && a.updated && ago(a.updated, now), about(a)].filter(Boolean).join(" · "), model: modelName(a.model) });
    return panel("Subagents", this.agents, { id: (a) => a.terminal ?? a.file, make, pick: (a, cx) => this.pick(a, cx) }, running, this.error || (this.pastAt ? "No subagents in this session" : "Loading…"), t)
      .when(Boolean(shown), (e) => e.child(div().flex_none().px(14).py(7).truncate().text_size(11).text_color(t.dim)
        .child([about(shown), modelName(shown.model)].filter(Boolean).join(" · "))))
      .child(div().flex_1().min_h(0).child(this.view));
  }
}

const LINE = 17, SIZE = 11.5;

// Output lines cut to `columns`, as a terminal wraps them.
export function wrap(text, columns) {
  return text.replace(/\n$/, "").split("\n").flatMap((line) => {
    const chars = [...line.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 8 + 8))];
    const parts = [];
    for (let i = 0; i < chars.length || !i; i += columns) parts.push(chars.slice(i, i + columns).join(""));
    return parts;
  });
}

// The session's background shells, and the selected one's command and output.
class Shells {
  init(_props, cx) {
    this.shells = []; this.open = null; this.text = ""; this.loaded = null; this.columns = 50; this.lines = [];
    this.scroll = VirtualListScrollHandle.new();
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      const before = JSON.stringify([this.shells, this.error, this.open, this.loaded]);
      try {
        this.terminal = target() ?? this.terminal;
        const [{ session }, ...shells] = await scan("shells", this.terminal ?? "");
        if (session !== this.session) { this.session = session; this.picked = null; this.show(null); }
        this.shells = shells; this.read = true; this.error = null;
        // On to the newest running one, unless the user picked this one or it's still going.
        const open = shells.find((s) => s.id === this.open);
        if (!open || (open.state !== "running" && this.picked !== this.open)) this.show(shells[0]?.id ?? null);
        await this.load();
      } catch (e) { this.error = String(e?.message ?? e); }
      this.loading = false;
      if (JSON.stringify([this.shells, this.error, this.open, this.loaded]) !== before || moving(this.shells, Date.now())) cx.notify();
    });
  }

  async load() {
    const { id, file, bytes } = this.shells.find((s) => s.id === this.open) ?? {}, version = `${id}|${bytes}`;
    if (!id || version === this.loaded) return;
    const text = file ? (await exec("python3", [`${HERE}/shells.py`, "show", file])).stdout : "";
    if (this.open !== id) return;
    // Stays at the end while it is there, as a terminal does.
    const end = !this.loaded?.startsWith(`${id}|`) || this.scroll.offset().y + this.scroll.viewport_size().height >= this.scroll.content_size().height - 2 * LINE;
    this.text = text; this.loaded = version; this.lines = text ? wrap(text, this.columns) : [];
    if (end && this.lines.length) this.scroll.scroll_to_bottom();
  }

  show(id) {
    if (this.open === id) return;
    this.open = id; this.text = ""; this.lines = []; this.loaded = null; this.copied = false;
  }

  pick({ id }, cx) {
    this.picked = id;
    this.show(id);
    cx.spawn(async (cx) => {
      try { await this.load(); } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
    cx.notify();
  }

  // The panel's width in window pixels.
  fit(width, cx) {
    const columns = Math.max(20, Math.floor((width / (settings().zoom || 1) - 28) / (SIZE * 0.61)));
    if (columns === this.columns) return;
    this.columns = columns; this.lines = this.text ? wrap(this.text, columns) : [];
    cx.notify();
  }

  render() {
    const t = theme(), now = Date.now(), mono = settings().font_family ?? "JetBrains Mono", lines = this.lines;
    const state = (s) => (s.state === "error" && s.code !== null ? `exit code ${s.code}` : s.state);
    const make = (s) => ({ state: s.state, title: s.title, on: s.id === this.open, time: elapsed(s.started, s.ended ?? now),
      detail: [state(s), s.ended && ago(s.ended, now), s.subagent && "from a subagent"].filter(Boolean).join(" · ") });
    const shown = this.shells.find((s) => s.id === this.open);
    const empty = this.error || (this.read ? "No background shells in this session" : "Loading…");
    return panel("Shells", this.shells, { id: (s) => s.id, make, pick: (s, cx) => this.pick(s, cx) }, this.shells.filter((s) => s.state === "running").length, empty, t)
      .when(Boolean(shown), (e) => e
        .child(v_flex().id("shell-command").flex_none().max_h(110).overflow_y_scroll().mx(14).mt(10).px(10).py(7).rounded(8).bg(t.raised)
          .child(div().w_full().font_family(mono).text_size(SIZE).text_color(t.muted).child(shown.command || shown.title)))
        .child(h_flex().flex_none().px(14).pt(8).pb(4).gap(8).text_size(11).text_color(t.dim)
          .child(div().flex_1().child(lines.length ? "Output" : !shown.file ? "Its output is no longer on this computer" : shown.bytes && !this.loaded ? "Loading…" : "No output"))
          .when(lines.length > 0, (e) => e.child(div().id("shell-copy").flex_none().cursor_pointer().hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { cx.write_to_clipboard(this.text); this.copied = true; cx.notify(); }).child(this.copied ? "Copied" : "Copy")))))
      .child(div().id("shell-output").flex_1().min_h(0).relative().on_size_change(({ width }, cx) => this.fit(width, cx))
        .when(lines.length > 0, (e) => e
          .child(v_virtual_list("shell-lines", lines.length, LINE, String, (range) => lines.slice(range.start, range.end).map((line) =>
            div().h(LINE).px(14).whitespace_nowrap().font_family(mono).text_size(SIZE).text_color(t.foreground).child(line || " "))).size_full().track_scroll(this.scroll))
          .child(Scrollbar.vertical("shell-lines").viewport_from_layout().absolute().inset_0())));
  }
}

// One mod for both panels, which look alike: props { part: "shells" } is the second.
export default class Panel extends View {
  init(_props, cx) {
    this.id = props()?.part ?? "subagents";
    this.part = this.id === "shells" ? new Shells() : new Subagents();
    this.part.init(_props, cx);
    cx.timer.every(1500, (cx) => { if (window()?.visible !== false && open(this.id)) this.part.refresh(cx); });
  }

  render(cx) {
    const shown = open(this.id), pick = this.id === "subagents" && shared(PICK)?.at;
    if (shown && (this.shown === false || (pick && pick !== this.pick))) this.part.refresh(cx);
    this.pick = pick;
    this.shown = shown;
    return this.part.render();
  }
}
