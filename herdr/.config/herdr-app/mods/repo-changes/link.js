// src/link.js
import { exec as exec2 } from "herdr";

// open.js
import { spaces, shared, setShared, run, exec, notify } from "herdr";

// src/markdown.js
var isMarkdown = (path) => /\.(md|markdown|mdx)$/i.test(path);

// open.js
var MOD = "repo-changes";
var SHOWN = `${MOD}.shown`;
var tabs = (s) => (s?.tabs ?? []).map((t) => t.id);
var opening = /* @__PURE__ */ new Set();
async function openFile({ root, path, on = null, range = null, changes = false, file = `${root}/${path}` }) {
  const key = range ? `${range.from}..${range.to}` : changes && isMarkdown(path) ? "changes" : null, shown = shared(SHOWN) ?? {};
  const open = tabs(spaces().find((s) => s.active)).find((tab) => shown[tab]?.path === file && shown[tab].on === on && (shown[tab].range ?? null) === key);
  if (open) return run("tab.select", { id: open });
  const id = JSON.stringify([file, on, key]);
  if (opening.has(id)) return;
  opening.add(id);
  try {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const r = await exec("herdr-app", ["do", "tab.new", JSON.stringify({ mod: MOD, name: range ? `${name} @ ${range.title}` : name, props: { diff: { root, path, on, ...range ? { range } : {}, ...key === "changes" ? { changes } : {} } } })]);
    if (r.code !== 0) throw new Error(r.stderr || r.stdout);
    const live = new Set(spaces().flatMap(tabs));
    setShared(SHOWN, { ...Object.fromEntries(Object.entries(shared(SHOWN) ?? {}).filter(([tab]) => live.has(tab))), [JSON.parse(r.stdout).tab]: { path: file, on, range: key } });
  } catch (e) {
    notify({ title: "Couldn't open it", body: String(e?.message ?? e), level: "error" });
  } finally {
    opening.delete(id);
  }
}

// src/link.js
async function handleLink({ link }) {
  if (link.kind !== "file" || !link.path) return "pass";
  const cut = link.path.lastIndexOf("/"), dir = link.path.slice(0, cut) || "/", name = link.path.slice(cut + 1);
  try {
    if ((await exec2("test", ["-f", link.path])).code !== 0) return "pass";
    const r = await exec2("git", ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd: dir });
    const [top, prefix] = r.code === 0 ? r.stdout.split("\n") : [dir, ""];
    await openFile({ file: link.path, root: top || dir, path: prefix + name });
    return "handled";
  } catch {
    return "pass";
  }
}
export {
  handleLink
};
