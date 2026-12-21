// node test.mjs: an agent's alert goes to macOS, the rest stay in the app.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const none = () => null;
globalThis.fake = { agents: () => [{ address: "t1", title: "✳ fix Jo's bug" }], checking: () => false, home: () => "/h", appHome: () => "/a", run: none, theme: none };
const stubs = {
  "gpui-kit": "export class View {} export const div = () => 'nothing', image = null;",
  "gpui-base": "export const v_flex = null, h_flex = () => { throw new Error('drawn'); };",
  herdr: ["agents", "checking", "home", "appHome", "run", "theme", "props", "exec", "closeOverlay"].map((k) => `export const ${k} = (...a) => fake.${k}(...a);`).join("\n"),
};
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});
const { default: Toast } = await import("./main.js");

const show = async (props, code = 0, said = "") => {
  const out = { sent: null, closed: null }, toast = new Toast();
  Object.assign(fake, { props: () => ({ overlay: "o1", ...props }), closeOverlay: (id) => { out.closed = id; }, exec: async (cmd, args) => { if (cmd === "sh") return { stdout: said }; out.sent = args; if (code === null) throw new Error("missing"); return { code }; } });
  let work;
  toast.init({}, { notify() {}, spawn(run) { work = run(this); } });
  if (work) { assert.equal(toast.render(), "nothing"); await work; }
  if (!out.closed) assert.throws(() => toast.render(), /drawn/);
  return out;
};
const alert = (terminal) => ({ title: "Claude Code finished", body: "dotfiles / 1", action: { name: "agent.focus", args: { terminal } } });
const value = ({ sent }, name) => sent[sent.indexOf(name) + 1];

const named = await show(alert("t1"));
assert.equal(named.closed, "o1");
assert.deepEqual(["-title", "-message", "-group"].map((k) => value(named, k)), ["fix Jo's bug", "Claude Code finished · dotfiles / 1", "herdr-t1"]);
assert.equal(value(named, "-execute"), `'/h/.local/bin/herdr-app' do agent.focus '{"terminal":"t1"}'`);
const asked = await show(alert("t1"), 0, "Ship it?\n");
assert.deepEqual(["-title", "-subtitle", "-message"].map((k) => value(asked, k)), ["fix Jo's bug", "Claude Code finished", "Ship it?"]);
assert.equal(value(await show(alert("box/t1"), 0, "Not from here"), "-message"), "dotfiles / 1");
assert.equal(value(await show(alert("gone")), "-title"), "Claude Code finished");
assert.equal((await show(alert("t1"), null)).closed, null); // no notifier: in the app
assert.equal((await show(alert("t1"), 1)).closed, null);
assert.equal((await show({ title: "Couldn't open it" })).sent, null);
console.log("ok");
