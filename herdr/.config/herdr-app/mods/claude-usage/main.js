// Claude's 5-hour and weekly limits, and Fable's own weekly one. ~/.claude/statusline.sh saves them to ~/.cache/claude-limits,
// so they move whenever any Claude session replies.
import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { home, layout, readTextFile, theme, window } from "herdr";

const FILE = `${home()}/.cache/claude-limits`;
const HOUR = 3600e3, LENGTH = { "5h": 5 * HOUR, "7d": 7 * 24 * HOUR, Fable: 7 * 24 * HOUR };
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function parse(text, now) {
  return Object.keys(LENGTH).map((name) => {
    const [, used, resets] = (text ?? "").split("\n").map((l) => l.split(" ")).find((l) => l[0] === name) ?? [];
    const left = resets * 1000 - now;
    // Past its reset, a window only starts again with the next message.
    if (!(left > 0)) return { name, used: resets ? 0 : null };
    return { name, used: Math.floor(used), elapsed: Math.min(100, Math.max(0, 100 * (1 - left / LENGTH[name]))), resets: new Date(resets * 1000), left };
  });
}

export function until(ms) {
  const m = Math.ceil(ms / 60e3), h = Math.floor(m / 60);
  return h >= 24 ? `${Math.floor(h / 24)}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
}

export function clock(date, now) {
  const time = [date.getHours(), date.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
  return date.toDateString() === new Date(now).toDateString() ? time : `${DAYS[date.getDay()]} ${time}`;
}

function width(node) {
  if (node?.id === "sidebar") return node.size?.px;
  for (const child of node?.children ?? []) { const px = width(child); if (px) return px; }
}

export default class ClaudeUsage extends View {
  init(_props, cx) {
    this.read(cx);
    cx.timer.every(5000, (cx) => { if (window()?.visible !== false) this.read(cx); });
  }

  read(cx) {
    cx.spawn(async (cx) => {
      const text = await readTextFile(FILE).catch(() => this.text), now = Date.now();
      // The marks of time gone move slowly: once a minute shows them.
      if (text === this.text && now - this.drawn < 60000) return;
      this.text = text; this.drawn = now;
      cx.notify();
    });
  }

  limit(t, { name, used, elapsed, resets, left }, now) {
    const color = used >= 85 ? t.ansi1 : used >= 60 ? t.ansi3 : t.ansi2;
    return h_flex().id(`limit-${name}`).gap(8).items_center()
      .tooltip(resets ? `Resets ${clock(resets, now)}, in ${until(left)} · ${Math.round(elapsed)}% of the time gone` : used === null ? "No data yet" : "Starts with your next message")
      .child(div().w(34).flex_none().text_color(t.muted).child(name))
      .child(div().relative().flex_1().h(6).rounded(3).bg(t.selected)
        .child(div().h_full().w(`${Math.min(100, used ?? 0)}%`).rounded(3).bg(color))
        .when(Boolean(resets), (e) => e.child(div().absolute().top(-3).left(`${elapsed}%`).w(2).h(12).rounded(1).bg(t.foreground))))
      .child(div().w(32).flex_none().text_right().text_color(t.foreground).child(used === null ? "–" : `${used}%`))
      .child(div().w(62).flex_none().whitespace_nowrap().text_right().text_size(11).text_color(t.dim).child(resets ? clock(resets, now) : ""));
  }

  render() {
    const t = theme(), now = Date.now(), limits = parse(this.text, now);
    if ((width(layout()) ?? 268) < 160) return v_flex().size_full().justify_center().items_center().gap(4).text_size(10.5).text_color(t.dim)
      .child(image("icons/claude.svg").size(14))
      .children(limits.map((l) => div().id(`limit-${l.name}`).tooltip(l.resets ? `Resets ${clock(l.resets, now)}` : "Claude usage").child(`${l.name} ${l.used ?? "–"}${l.used === null ? "" : "%"}`)));
    return v_flex().size_full().px(16).justify_center().gap(7).text_size(12).border_t(1).border_color(t.border)
      .child(h_flex().gap(7).items_center().text_size(11.5).font_medium().text_color(t.dim).child(image("icons/claude.svg").size(14)).child("Claude usage"))
      .children(limits.map((l) => this.limit(t, l, now)));
  }
}
