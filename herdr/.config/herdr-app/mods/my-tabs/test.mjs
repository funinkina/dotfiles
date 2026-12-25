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

// Closing: an agent's tab and a space's last one get a new terminal in their place, or stay if there is none.
let model, made, fails, slow;
const close = async (command, tabs, { panes = 1, cwd = "/work/app", agent } = {}) => {
  did = []; made = [];
  model = [{ id: "s1", active: true, folder: "/made", tabs: tabs.map((id, i) => ({ id, index: i + 1, active: i === 0, panes })) }, { id: "s2", active: false, folder: "/other", tabs: [{ id: "z", active: true, panes: 1 }] }];
  Object.assign(fake, { agents: () => agent ? [{ tab: agent }] : [], spaces: () => model, panes: () => [{ tab: "a", cwd }], run: (name, args) => did.push([name, args?.id, ...(args?.index ? [args.index] : [])]), notify: ({ title }) => did.push(title),
    exec: async (_cmd, [, , json]) => { made.push(JSON.parse(json)); await slow; return fails(made.at(-1)) ? { code: 1, stderr: "no" } : { code: 0, stdout: '{"tab":"new"}' }; } });
  bar.closing.clear();
  await Promise.all([bar.jump(command), bar.jump(command)]);
  return [did, made];
};
const bar = new Tabs(); bar.closing = new Set();
fails = () => false;
assert.deepEqual(await close("close", ["a"]), [[["tab.close", "a"]], [{ space: "s1", folder: "/work/app", focus: true }]]); // pressed twice, once made
assert.deepEqual(await close("close-z", ["a"]), [[["tab.close", "z"]], [{ space: "s2", folder: "/other", focus: false }]]);
assert.deepEqual((await close("close-b", ["a", "b"]))[1], []);
assert.deepEqual(await close("close-b", ["a", "b"], { agent: "b" }), [[["tab.move", "new", 2], ["tab.close", "b"]], [{ space: "s1", folder: "/made", focus: false }]]);
assert.deepEqual((await close("close", ["a", "b"], { agent: "a" }))[1], [{ space: "s1", folder: "/work/app", focus: true }]);
assert.deepEqual((await close("close-a", ["a", "b"], { agent: "a", panes: 2 }))[1], []); // beside another pane
assert.deepEqual((await close("close-pane", ["a"], { panes: 2 }))[0][0], ["pane.close", undefined]);
assert.deepEqual((await close("close-pane", ["a"]))[0], [["tab.close", "a"]]);
fails = ({ folder }) => folder; // the folder is gone
assert.deepEqual(await close("close", ["a"]), [[["tab.close", "a"]], [{ space: "s1", folder: "/work/app", focus: true }, { space: "s1", focus: true }]]);
fails = () => true;
assert.deepEqual((await close("close", ["a"]))[0], ["Couldn't close the tab"]);
// However long the new tab takes, the closing one is hidden meanwhile, a second press makes nothing, another tab can be closed
// at the same time, and a tab someone else opens meanwhile is not taken for the new one: its id comes from the command.
fails = () => false;
let release; slow = new Promise((go) => { release = go; });
model = [{ id: "s1", active: true, folder: "/made", tabs: ["a", "b", "c"].map((id, i) => ({ id, index: i + 1, active: i === 0, panes: 1 })) }];
let n = 0; did = []; made = []; bar.closing.clear();
Object.assign(fake, { agents: () => [{ tab: "a" }, { tab: "b" }], panes: () => [], exec: async (_cmd, [, , json]) => { made.push(JSON.parse(json)); const id = `new${++n}`; await slow; return { code: 0, stdout: JSON.stringify({ tab: id }) }; } });
const both = [bar.jump("close-a"), bar.jump("close-b"), bar.jump("close-a")];
assert.deepEqual([...bar.closing], ["a", "b"]);
assert.equal(made.length, 2);
model[0].tabs.push({ id: "theirs", index: 4, panes: 1 }); // opened by an agent while it waits
release(); await Promise.all(both);
assert.deepEqual(did, [["tab.move", "new1", 1], ["tab.close", "a"], ["tab.move", "new2", 2], ["tab.close", "b"]]);
// A close Herdr refused leaves the tab open: it is shown again. Output that names no tab: the old tab still closes.
{ let later; did = []; bar.closing.clear();
  Object.assign(fake, { exec: async () => ({ code: 0, stdout: "not json" }) });
  await bar.close("close-a", { notify() {}, timer: { after: (_ms, fn) => { later = fn; } } });
  assert.deepEqual(did, [["tab.close", "a"]]);
  assert.ok(bar.closing.has("a")); later({ notify() {} }); assert.ok(!bar.closing.has("a")); }
// A new tab goes last, wherever it opened; those there at start, and one a close puts in its tab's place, stay.
{ const cx = { timer: { after: (_ms, fn) => fn() } }, ends = new Tabs(); did = [];
  const space = { id: "s", tabs: [{ id: "x", index: 1 }, { id: "y", index: 2 }] };
  Object.assign(fake, { spaces: () => [space], run: (name, args) => did.push([name, args.id, args.index]) });
  ends.toEnd(cx);
  space.tabs = [{ id: "x", index: 1 }, { id: "n", index: 2 }, { id: "y", index: 3 }];
  ends.toEnd(cx); ends.toEnd(cx);
  assert.deepEqual(did, [["tab.move", "n", 3]]);
  did = []; ends.placing = 1; space.tabs = [{ id: "x", index: 1 }, { id: "f", index: 2 }, { id: "y", index: 3 }, { id: "n", index: 4 }];
  ends.toEnd(cx); ends.placing = 0; ends.toEnd(cx);
  assert.deepEqual(did, []); }
console.log("ok");
