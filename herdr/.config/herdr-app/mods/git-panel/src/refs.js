// What the Refs view lists, from what the panel read: its sections, their rows in order, what
// a filter leaves of them and how many are held back. Nothing here touches the app, so it runs
// under `node` (refs.test.mjs).

// Rows drawn in a section before "Show all". Few tags: day to day only the newest matter.
export const TAGS = 5, MOST = 100;

// The words of a filter. Every one must be in a row's text, in any case.
export function words(query) {
  return String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

const has = (ws, text) => { const low = String(text ?? "").toLowerCase(); return ws.every((w) => low.includes(w)); };

// A stash's message as git wrote it, in two parts: { text, note }. With a message given it is
// "On main: try it"; with none, "WIP on main: 1a2b3c4 the commit's subject".
export function stashParts(subject) {
  const m = /^(WIP on|On) ([^:]+): ([\s\S]*)$/.exec(subject ?? "");
  if (!m) return { text: subject || "", note: "" };
  const on = m[2] === "(no branch)" ? "on no branch" : `on ${m[2]}`;
  if (m[1] === "On") return { text: m[3], note: on };
  return { text: "Work in progress", note: `${on}, at ${m[3].replace(/^[0-9a-f]{7,40} /, "")}` };
}

// Whether a section is folded: as chosen, and a remote's until it is opened. Most of a
// remote's branches are a local one's other half.
export function isFolded(folded, name) {
  return folded?.[name] ?? name.startsWith("remote:");
}

// The sections to draw, in order: the branches (the one HEAD is on first, then the newest),
// the stashes, each remote's branches (the newest first) and the tags (the newest first).
// `read`: { heads, remotes, remoteNames, tags, stashes, branch (HEAD's), head (its commit),
// merged (a Map of the branches whose commits are all in HEAD, each to its tip then) }.
// `view`: { query, folded, all: { section's name: true } }.
// A section: { name, kind, label, title?, total, count (what the filter left), open, rows,
// more (rows held back) }. A row: { key, item (as read), … }. A section with nothing to show is
// left out. A filter opens every section and shows up to MOST of each.
export function sections(read, view = {}) {
  const { heads = [], remotes = [], remoteNames = [], tags = [], stashes = [], branch = null, head = null } = read;
  const merged = read.merged ?? new Map();
  const ws = words(view.query), filtering = ws.length > 0;
  const recent = (a, b) => b.item.time - a.item.time || a.item.name.localeCompare(b.item.name);
  const out = [];
  const add = (name, kind, label, all, title) => {
    const rows = filtering ? all.filter((r) => has(ws, r.find)) : all;
    if (!rows.length) return;
    const open = filtering || !isFolded(view.folded, name);
    const most = view.all?.[name] ? Infinity : kind === "tags" && !filtering ? TAGS : MOST;
    out.push({
      name, kind, label, title: title ?? null, total: all.length, count: rows.length, open,
      rows: open ? rows.slice(0, most) : [], more: open ? Math.max(0, rows.length - most) : 0,
    });
  };

  add("heads", "heads", "Branches", heads.map((h) => {
    const current = h.name === branch;
    // A branch on HEAD's own commit has nothing of its own yet: "merged" would say too much.
    // And one that moved since it was read is not the commit that was found merged.
    return { key: `h-${h.name}`, item: h, find: h.name, current, merged: !current && h.sha !== head && merged.get(h.name) === h.sha };
  }).sort((a, b) => Number(b.current) - Number(a.current) || recent(a, b)));

  // A stash is found by its message as git has it and as its row says it ("Work in progress").
  add("stashes", "stashes", "Stashes", stashes.map((s) => {
    const parts = stashParts(s.subject);
    return { key: `s-${s.sha}`, item: s, find: [s.subject || s.ref, parts.text, parts.note].join("\n"), ...parts };
  }));

  const local = new Set(heads.map((h) => h.name));
  for (const remote of remoteNames) {
    add(`remote:${remote}`, "remote", "Remote", remotes.filter((r) => r.remote === remote)
      .map((r) => ({ key: `r-${r.name}`, item: r, find: r.name, local: local.has(r.branch) })).sort(recent), remote);
  }

  add("tags", "tags", "Tags", tags.map((t) => ({ key: `t-${t.name}`, item: t, find: t.name })).sort(recent));
  return out;
}
