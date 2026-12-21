// node test.mjs: the Dock badge, and the keys to the agent that waits for you and back.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const used = "spaces panes checking run openOverlay closeOverlay props theme window shared setShared layout layoutOptions settings focused exec appHome agents nextCommand notify setBadge".split(" ");
const stubs = {
  "gpui-kit": "export class View {} export const div = 0, svg = 0, image = 0, PathBuilder = 0, Background = 0;",
  "gpui-base": "export const Button = 0, h_flex = 0, v_flex = 0, ScrollHandle = 0;",
  herdr: used.map((name) => `export const ${name} = (...a) => fake.${name}?.(...a);`).join("\n"),
};
registerHooks({
  resolve: (name, ctx, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, ctx)),
  load: (url, ctx, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, { ...ctx, format: "module" })),
});
const { default: Tabs } = await import("./main.js");

let list = [], at = null, did = [];
const agent = (address, status, since) => ({ address, pane: `p-${address}`, status, since });
globalThis.fake = {
  agents: () => list.map((a) => ({ ...a, focused: a.address === at })), checking: () => false,
  run: (name, { pane }) => { at = pane.slice(2); did.push(at); }, notify: ({ title }) => did.push(title), setBadge: (text) => did.push(`badge ${text}`),
};
const tabs = new Tabs(), go = (command) => { did = []; tabs.jump(command); tabs.watch(); return did; };

list = [agent("a", "idle", 1), agent("b", "done", 2), agent("c", "blocked", 9), agent("d", "blocked", 5), agent("e", "working", 3)]; at = "a";
assert.deepEqual(go("waiting"), ["badge 3", "d"]); // needs you before finished, longest wait first
assert.deepEqual(go("waiting"), ["c"]);
assert.deepEqual(go("waiting"), ["b"]);
assert.deepEqual(go("waiting"), ["d"]);
assert.deepEqual([go("back"), go("back")], [["b"], ["d"]]);
at = null; tabs.watch(); // in a file's tab
assert.deepEqual(go("back"), ["d"]);
list = [agent("d", "blocked", 5)];
assert.deepEqual(go("waiting"), ["badge 1", "No other agent is waiting for you"]);
list = [agent("d", "idle", 5)];
assert.deepEqual(go("waiting"), ["badge ", "No agent is waiting for you"]);
assert.deepEqual(go("back"), []); // the one before is gone
console.log("ok");
