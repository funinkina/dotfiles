import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView } from "gpui-base";
import { focused, exec, appHome, theme, window, props, run } from "herdr";

const SCAN = `${appHome()}/mods/subagents/scan.sh`;
const lines = (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
const scan = async (...args) => lines((await exec("sh", [SCAN, ...args])).stdout);

// The terminal in use; a shown replacement or an agent block counts.
const target = () => { const f = focused(); return f?.shown ?? f?.terminal ?? f?.agent ?? null; };

function elapsed(from, to) {
  const s = Math.max(0, Math.round((to - from) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m` : `${Math.floor(s / 86400)}d ${Math.floor(s / 3600) % 24}h`;
}

export default class Subagents extends View {
  init(_props, cx) {
    this.agents = []; this.past = []; this.pastAt = 0; this.steps = []; this.open = null; this.loaded = null; this.follow = true;
    this.scroll = ScrollHandle.new();
    this.refresh(cx);
    cx.timer.every(1500, (cx) => { if (window()?.visible !== false) this.refresh(cx); });
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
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
        // Move on to the newest running one, unless the user picked this one or it's still going.
        const open = this.agents.find((a) => a.file === this.open);
        if (!open || (open.state !== "running" && this.picked !== this.open)) this.show(this.agents.find((a) => a.file)?.file ?? this.open);
        await this.load();
      } catch (e) { this.error = String(e); }
      finally { this.loading = false; cx.notify(); }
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
      cx.notify();
    });
    cx.notify();
  }

  mark(state, t) {
    if (state === "running") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
    const color = state === "done" ? t.ansi2 : state === "stopped" || state === "blocked" || state === "error" ? t.ansi1 : t.dim;
    return div().w(12).flex_none().flex().justify_center().child(div().size(6).rounded(3).bg(color));
  }

  row({ id, state, title, detail, time, on, pick }, t) {
    return h_flex().id(`agent-${id}`).px(8).py(5).gap(8).items_start().flex_none().rounded(7).cursor_pointer()
      .when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => pick(cx))
      .child(div().pt(3).flex_none().child(this.mark(state, t)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_color(t.foreground).child(title))
        .child(div().truncate().text_size(11).text_color(t.dim).child(detail)))
      .child(div().flex_none().text_size(11).text_color(t.muted).child(time));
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
        .child(this.mark(failed ? "error" : s.result ? "done" : live ? "running" : "stopped", t))
        .child(div().flex_none().font_medium().text_color(t.ansi4).child(s.name))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(s.text.replace(/\s+/g, " "))))
      .when(failed && Boolean(s.result.text), (e) => e.child(div().w_full().pl(20).text_size(11).text_color(t.ansi1).child(s.result.text)));
  }

  render() {
    const t = theme(), bare = props()?.bare === true, now = Date.now();
    const running = this.agents.filter((a) => a.state === "running").length;
    const shown = this.agents.find((a) => a.file === this.open);
    const about = (a) => [a.type, a.model, a.terminal && `terminal ${a.terminal}`].filter(Boolean).join(" · ");
    const rows = this.agents.map((a) => ({ id: a.terminal ?? a.file, state: a.state, title: a.title, on: Boolean(a.file) && a.file === this.open,
      time: a.started ? elapsed(a.started, a.state === "running" ? now : a.updated) : "",
      detail: a.state === "running" && a.step ? a.step : [a.state, a.state !== "running" && a.updated && `${elapsed(a.updated, now).split(" ")[0]} ago`, about(a)].filter(Boolean).join(" · "), pick: (cx) => this.pick(a, cx) }));
    return v_flex().id("subagents").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .child(div().font_medium().child("Subagents"))
        .when(running > 0, (e) => e.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${running} running`))))
      .child(v_flex().id("subagent-list").flex_none().max_h(240).overflow_y_scroll().p(6).border_b(1).border_color(t.border)
        .children(rows.map((r) => this.row(r, t)))
        .when(!rows.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.pastAt ? "No subagents in this session" : "Loading…")))))
      .when(Boolean(shown), (e) => e.child(div().flex_none().px(14).py(7).truncate().text_size(11).text_color(t.dim)
        .child(about(shown))))
      .child(v_flex().id("subagent-steps").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).px(14).pb(14).gap(7)
        .children(this.steps.map((s, i) => this.step(s, i, shown?.state === "running", t))));
  }
}
