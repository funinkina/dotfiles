// A spreadsheet's sheet: read by sheet.py, drawn as a grid.
import { div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { appHome, exec, readTextFile, settings } from "herdr";

export const isSheet = (path) => /\.(xlsx|xlsm)$/i.test(path);

// The sheet at a place, or null if the file still has this stamp. The script goes along as text, so
// it also runs where the file is.
let script;
export async function readSheet({ root, path, on, range }, at, stamp = "") {
  script ??= await readTextFile(`${appHome()}/mods/repo-changes/sheet.py`);
  const r = range ? await exec("sh", ["-c", 'git show "$1" | python3 -c "$2" - "$3"', "sh", `${range.to}:${path}`, script, String(at)], { cwd: root, on })
    : await exec("python3", ["-c", script, `${root}/${path}`, String(at), stamp], { on });
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").pop());
  return r.stdout ? JSON.parse(r.stdout) : null;
}

export function letters(c) { return (c > 25 ? letters(Math.floor(c / 26) - 1) : "") + String.fromCharCode(65 + c % 26); }

// Excel's own colors: a sheet's are picked to be read on white, so it is light in any theme.
const PAGE = "#ffffff", INK = "#000000", DIM = "#767676", GRID = "#e0e0e0", HEAD = "#f3f3f3", HEAD_LINE = "#cfcfcf", HEAD_INK = "#5f5f5f", FREEZE = "#a6a6a6", GREEN = "#107c41";
const NUMBERS = 46;

// `cell`: the chosen one, { r, c, n, t, f }; `choose(cell)` and `go(place)` are its clicks and a sheet's.
export function drawSheet(sheet, size, scroll, cell, choose, go) {
  if (sheet.size !== size) {
    sheet.size = size; sheet.left = [NUMBERS];
    for (const w of sheet.widths) sheet.left.push(sheet.left.at(-1) + (w && Math.round(w * size * 0.56 + 5)));
    for (const row of sheet.rows) row.px = Math.round(row.h * size * 1.45 + 7);
  }
  const { left, frozen } = sheet, letterRow = Math.round(size * 1.7), wide = (c, n = 1) => left[c + n] - left[c];
  const at = (x, y, w, h) => div().absolute().left(x).top(y).w(w).h(h);
  const head = (x, w, h, label) => at(x, 0, w, h).flex().items_center().justify_center().border_r(1).border_b(1).border_color(HEAD_LINE).bg(HEAD).text_color(HEAD_INK).text_size(size - 2).child(label);

  // The gridlines are under the cells: a fill hides them, and so does text that runs on. A cell's left and
  // top borders go over its neighbors' right and bottom ones, so that two of them are one line.
  const drawCell = (row, c) => {
    const s = sheet.styles[c.s] ?? {}, w = wide(c.c, c.n), has = (side) => c.e?.includes(side), l = has("l") ? 1 : 0, u = has("t") ? 1 : 0, line = s.heavy ? 2 : 1;
    if (!w) return null;
    return at(left[c.c] - l, -u, w + l, row.px + u).overflow_hidden().px(5).py(3).flex().when(!s.wrap, (e) => e.items_center().whitespace_nowrap())
      .when(c.a === "right", (e) => e.justify_end().text_right()).when(c.a === "center", (e) => e.justify_center().text_center())
      .when(s.fill || c.o, (e) => e.bg(s.fill ?? PAGE)).text_color(c.raw ? DIM : s.ink ?? INK).when(s.b, (e) => e.font_bold()).when(s.i, (e) => e.italic())
      .when(c.e, (e) => e.border_color(s.line ?? INK).when(l, (b) => b.border_l(line)).when(u, (b) => b.border_t(line)).when(has("r"), (b) => b.border_r(line)).when(has("b"), (b) => b.border_b(line)))
      .child(s.wrap ? div().w_full().whitespace_normal().child(c.t) : c.t);
  };
  const drawRow = (row) => div().relative().w_full().h(row.px).flex_none()
    .when(sheet.grid || row === sheet.rows[frozen - 1], (e) => e.child(at(0, row.px - 1, left.at(-1), 1).bg(row === sheet.rows[frozen - 1] ? FREEZE : GRID)))
    .children(row.cells.map((c) => drawCell(row, c)).filter(Boolean))
    .child(head(0, NUMBERS, row.px, String(row.r)))
    .when(cell?.r === row.r, (e) => e.child(at(left[cell.c] - 1, 0, wide(cell.c, cell.n) + 1, row.px).border(2).border_color(GREEN)));

  // The rows of a virtual list can't have click handlers: the press gives the column, the list's click the row.
  const pick = (row, cx) => {
    const c = left.findIndex((x) => sheet.x < x) - 1;
    if (c < 0) return;
    const hit = row.cells.find((x) => x.c <= c && c < x.c + (x.n ?? 1));
    choose({ r: row.r, c: hit?.c ?? c, n: hit?.n ?? 1, t: hit?.t ?? "", f: hit?.f }, cx);
  };
  const rows = sheet.rows.slice(frozen);
  return v_flex().flex_1().min_h(0).text_size(size).bg(PAGE).text_color(INK)
    .when(cell, (e) => e.child(h_flex().id("cell-bar").flex_none().max_h(110).overflow_y_scroll().items_start().gap(10).px(14).py(6).border_b(1).border_color(HEAD_LINE)
      .child(div().flex_none().text_color(DIM).child(`${letters(cell.c)}${cell.r}`))
      .child(v_flex().flex_1().min_w(0).child(div().whitespace_normal().child(cell.t || " ")).when(cell.f && cell.f !== cell.t, (e) => e.child(div().whitespace_normal().text_color(DIM).child(cell.f))))))
    .child(div().flex_1().min_h(0).relative()
      .child(div().id("sheet-x").size_full().overflow_x_scrollbar()
        .child(v_flex().relative().min_w(left.at(-1)).h_full().on_mouse_down("left", (e) => { sheet.x = e.local_position.x / (Number(settings()?.zoom) || 1); })
          .when(sheet.grid, (e) => e.children(sheet.widths.flatMap((w, c) => (w ? [div().absolute().top(letterRow).bottom(0).left(left[c + 1] - 1).w(1).bg(GRID)] : []))))
          .child(div().relative().h(letterRow).flex_none().child(head(0, NUMBERS, letterRow, "")).children(sheet.widths.flatMap((w, c) => (w ? [head(left[c], wide(c), letterRow, letters(c))] : []))))
          .children(sheet.rows.slice(0, frozen).map((row) => drawRow(row).id(`frozen-${row.r}`).on_click((_e, cx) => pick(row, cx))))
          .child(div().flex_1().min_h(0).child(v_virtual_list("sheet-rows", rows.length, rows.map((r) => r.px), (i) => String(rows[i].r), (range) => rows.slice(range.start, range.end).map(drawRow)).size_full().track_scroll(scroll)
            .on_item_click((key, cx) => pick(rows.find((r) => String(r.r) === key), cx))))))
      .child(Scrollbar.vertical("sheet-rows").viewport_from_layout().absolute().inset_0()))
    .when(sheet.cut, (e) => e.child(div().flex_none().px(14).py(4).text_size(12).text_color(DIM).child(`The first ${sheet.rows.length} rows of ${sheet.total}`)))
    .child(h_flex().id("sheet-names").flex_none().h(32).px(10).gap(2).overflow_x_scroll().bg(HEAD).border_t(1).border_color(HEAD_LINE)
      .children(sheet.names.map((name, i) => h_flex().id(`sheet-${i}`).flex_none().h_full().px(12).items_center().text_size(12).cursor_pointer()
        .when(i === sheet.at, (e) => e.bg(PAGE).text_color(GREEN).font_semibold().border_b(2).border_color(GREEN)).when(i !== sheet.at, (e) => e.text_color(HEAD_INK).hover((s) => s.text_color(INK)))
        .on_click((_e, cx) => go(i, cx)).child(name))));
}
