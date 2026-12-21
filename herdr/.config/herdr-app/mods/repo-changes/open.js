// Opens a file in a tab of its own (main.js), or goes back to the tab it has. Bundled into the
// mods that open files. `range` { from, to, title }: how it changed between two commits, and
// not since the last one; `from` null: from nothing. `changes`: Markdown as its changes first, not
// rendered, unless the file is new; such a tab is apart from the rendered one.
import { spaces, shared, setShared, run, exec, notify } from "herdr";
import { isMarkdown } from "./src/markdown.js";

const MOD = "repo-changes", SHOWN = `${MOD}.shown`;
const tabs = s => (s?.tabs ?? []).map(t => t.id);
const opening = new Set();

// `file`: its path as the caller names it, which `shown` keeps for the tree to highlight.
export async function openFile({ root, path, on = null, range = null, changes = false, file = `${root}/${path}` }) {
  const key = range ? `${range.from}..${range.to}` : changes && isMarkdown(path) ? "changes" : null, shown = shared(SHOWN) ?? {};
  const open = tabs(spaces().find(s => s.active)).find(tab => shown[tab]?.path === file && shown[tab].on === on && (shown[tab].range ?? null) === key);
  if (open) return run("tab.select", { id: open });
  // The second press of a double-click comes before the first one's tab.
  const id = JSON.stringify([file, on, key]);
  if (opening.has(id)) return;
  opening.add(id);
  try {
    const name = path.slice(path.lastIndexOf("/") + 1);
    // run() doesn't say which tab it made; the command line does.
    const r = await exec("herdr-app", ["do", "tab.new", JSON.stringify({ mod: MOD, name: range ? `${name} @ ${range.title}` : name, props: { diff: { root, path, on, ...(range ? { range } : {}), ...(key === "changes" ? { changes } : {}) } } })]);
    if (r.code !== 0) throw new Error(r.stderr || r.stdout);
    const live = new Set(spaces().flatMap(tabs));
    setShared(SHOWN, { ...Object.fromEntries(Object.entries(shared(SHOWN) ?? {}).filter(([tab]) => live.has(tab))), [JSON.parse(r.stdout).tab]: { path: file, on, range: key } });
  } catch (e) { notify({ title: "Couldn't open it", body: String(e?.message ?? e), level: "error" }); }
  finally { opening.delete(id); }
}
