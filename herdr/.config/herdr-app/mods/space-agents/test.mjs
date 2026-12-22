// node test.mjs: draws the list from made-up spaces and agents, and checks what sits under what.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Every element call chains; ids, highlights and children are kept.
globalThis.el = (kids = [], node = { kids }) => {
  const e = new Proxy(() => {}, { get: (_t, name) => name === "node" ? node : (...args) => {
    if (name === "id") node.id = args[0];
    if (name === "on_click") node.click = args[0];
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
  const none = () => null;
  export const checking = () => true, theme = () => ({ selected: "selected", blocked: "#f00", border: "#000" });
  export const layout = () => ({ id: "sidebar", size: { px: globalThis.data.width ?? 268 } }), layoutOptions = () => ({}), window = none, shared = (key) => globalThis.data.shared?.[key] ?? null, props = () => globalThis.data.props ?? null;
  export const setAgentOrder = (order) => { globalThis.order = order; };
  const s = () => globalThis.data.spaces, a = () => globalThis.data.agents, k = () => globalThis.data.terminals, z = () => [], p = () => globalThis.data.panes ?? [];
  export { s as spaces, a as agents, k as terminals, z as machines, p as panes, z as keys };
  export const home = () => "/home/me", appHome = none, exec = none, readTextFile = none, focused = none, hc = none, openOverlay = (o) => globalThis.ran.push(["overlay", o.props]), notify = (n) => { throw new Error(n.body); }, pickFolder = async () => globalThis.picked, run = (...a) => globalThis.ran.push(a), setShared = none, watchFolder = none;`;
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
globalThis.ran = [];
let clicks, view, contexts;
const draw = (past = []) => {
  view = new SpaceAgents();
  view.init(null, {});
  view.past.list = past;
  return again();
};
const again = () => {
  const rows = [];
  clicks = {}; contexts = [];
  const walk = ({ id, on, kids, click }) => {
    if (click) clicks[id] = click;
    if (id?.startsWith("context-")) contexts.push(id);
    if (/^(space-(?!agents|fold|tab)|agent-t|helper-t|sub-t|shell-|past-)/.test(id)) rows.push(id + (on ? "*" : ""));
    for (const kid of kids) if (kid?.node) walk(kid.node);
  };
  walk(view.render().node);
  return rows;
};

// Pinned first inside its own space, helpers under their agent only, and one highlight.
assert.deepEqual(draw(), ["space-a", "agent-t2*", "agent-t1", "helper-t1-t4", "space-b", "agent-t3", "space-empty"]);
assert.deepEqual(globalThis.order, ["t2", "t1", "t3"]);
// Claude's own subagents under its row, before its helpers: running ones, and those ended in the last 10 minutes.
view.agents.about = { t1: { subs: [{ file: "f1", title: "Review", state: "running", model: "claude-haiku-5-5", updated: Date.now() },
  { file: "f2", title: "Old", state: "done", updated: Date.now() - 700e3 }, { file: "f3", title: "Scan", state: "done", updated: Date.now() - 60e3 }] } };
assert.deepEqual(again(), ["space-a", "agent-t2*", "agent-t1", "sub-t1-f1", "sub-t1-f3", "helper-t1-t4", "space-b", "agent-t3", "space-empty"]);
globalThis.ran = []; globalThis.data.shared = {};
clicks["sub-t1-f1"]();
assert.deepEqual(globalThis.ran.map(([name]) => name), ["pane.focus", "my-tabs.panel-subagents"]);
// Only a session with little context left says so.
view.agents.about = { t1: { full: 59 }, t2: { full: 60 }, t3: { full: 90 } };
again();
assert.deepEqual(contexts, ["context-t2", "context-t3"]);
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

// Folding: one, all but the current, all and back, and the top's button opens the current one again.
globalThis.data.width = 268;
const cx = { notify() {}, stop_propagation() {} }, press = (id) => { clicks[id](null, cx); return again(); };
draw();
assert.deepEqual(press("space-fold-b"), ["space-a*", "agent-t2", "agent-t1", "helper-t1-t4", "space-b", "space-empty"]);
assert.ok(press("space-fold-b").includes("agent-t3"));
assert.deepEqual(press("sheet-only"), ["space-a*", "agent-t2", "agent-t1", "helper-t1-t4", "space-b", "space-empty"]);
globalThis.data.agents[2].focused = true;
assert.deepEqual(press("sheet-fold"), ["space-a*", "space-b", "space-empty"]);
globalThis.data.shared = { "space-agents.locate": 1 };
assert.deepEqual(again().slice(0, 2), ["space-a", "agent-t2*"]);
press("sheet-fold");
assert.equal(press("sheet-fold").length, 7);
globalThis.data.agents[2].focused = false;

// A terminal without an agent has a row too. Closing a shell is direct; anything running asks first.
const tab = (id, panes = 1) => ({ id, name: "1", named: false, active: true, panes });
const pane = (terminal, at, name, shell, more = {}) => ({ pane: `p-${terminal}`, terminal, tab: at, title: name, name: null, cwd: "/b/x", focused: false, program: { name, shell }, ...more });
globalThis.data.spaces[0].tabs = [tab("t1")];
globalThis.data.spaces[1].tabs = [tab("one"), tab("two", 2)];
globalThis.data.panes = [pane("t1", "t1", "Claude Code", false), pane("t7", "one", "fish", true), pane("t8", "two", "node", false), pane("t9", "two", "fish", true), { pane: "m", terminal: null, mod: "x", tab: "two" }];
assert.deepEqual(draw().slice(4), ["space-b", "agent-t3", "shell-t7", "shell-t8", "shell-t9", "space-empty"]);
// One started by a shell has a row of its own; an agent's helper and that one's helper are under the agent.
const before = globalThis.data.terminals;
globalThis.data.terminals = [["t7", "t3"], ["t8", "t7"], ["t9", "gone"]].map(([address, parent]) => ({ address, parent, state: "live", name: address }));
assert.deepEqual(draw().filter((id) => id.startsWith("shell-")), ["shell-t9"]);
globalThis.data.terminals = before;
draw();
globalThis.ran = [];
for (const id of ["end-t7", "end-t9", "end-t8"]) press(id);
assert.equal(clicks["space-tab-b"], undefined);
view.spaces.hovered = "b"; again(); press("space-tab-b"); // its + is there under the pointer
assert.deepEqual(globalThis.ran.map(([name, args]) => [name, args?.command ?? args]), [["my-tabs.close-one", undefined], ["pane.close", { pane: "p-t9" }],
  ["overlay", { name: "pane.close", args: { pane: "p-t8" } }], ["tab.new", { space: "b", folder: "/b/x" }]]);
globalThis.data.panes = [];

// A Claude session that goes is a past one at once, before its files say so.
view = new SpaceAgents(); view.init(null, {});
const claude = { ...agent("t9", "a"), app: "claude-code" };
view.agents.about = { t9: { id: "s9", cwd: "/a" } };
view.agents.note([claude], []); assert.deepEqual(view.agents.gone, []);
view.agents.note([], []);
assert.deepEqual(view.agents.gone.map((s) => [s.id, s.cwd, s.title, s.running]), [["s9", "/a", "title t9", false]]);
view.past.closed = view.agents.gone; view.past.list = [{ id: "s1", cwd: "/a", title: "older", at: 1 }];
assert.deepEqual(view.past.bySpace({}).get("a").map((s) => s.id), ["s9", "s1"]);
view.past.list.unshift({ ...view.agents.gone[0] }); // the files caught up: listed once
assert.deepEqual(view.past.bySpace({}).get("a").map((s) => s.id), ["s9", "s1"]);

// Each space is a view of its own, drawn again only when something it shows changed: a change in one space leaves the others' views.
{
  const before = JSON.stringify(globalThis.data);
  globalThis.data.agents = [agent("t1", "a"), agent("t3", "b")];
  globalThis.data.terminals = [{ address: "t4", parent: "t1", state: "live", name: "helper", status: "working" }];
  globalThis.data.spaces[0].tabs = [tab("t1"), tab("sh", 2)]; globalThis.data.spaces[1].tabs = [tab("t3")];
  globalThis.data.panes = [pane("t1", "t1", "Claude Code", false), pane("t6", "sh", "fish", true), pane("t3", "t3", "Claude Code", false)];
  view = new SpaceAgents(); view.init(null, {}); view.wake = () => {};
  for (const part of [view.spaces, view.agents, view.past]) part.lazy = (key, sig, build) => view.row(key, sig, build); // as outside a check
  view.past.list = [{ id: "s1", cwd: "/a", title: "one", at: 1 }]; view.past.stamp = "1";
  const settle = () => { view.render(); for (const [key, row] of view.rows) Object.assign(row, { view: { node: { id: key, kids: [] } }, sig: row.next }); };
  // Which spaces are drawn again after `change`.
  const drawn = (change) => { settle(); change(); view.render(); return [...view.rows].filter(([key, row]) => key.startsWith("group-") && row.sig !== row.next).map(([key]) => key.slice(6)).join(); };
  assert.equal(drawn(() => {}), "");
  assert.equal(drawn(() => { globalThis.data.agents[0].status = "working"; }), "a");
  assert.equal(drawn(() => { globalThis.data.agents[1].title = "other"; globalThis.data.panes[2].title = "other"; }), "b");
  assert.equal(drawn(() => { globalThis.data.agents[0].focused = true; }), "a");
  assert.equal(drawn(() => { globalThis.data.terminals[0].status = "done"; }), "a"); // an agent's helper
  assert.equal(drawn(() => { globalThis.data.panes[1].title = "vim"; globalThis.data.panes[1].name = "vim"; }), "a"); // a shell
  assert.equal(drawn(() => { view.agents.about.t3 = { text: "Reading", full: 70 }; }), "b");
  assert.equal(drawn(() => { view.agents.hovered = "t3"; }), "b");
  assert.equal(drawn(() => { view.past.list = [{ id: "s2", cwd: "/b", title: "two", at: 2 }]; view.past.stamp = "2"; }), "a,b,empty"); // the past sessions were read again
  assert.equal(drawn(() => { view.past.open.add("b"); }), "b");
  assert.equal(drawn(() => { view.spaces.toggle("a"); }), "a");
  assert.equal(drawn(() => { globalThis.data.spaces[1].name = "renamed"; }), "b");
  globalThis.data = JSON.parse(before);
}

// What is asked of a terminal whose agent has gone is dropped, not read: nothing of it comes back.
view = new SpaceAgents(); view.init(null, {});
view.agents.stale.add("t4"); view.agents.read({ spawn() { throw new Error("read a departed agent"); } });
assert.deepEqual([Object.keys(view.agents.about), [...view.agents.stale]], [[], []]);

// The row above the list.
globalThis.data.props = { part: "top" };
view = new SpaceAgents(); view.init(null, {}); clicks = {}; again();
assert.deepEqual(Object.keys(clicks), ["sheet-locate", "sheet-search", "sheet-sidebar-toggle"]);
globalThis.data.props = null;

// Past sessions: under the space whose folder is nearest, home's own only, and not one that a terminal shows.
globalThis.data.width = 268;
globalThis.data.spaces = [["work", "/w"], ["api", "/w/api"], ["home", "/home/me"]].map(([id, folder]) => ({ id, name: id, folder, machine: null, active: false, tabs: [] }));
globalThis.data.agents = [agent("t1", "work", { title: "✳ shown" })];
globalThis.data.terminals = [];
const past = (id, cwd, more = {}) => ({ id, cwd, title: id, at: 0, running: false, ...more });
const sessions = [past("a", "/w/api/src"), past("b", "/w"), past("c", "/w/api2"), past("d", "/home/me/x"), past("e", "/home/me"), past("shown", "/w", { running: true }), past("f", "/w"), past("g", "/w")];
assert.deepEqual(draw(sessions), ["space-work", "agent-t1", "past-work-b", "past-work-c", "past-work-f", "past-more-work", "space-api", "past-api-a", "space-home", "past-home-e"]);
clicks["past-api-a"](null, { notify() {} });
assert.deepEqual(globalThis.ran.at(-1), ["tab.new", { space: "api", folder: "/w/api/src", argv: ["claude", "--resume", "a"] }]);

// The + asks for a folder: one that has a space is shown, another gets one, and cancelling does nothing.
const plus = async (folder) => {
  globalThis.ran = []; globalThis.picked = folder;
  let work; clicks["sheet-new-space"](null, { spawn(run) { work = run(this); } }); await work;
  return globalThis.ran;
};
assert.deepEqual(await plus("/w/api/"), [["space.select", { id: "api" }]]);
assert.deepEqual(await plus("/w/new"), [["space.new", { folder: "/w/new", machine: "" }]]);
assert.deepEqual(await plus(null), []);

// past.py, on made-up files.
const top = realpathSync(mkdtempSync(join(tmpdir(), "past-")));
try {
  const file = (id, ...lines) => writeFileSync(join(top, "projects/p", `${id}.jsonl`), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const said = (cwd = top) => ({ type: "user", cwd, message: { content: 'a "cwd":"/fake" b' }, timestamp: "2026-12-20T10:00:00.123Z" });
  mkdirSync(join(top, "projects/p"), { recursive: true }); mkdirSync(join(top, "sessions"));
  const ai = (aiTitle) => ({ type: "ai-title", aiTitle });
  file("plain", said(), ai("old"), ai('new "one"'));
  file("named", said(), { type: "custom-title", customTitle: "mine" }, ai("theirs"));
  file("far", said(), ai("early"), { type: "x", blob: "y".repeat(500000) });
  file("script", said()); file("gone", said("/no/such/folder"), ai("gone")); file("open", said(), ai("open")); file("back", said(), ai("back"));
  for (const [pid, sessionId, kind] of [[process.pid, "open", undefined], [process.ppid, "back", "bg"], [99999999, "plain", "interactive"]])
    writeFileSync(join(top, `sessions/${pid}.json`), JSON.stringify({ sessionId, kind }));
  const scan = (stamp = "") => execFileSync("python3", [join(import.meta.dirname, "past.py"), stamp], { env: { ...process.env, CLAUDE_CONFIG_DIR: top, XDG_CACHE_HOME: join(top, "cache") } }).toString().trim().split("\n");
  // "open" runs in a terminal (here with no kind at all, as older Claudes wrote it): not a past one. "back" runs in the background.
  const [stamp, ...lines] = scan();
  assert.deepEqual(lines.map((l) => JSON.parse(l)).map((s) => [s.id, s.title, s.running]).sort(), [["back", "back", true], ["far", "early", false], ["named", "mine", false], ["plain", 'new "one"', false]]);
  assert.deepEqual(JSON.parse(lines[0]), { ...JSON.parse(lines[0]), cwd: top, at: Date.UTC(2026, 11, 20, 10) / 1000 });
  assert.deepEqual(scan(stamp), [""]);
  file("plain", said(), ai("again")); file("open", said(), said(), ai("open"));
  const [next, ...changed] = scan(stamp);
  assert.notEqual(next, stamp);
  // What it kept of the files that didn't change is used again.
  assert.deepEqual(changed.map((l) => JSON.parse(l)).map((s) => [s.id, s.title]).sort(), [["back", "back"], ["far", "early"], ["named", "mine"], ["plain", "again"]]);
} finally { rmSync(top, { recursive: true, force: true }); }
console.log("ok");
