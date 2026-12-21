// Herdr's pane header, plus a Claude session's context and prompt cache, which
// ~/.claude/statusline.sh saves to ~/.cache/claude-context/<session>.
import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, spaces, props, run, theme, home, exec, appHome, window } from "herdr";

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function folder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function programInk(theme, background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  const black = (light + 0.05) / 0.05;
  const white = 1.05 / (light + 0.05);
  const ink = black >= white ? 0 : 255;
  const mix = weight => "#" + rgb.map(channel =>
    Math.round(channel + (ink - channel) * weight).toString(16).padStart(2, "0")
  ).join("");
  const foreground = mix(1);
  return {
    ...theme, foreground, muted: foreground, dim: mix(0.78), hover: mix(0.12),
    accent: foreground, working: foreground, blocked: foreground, done: foreground,
  };
}

const human = (n) => (n >= 1e6 ? `${Math.floor(n / 1e5) / 10}M` : n >= 1e3 ? `${Math.floor(n / 100) / 10}k` : String(n));

// "<used %> <tokens> <window> <past 200k> <cache expiry, 0 when cold, - unknown>" as [text, theme color] parts.
export function context(text, now) {
  const [pct, used, size, big, expires] = (text ?? "").trim().split(" ");
  if (!expires) return [];
  const left = expires * 1000 - now, minutes = Math.ceil(left / 60e3);
  return [
    [`${pct}%`, pct >= 85 ? "ansi1" : pct >= 60 ? "ansi3" : "ansi2"],
    [`${human(+used)}/${human(+size)}`, "muted"],
    ...(big === "true" ? [["›200k", "ansi3"]] : []),
    ...(expires === "-" ? [] : [left > 0 ? [`cache ${minutes}m`, left < 300e3 ? "ansi3" : "dim"] : ["cache cold", "ansi3"]]),
  ];
}

export default class Pane extends View {
  init(_props, cx) {
    this.pane = props()?.pane;
    this.read(cx);
    cx.timer.every(3000, (cx) => { if (window()?.visible !== false) this.read(cx); });
  }

  // Only here: a terminal on another machine ("machine/t2") has its file there.
  read(cx) {
    const p = panes().find((p) => p.pane === this.pane);
    const here = p?.app === "claude-code" && !p.terminal.includes("/");
    cx.spawn(async (cx) => {
      const text = here ? (await exec("sh", [`${appHome()}/mods/subagents/scan.sh`, "context", p.terminal]).catch(() => null))?.stdout : null;
      const parts = context(text, Date.now());
      if (JSON.stringify(parts) === JSON.stringify(this.context ?? [])) return;
      this.context = parts;
      cx.notify();
    });
  }

  render() {
    // Kept for the timer, where props() can be another copy's.
    const pane = this.pane = props()?.pane;
    const all = panes();
    const p = all.find(p => p.pane === pane);
    if (!p) return div();
    const base = theme();
    const background = p.program_background;
    const t = background ? programInk(base, background) : base;
    // A program that sets no title leaves the terminal's address ("t16", "t1k"): that isn't a name.
    const title = p.title && p.title !== p.terminal && !/^t\d\w*$/.test(p.title) ? p.title : null;
    // A mod's title is its folder's name: its tab says what it shows.
    const tab = p.mod && spaces().flatMap((s) => s.tabs).find((tab) => tab.id === p.tab)?.name;
    const name = p.name || tab || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || "terminal";
    const pic = icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(14)
      .gap(8)
      .items_center()
      .when(!background, el => el.bg(t.background))
      .text_size(12.5)
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))
      .when(p.zoomed, el => el.child(h_flex().id(`ph-zoomed-${pane}`).flex_none().h(20).px(7).gap(5).items_center().rounded(6)
        .bg(t.accent + "24").text_size(11).font_medium().text_color(t.accent).cursor_pointer()
        .hover(s => s.bg(t.accent + "38")).tooltip("Show all panes")
        .on_click((_e, cx) => { cx.stop_propagation(); run("pane.zoom", { pane }); })
        .child(svg("mods/pane/unzoom.svg").size(12))
        .child(`Zoomed · ${all.filter(o => o.tab === p.tab).length} panes`)))
      .child(div().flex_1().truncate().text_color(t.dim).child(p.branch ? `${folder(p.cwd)} · ${p.branch}` : folder(p.cwd)))
      .when(this.context?.length > 0, el => el.child(h_flex().id(`ph-context-${pane}`).min_w(0).overflow_hidden().gap(8).text_size(11.5)
        .tooltip("Context used, tokens, and how long the prompt cache stays warm")
        .children(this.context.map(([text, color]) => div().flex_none().text_color(background ? t.dim : t[color]).child(text)))))
      .when(st === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", el => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", el => el.child(div().size(7).flex_none().rounded(4).bg(t.done)));
  }
}
