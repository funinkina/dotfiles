"""One sheet of an .xlsx, as JSON for the file tab (src/sheet.js), with nothing to install:
sheet.py <file, or - for stdin> [sheet's place, from 0] [stamp: print nothing if the file still has it]"""
import colorsys, io, json, math, os, posixpath, re, sys, zipfile
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from xml.etree.ElementTree import fromstring, iterparse

ROWS, COLS, CELLS, TEXT = 5000, 100, 60000, 2_000_000  # the most that is shown (Herdr takes 8 MiB)
BIG = 400_000_000  # bytes, unpacked
EMPTY = 60, 26  # rows and columns there are at least, as Excel goes on past the data
BUILTIN = {1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 14: "yyyy-mm-dd", 15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy",
           18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "yyyy-mm-dd h:mm", 37: "#,##0;(#,##0)", 38: "#,##0;(#,##0)",
           39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;(#,##0.00)", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss", 48: "0.0E+0"}
OPS = {"<": lambda a, b: a < b, ">": lambda a, b: a > b, "=": lambda a, b: a == b, "<=": lambda a, b: a <= b, ">=": lambda a, b: a >= b, "<>": lambda a, b: a != b}


def general(v):
    return str(int(v)) if v == int(v) and abs(v) < 1e15 else f"{v:.10g}"


def date(v, s, epoch1904):
    day = datetime(1899, 12, 30) + timedelta(days=v + (1462 if epoch1904 else 1 if v < 60 else 0), milliseconds=500)
    found = list(re.finditer(r"\[(?:h+|m+|s+)\]|y+|m+|d+|h+|s+|AM/PM|A/P", s, re.I))
    kinds, half = [m[0].lower() for m in found], any("/P" in m[0].upper() for m in found)
    out, end = [], 0
    for i, m in enumerate(found):
        k, n = kinds[i], len(m[0])
        minutes = k[0] == "m" and n < 3 and (i and kinds[i - 1].strip("[]")[0] == "h" or i + 1 < len(kinds) and kinds[i + 1][0] == "s")
        hour = (day.hour % 12 or 12) if half else day.hour
        if k[0] == "[": part = str(int(v * {"h": 24, "m": 1440, "s": 86400}[k[1]] + 1e-6))
        elif k[0] == "a": part = "AM" if day.hour < 12 else "PM"
        elif k[0] == "y": part = f"{day:%Y}" if n > 2 else f"{day:%y}"
        elif minutes: part = str(day.minute).zfill(n)
        elif k[0] in "md" and n > 2: part = f"{day:{'%B' if k[0] == 'm' else '%A'}}" if n > 3 else f"{day:{'%b' if k[0] == 'm' else '%a'}}"
        else: part = str({"m": day.month, "d": day.day, "h": hour, "s": day.second}[k[0]]).zfill(min(n, 2))
        out += [s[end:m.start()], part]
        end = m.end()
    return "".join(out) + s[end:]


def shown(v, code, epoch1904=False):
    """A number as its format code draws it."""
    if not code or code == "@" or code.lower() == "general": return general(v)
    literals = []

    def keep(text):
        literals.append(text)
        return chr(0xE000 + len(literals) - 1)

    indian = re.search(r"#\\?,##\\?,##", code)
    if indian: code = code.replace("\\,", ",")
    code = re.sub(r'"([^"]*)"|\\(.)|_(.)|\*.|\[\$([^\]-]*)[^\]]*\]',
                  lambda m: keep(" " if m[3] else m[1] or m[2] or m[4] or ""), code)
    parts = code.split(";")
    tests = [re.search(r"\[(<=|>=|<>|<|>|=)(-?[\d.]+)\]", p) for p in parts]
    if any(tests): s = next((p for p, t in zip(parts, tests) if not t or OPS[t[1]](v, float(t[2]))), parts[-1])
    else:
        s = parts[1] if v < 0 and len(parts) > 1 else parts[2] if v == 0 and len(parts) > 2 else parts[0]
        if s is not parts[0]: v = abs(v)
    s = re.sub(r"\[(?!(?:h+|m+|s+)\])[^\]]*\]", "", s, flags=re.I)  # [Red], conditions
    run = re.search(r"[#0?][#0?,]*(?:\.[#0?]*,*)?(E[+-]0+)?|\.[#0?]+,*", s)
    if re.search(r"general", s, re.I): s = re.sub(r"general", lambda _: general(v), s, flags=re.I)
    elif re.search(r"[ymdhs]", s, re.I): s = date(v, s, epoch1904) if v >= 0 else general(v)
    elif run and "/" in s: s = general(v)  # a fraction
    elif run:
        spec = run[0].split("E")[0]
        whole, _, rest = spec.rstrip(",").partition(".")
        v *= 100 ** s.count("%") / 1000 ** (len(spec) - len(spec.rstrip(",")))
        if run[1]: text = re.sub(r"E([+-])0*(\d)", lambda m: "E" + ("+" if m[1] == "+" and "+" in run[1] else "-" if m[1] == "-" else "") + m[2].zfill(run[1].count("0")), f"{v:.{len(rest)}E}")
        else:
            n = Decimal(repr(float(v))).quantize(Decimal(1).scaleb(-len(rest)), ROUND_HALF_UP) if abs(v) < 1e20 else Decimal(v)
            left, _, right = f"{abs(n):f}".partition(".")
            while right and len(right) > rest.count("0") and right[-1] == "0": right = right[:-1]
            left = left.lstrip("0").rjust(whole.count("0"), "0")
            if "," in whole: left = re.sub(r"(?<=\d)(?=(\d\d)*\d{3}$)" if indian else r"(?<=\d)(?=(\d{3})+$)", ",", left)
            text = ("-" if n < 0 else "") + left + ("." + right if right else "")
        s = s[:run.start()] + text + s[run.end():]
    return "".join(literals[ord(c) - 0xE000] if 0 <= ord(c) - 0xE000 < len(literals) else c for c in s).strip()


def place(ref):
    m = re.match(r"\$?([A-Z]+)\$?(\d+)", ref)
    col = 0
    for c in m[1]: col = col * 26 + ord(c) - 64
    return int(m[2]) - 1, col - 1


def text_of(el):
    return "".join(t.text or "" for t in [*el.iterfind("{*}t"), *el.iterfind("{*}r/{*}t")])


def styles_of(z, names):
    if "xl/styles.xml" not in names: return [{}]
    root, theme = fromstring(z.read("xl/styles.xml")), []
    if "xl/theme/theme1.xml" in names:
        scheme = fromstring(z.read("xl/theme/theme1.xml")).find(".//{*}clrScheme")
        theme = [c[0].get("lastClr") or c[0].get("val") for c in scheme] if scheme is not None else []
        theme[:4] = [theme[i] for i in (1, 0, 3, 2)] if len(theme) > 3 else theme[:4]

    # shortcut: of the old numbered palette only black and white; add the 64 colors if a sheet needs them.
    def color(el):
        if el is None: return None
        rgb = el.get("rgb") or (theme[int(el.get("theme"))] if el.get("theme") and int(el.get("theme")) < len(theme) else {"8": "000000", "64": "000000", "9": "ffffff", "65": "ffffff"}.get(el.get("indexed")))
        if not rgb or not re.fullmatch(r"[\dA-Fa-f]{6,8}", rgb): return None
        rgb, tint = rgb[-6:], float(el.get("tint") or 0)
        if tint:
            h, l, s = colorsys.rgb_to_hls(*(int(rgb[i:i + 2], 16) / 255 for i in (0, 2, 4)))
            rgb = "".join(f"{round(c * 255):02x}" for c in colorsys.hls_to_rgb(h, l * (1 + tint) if tint < 0 else l * (1 - tint) + tint, s))
        return "#" + rgb.lower()

    on = lambda el: el is not None and el.get("val", "1") not in ("0", "false")
    codes = {**BUILTIN, **{int(f.get("numFmtId")): f.get("formatCode") for f in root.iterfind("{*}numFmts/{*}numFmt")}}
    fonts = [{"b": on(f.find("{*}b")), "i": on(f.find("{*}i")), "ink": color(f.find("{*}color"))} for f in root.iterfind("{*}fonts/{*}font")]
    fills = [color(p.find("{*}fgColor")) if p is not None and p.get("patternType") == "solid" else None for p in (f.find("{*}patternFill") for f in root.iterfind("{*}fills/{*}fill"))]
    # shortcut: one color and width for all of a cell's borders, its first one's; solid.
    borders = []
    for b in root.iterfind("{*}borders/{*}border"):
        sides = {{"left": "l", "start": "l", "right": "r", "end": "r", "top": "t", "bottom": "b"}.get(x.tag.rsplit("}", 1)[-1]): x for x in b if x.get("style", "none") != "none"}
        sides.pop(None, None)
        first = next(iter(sides.values()), None)
        borders.append({} if first is None else {"sides": "".join(sides), "line": color(first.find("{*}color")) or "#000000", "heavy": first.get("style").startswith(("medium", "thick"))})
    at = lambda list_, i: list_[int(i or 0)] if int(i or 0) < len(list_) else None
    out = []
    for xf in root.iterfind("{*}cellXfs/{*}xf"):
        a = xf.find("{*}alignment")
        a = a.attrib if a is not None else {}
        out.append({**(at(fonts, xf.get("fontId")) or {}), **(at(borders, xf.get("borderId")) or {}), "fill": at(fills, xf.get("fillId")), "align": {"centerContinuous": "center"}.get(a.get("horizontal"), a.get("horizontal")),
                    "wrap": a.get("wrapText") in ("1", "true"), "code": codes.get(int(xf.get("numFmtId") or 0))})
    return out or [{}]


def sheet(source, at):
    z = zipfile.ZipFile(source)
    if sum(i.file_size for i in z.infolist() if i.filename.endswith(".xml")) > BIG: sys.exit("This file is too big to show")
    names = set(z.namelist())
    book = fromstring(z.read("xl/workbook.xml"))
    rels = {r.get("Id"): r for r in fromstring(z.read("xl/_rels/workbook.xml.rels"))}
    rid = lambda s: next((v for k, v in s.attrib.items() if k.endswith("}id")), None)
    sheets = [s for s in book.iterfind("{*}sheets/{*}sheet") if s.get("state", "visible") == "visible" and rid(s) in rels and rels[rid(s)].get("Type").endswith("/worksheet")]
    if not sheets: sys.exit("This file has no sheet to show")
    at = min(at, len(sheets) - 1)
    data = z.read(posixpath.normpath(posixpath.join("/xl", rels[rid(sheets[at])].get("Target"))).lstrip("/"))
    strings = [text_of(si) for si in fromstring(z.read("xl/sharedStrings.xml"))] if "xl/sharedStrings.xml" in names else []
    pr = book.find("{*}workbookPr")
    epoch1904 = pr is not None and pr.get("date1904") in ("1", "true")
    styles = styles_of(z, names)

    under = {}  # the merged cells in a row
    for ref in re.findall(rb"""<(?:\w+:)?mergeCell\b[^>]*?ref=["']([^"']+)""", data):
        (r1, c1), (r2, c2) = (place(p) for p in (ref.decode() + ":" + ref.decode()).split(":")[:2])
        for r in range(r1, min(r2, r1 + ROWS) + 1): under.setdefault(r, []).append((c1, c2, r1, r2))

    widths, usual, frozen, rows, last, count, letters, seen, r = {}, 9.0, 0, [], 0, 0, 0, 0, -1
    grid, tall, cut, heads = True, 15.0, False, {}  # a merged cell's style, for the rows it covers
    for _, el in iterparse(io.BytesIO(data)):
        tag = el.tag.rsplit("}", 1)[-1]
        if tag == "pane" and el.get("state", "").startswith("frozen"): frozen = int(float(el.get("ySplit") or 0))
        elif tag == "sheetView": grid = el.get("showGridLines") not in ("0", "false")
        elif tag == "sheetFormatPr": usual, tall = float(el.get("defaultColWidth") or usual), float(el.get("defaultRowHeight") or tall)
        elif tag == "col":
            for c in range(int(el.get("min")) - 1, min(int(el.get("max")), COLS)): widths[c] = 0 if el.get("hidden") in ("1", "true") else float(el.get("width") or usual)
        elif tag == "row":
            before, r = r, int(el.get("r")) - 1 if el.get("r") else r + 1
            for i in range(before + 1, min(r, before + 1 + ROWS - seen)):  # rows with nothing in them aren't in the file
                rows.append({"r": i + 1, "h": tall / 15, "cells": []})
                seen += 1
            cut = seen >= ROWS or count >= CELLS or letters >= TEXT
            if cut: break
            seen += 1
            cells, c = {}, -1
            for x in el.iterfind("{*}c"):
                c = place(x.get("r"))[1] if x.get("r") else c + 1
                if c >= COLS: break
                s, kind, v, f = int(x.get("s") or 0), x.get("t", "n"), x.find("{*}v"), x.find("{*}f")
                value, style = v.text if v is not None and v.text else "", styles[s] if s < len(styles) else {}
                side = None
                if kind == "s" and value: value = strings[int(value)] if int(value) < len(strings) else ""
                elif kind == "inlineStr": value = text_of(x.find("{*}is")) if x.find("{*}is") is not None else ""
                elif kind == "b" and value: value, side = "TRUE" if value == "1" else "FALSE", "center"
                elif kind == "e": side = "center"
                elif kind == "n" and value:
                    side = "right"
                    try: value = shown(float(value), style.get("code"), epoch1904)
                    except (ArithmeticError, ValueError): pass  # no number, or no date: as it is saved
                cell = {"c": c, "t": value, "s": s if s < len(styles) else 0}
                if f is not None and f.text:
                    cell["f"] = "=" + f.text
                    if not value: cell["t"], cell["raw"] = cell["f"], 1  # never calculated: saved by a script
                side = style.get("align") if style.get("align") in ("left", "center", "right") else side
                if side and side != "left": cell["a"] = side
                if style.get("sides"): cell["e"] = style["sides"]
                cells[c] = cell
            for c1, c2, r1, r2 in under.get(r, ()):
                if r == r1: heads[r1, c1] = cells.get(c1, {}).get("s", 0)
                # The borders around it: its right one is in its last cell.
                edge = "".join(k for k in styles[heads.get((r1, c1), 0)].get("sides", "") + cells.get(c2, {}).get("e", "").replace("l", "") if (k != "t" or r == r1) and (k != "b" or r == r2))
                for c in range(c1, c2 + 1):
                    if (r, c) != (r1, c1): cells.pop(c, None)
                if r != r1: cells[c1] = {"c": c1, "t": "", "s": heads.get((r1, c1), 0), "n": c2 - c1 + 1}
                elif c1 in cells: cells[c1]["n"] = c2 - c1 + 1
                if c1 in cells: cells[c1].update(e=edge, o=1)
            lines, wide = 1.0, lambda c, n=1: sum(widths.get(i, usual) for i in range(c, c + n))
            for c, cell in cells.items():
                n, longest = cell.get("n", 1), max(map(len, cell["t"].split("\n")))
                if styles[cell["s"]].get("wrap"):
                    lines = max(lines, sum(math.ceil(max(1, len(l)) / max(4, wide(c, n) - 1)) for l in cell["t"].split("\n")))
                elif n == 1 and cell["t"] and "a" not in cell:  # long text runs on over the empty cells after it
                    while min(longest + 1, 150) > wide(c, n) and c + n < COLS and not cells.get(c + n, {}).get("t") and "n" not in cells.get(c + n, {}): n += 1
                    if n > 1: cell["n"], cell["o"] = n, 1
            if el.get("hidden") not in ("1", "true"):
                gone = {i for cell in cells.values() for i in range(cell["c"] + 1, cell["c"] + cell.get("n", 1))}
                rows.append({"r": r + 1, "h": round(min(14, max(lines, float(el.get("ht") or tall) / 15)), 2), "cells": [cells[c] for c in sorted(cells) if c not in gone]})
                last = max([last, *(c["c"] + c.get("n", 1) for c in rows[-1]["cells"] if c["t"])])
            count, letters = count + len(cells), letters + sum(len(c["t"]) + len(c.get("f", "")) for c in cells.values())
            el.clear()
    while rows and not any(c["t"] or c.get("e") or styles[c["s"]].get("fill") for c in rows[-1]["cells"]): rows.pop()
    if not cut: rows += [{"r": i, "h": tall / 15, "cells": []} for i in range(rows[-1]["r"] + 1 if rows else 1, EMPTY[0] + 1)]
    last = min(max(last + 1, EMPTY[1]), COLS)
    for row in rows:
        row["cells"] = [c for c in row["cells"] if c["c"] < last]
        for c in row["cells"]:
            if c.get("n", 1) > last - c["c"]: c["n"] = last - c["c"]
    end = data.rfind(b"<row ") if data.rfind(b"<row ") >= 0 else data.rfind(b":row ")
    total = re.search(rb'\br="(\d+)"', data[end:end + 200]) if end >= 0 else None
    return {"names": [s.get("name") for s in sheets], "at": at, "widths": [round(widths.get(c, usual), 1) for c in range(last)], "rows": rows,
            "frozen": sum(row["r"] <= frozen for row in rows) if frozen <= 12 else 0, "grid": grid, "total": int(total[1]) if total else 0, "cut": cut,
            "styles": [{k: v for k, v in s.items() if v and k != "code"} for s in styles]}


if __name__ == "__main__":
    file, at, had = (sys.argv[1:] + ["0", ""])[:3] if len(sys.argv) < 4 else sys.argv[1:4]
    try:
        stamp = "" if file == "-" else "{0.st_mtime_ns}.{0.st_size}".format(os.stat(file))
        if not stamp or stamp != had: json.dump({**sheet(io.BytesIO(sys.stdin.buffer.read()) if file == "-" else file, int(at)), "stamp": stamp}, sys.stdout, ensure_ascii=True, separators=(",", ":"))
    except zipfile.BadZipFile: sys.exit("This isn't a readable .xlsx file (damaged, empty or locked with a password)")
    except FileNotFoundError: sys.exit("This file is gone")
    except Exception as e: sys.exit(f"Something in it isn't as expected ({type(e).__name__}: {e})")
