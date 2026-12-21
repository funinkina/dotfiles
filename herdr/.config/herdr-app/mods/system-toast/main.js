// Herdr's `toast`, except that an agent's alert (it finished, or needs you, while you weren't
// looking) goes to macOS, through the app claude/.claude/make-notifier.sh builds. Click it to go to
// the agent. The rest, and the alerts too if that app is missing, are shown here as before.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, agents, checking, exec, home, appHome } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

export default class Toast extends View {
  init(_props, cx) {
    const { title, body, action, overlay } = props() ?? {}, agent = action?.args?.terminal;
    if (!agent || checking()) return;
    this.sent = true;
    // The session's name, without the status sign a program puts before it.
    const name = agents().find((a) => a.address === agent)?.title?.replace(/^[^\p{L}\p{N}]+/u, "");
    cx.spawn(async (cx) => {
      // What it asks or said last. A terminal on another machine has its transcript there.
      const said = agent.includes("/") ? null : await exec("sh", [`${appHome()}/mods/subagents/scan.sh`, "last", agent], { timeout: 3000 }).catch(() => null);
      const text = said?.stdout.trim();
      // No sound: Herdr plays its own.
      const r = await exec(`${home()}/Applications/ClaudeNotifier.app/Contents/MacOS/terminal-notifier`, [
        "-title", name || title, ...(text ? ["-subtitle", title, "-message", text] : ["-message", name ? `${title} · ${body}` : body || " "]), "-group", `herdr-${agent}`, "-activate", "dev.herdr.app",
        "-execute", `${quote(`${home()}/.local/bin/herdr-app`)} do ${action.name} ${quote(JSON.stringify(action.args))}`,
      ], { timeout: 5000 }).catch(() => null);
      if (r?.code === 0) return closeOverlay(overlay);
      this.sent = false;
      cx.notify();
    });
  }

  render(cx) {
    if (this.sent) return div();
    const t = theme();
    const p = props() ?? {};
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
