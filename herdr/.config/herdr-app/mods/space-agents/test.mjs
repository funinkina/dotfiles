// node test.mjs: draws the list from made-up spaces and agents, and checks what sits under what.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Every element call chains; ids, highlights and children are kept.
globalThis.el = (kids = [], node = { kids }) => {
  const e = new Proxy(() => {}, { get: (_t, name) => name === "node" ? node : (...args) => {
    if (name === "id") node.id = args[0];
    if (name === "bg" && args[0] === "selected") node.on = true;
    if (name === "child") node.kids.push(args[0]);
    if (name === "children") node.kids.push(...args[0]);
    if (name === "when" && args[0]) args[1](e);
    return e;
  } });
  return e;
};
globalThis.localStorage = { getItem: () => null, setItem() {} };
const agent = (address, space, more = {}) => ({ address, space, space_name: space, tab: address, title: `title ${address}`, status: "idle", pane: `p-${address}`, ...more });
globalThis.data = {
  spaces: [["a", true], ["b"], ["empty"]].map(([id, active = false]) => ({ id, name: id, folder: `/${id}`, machine: null, active, tabs: [] })),
  agents: [agent("t3", "b"), agent("t1", "a", { status: "working" }), agent("t2", "a", { pinned: true, focused: true }), agent("t4", "a", { status: "working" })],
  terminals: [{ address: "t4", parent: "t1", state: "live", name: "helper" }, { address: "t5", parent: "t1", state: "exited" }],
};
const herdr = `
  const { spaces, agents, terminals } = globalThis.data, none = () => null;
  export const checking = () => true, theme = () => ({ selected: "selected", blocked: "#f00", border: "#000" });
  export const layout = () => ({ id: "sidebar", size: { px: globalThis.data.width ?? 268 } }), layoutOptions = () => ({}), window = none, shared = none;
  export const setAgentOrder = (order) => { globalThis.order = order; };
  const list = (x) => () => x; const s = list(spaces), a = list(agents), k = list(terminals), z = list([]);
  export { s as spaces, a as agents, k as terminals, z as machines, z as panes, z as keys };
  export const exec = none, focused = none, hc = none, openOverlay = none, run = none, setShared = none, watchFolder = none;`;
const stubs = {
  "gpui-kit": "export class View {} export const div = () => globalThis.el(), svg = div, image = div;",
  "gpui-base": "export const h_flex = () => globalThis.el(), v_flex = h_flex; export const ScrollHandle = { new: () => ({ scroll_to_item() {} }) };",
  herdr,
};
registerHooks({
  resolve: (name, context, next) => (name in stubs ? { url: `stub:${name}`, shortCircuit: true } : next(name, context)),
  load: (url, context, next) => (url.startsWith("stub:") ? { format: "module", source: stubs[url.slice(5)], shortCircuit: true } : next(url, context)),
});

const { default: SpaceAgents } = await import("./main.js");
const draw = () => {
  const view = new SpaceAgents(), rows = [];
  view.init(null, {});
  const walk = ({ id, on, kids }) => {
    if (/^(space-(?!agents)|agent-t|helper-t)/.test(id)) rows.push(id + (on ? "*" : ""));
    for (const kid of kids) if (kid?.node) walk(kid.node);
  };
  walk(view.render().node);
  return rows;
};

// Pinned first inside its own space, helpers under their agent only, and one highlight.
assert.deepEqual(draw(), ["space-a", "agent-t2*", "agent-t1", "helper-t1-t4", "space-b", "agent-t3", "space-empty"]);
assert.deepEqual(globalThis.order, ["t2", "t1", "t3"]);
// A pinned helper keeps a row of its own, so folding its parent can't hide it.
globalThis.data.agents[3].pinned = true;
assert.deepEqual(draw().slice(0, 5), ["space-a", "agent-t2*", "agent-t4", "agent-t1", "helper-t1-t4"]);
globalThis.data.agents[3].pinned = false;
// With no agent focused, the active space is highlighted.
globalThis.data.agents[2].focused = false;
assert.equal(draw()[0], "space-a*");
// The rail lists helpers that are agents on their own.
globalThis.data.width = 76;
assert.deepEqual(draw(), ["space-a*", "agent-t2", "agent-t1", "agent-t4", "space-b", "agent-t3", "space-empty"]);
console.log("ok");
