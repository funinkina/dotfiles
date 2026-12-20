// The rows selected in the tree, and what a change to several of them does: pure functions on
// paths under the folder shown (main.js keeps the state). A selection is a Set of paths; `tree`
// is the rows drawn, in their order (main.js `this.tree`).
import { parent, base, join, within } from "./ops.js";

// Cmd-click (Ctrl-click off macOS): `path` in or out. With nothing selected yet, the row that was
// clicked last (`seed`, the anchor) is selected too, as in Finder: a click, then a Cmd-click,
// selects both.
export function toggle(selection, path, seed) {
  const next = new Set(selection);
  if (!next.size && seed && seed !== path) next.add(seed);
  if (next.has(path)) next.delete(path); else next.add(path);
  return next;
}

// Shift-click and Shift+↑/↓: the rows from the anchor to `to`, both included, in the order drawn.
// An anchor no longer drawn selects `to` alone.
export function range(tree, anchor, to) {
  const a = tree.indexOf(anchor), b = tree.indexOf(to);
  if (b < 0) return new Set();
  if (a < 0) return new Set([to]);
  return new Set(tree.slice(Math.min(a, b), Math.max(a, b) + 1));
}

// The selected rows in the order drawn. Rows no longer drawn (moved, trashed, gone in a refresh,
// in a folder folded) are not in it.
export const ordered = (tree, selection) => tree.filter(path => selection.has(path));

// The selection without what is no longer drawn: the same Set when nothing went.
export function prune(selection, tree) {
  if (!selection.size) return selection;
  const drawn = new Set(tree), kept = [...selection].filter(path => drawn.has(path));
  return kept.length === selection.size ? selection : new Set(kept);
}

// A folder and something inside it, both selected: only the folder moves or goes, and what is in
// it with it.
export const outermost = (paths) => paths.filter(p => !paths.some(q => q !== p && within(p, q)));

// Whether a drag of `items` ({ path, name, dir }) can land in the folder `dir` ("" the top): not
// inside one of them, and not where all of them already are.
export function landing(items, dir) {
  if (dir === null || dir === undefined || !items.length) return false;
  if (items.some(i => i.dir && within(dir, i.path))) return false;
  return items.some(i => parent(i.path) !== dir);
}

// The moves a drop of `items` into `dir` makes, checked before any is made: { moves: [{ from,
// to }] }, or { error } and none is made. One already in `dir` stays where it is. Refused: a
// folder into itself, two of the same name, a name `dir` has (`listing`: its entries, when
// loaded; MOVE refuses a taken name anyway, one at a time). `fold`: names that differ only in
// case are the same name (macOS and Windows).
export function plan(items, dir, listing, fold = false) {
  if (items.some(i => i.dir && within(dir, i.path))) return { error: "A folder can't be moved into itself" };
  const key = (name) => (fold ? name.toLowerCase() : name);
  const moving = items.filter(i => parent(i.path) !== dir), names = new Map();
  for (const i of moving) {
    if (names.has(key(i.name))) return { error: `Two of them are named “${i.name}”: they can't both go in ${dir || "the top folder"}` };
    names.set(key(i.name), i);
  }
  for (const entry of listing ?? []) {
    if (names.has(key(entry.name))) return { error: `“${entry.name}” already exists in ${dir || "the top folder"}` };
  }
  return { moves: moving.map(i => ({ from: i.path, to: join(dir, i.name) })) };
}

// The one-item requests a request stands for, run one after another (main.js act()): several
// moves (`moves`), several items to the Trash (`paths`), or a batch to take back (`steps`).
export function steps(r) {
  const { moves, paths, steps: batch, ...one } = r;
  if (r.op === "batch") return batch ?? [];
  if (r.op === "move" && Array.isArray(moves)) return moves.map(m => ({ ...one, from: m.from, to: m.to }));
  if (r.op === "trash" && Array.isArray(paths)) return paths.map(from => ({ ...one, from }));
  return [r];
}

// What undo takes back after a batch: the reverse of each step done, last first, as one request
// (null: nothing). `reverse(step, done)` is main.js's, for one.
export function undoOf(done, reverse) {
  const back = done.map(({ step, result }) => reverse(step, result)).filter(Boolean).reverse();
  return back.length === 0 ? null : back.length === 1 ? back[0] : { op: "batch", undo: true, steps: back };
}

// Names for a toast or a question: all of them up to `most`, else the first ones and how many more.
export function names(paths, most = 4) {
  const quoted = paths.map(p => `“${base(p)}”`);
  if (quoted.length <= most) return quoted.length < 2 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
  return `${quoted.slice(0, most - 1).join(", ")} and ${quoted.length - most + 1} more`;
}
