"""Typeset local Markdown with scanned illustrations and checked grids. No network."""

import argparse
import base64
import json
import re
import subprocess
from html import escape
from pathlib import Path

import pymupdf as pdf
import source as s

HERE = Path(__file__).resolve().parent
FONTS = "PingFang SC"


def b64(data):
    return base64.b64encode(data).decode()


def inline(t):
    t = re.sub(r"\\\((.+?)\\\)", lambda m: "$" + m[1] + "$", t)
    # Delimiters in formulas and code are literal. Only toggle bold between tokens.
    parts = re.split(r"(\\\$|\x60[^\x60]+\x60|\$(?:\\\$|[^$])+\$|\*\*)", t)
    acc = []
    bold = None
    for i, a in enumerate(parts):
        if not i % 2:
            if "$" in a:
                raise ValueError("unmatched math delimiter near " + t[:22])
            acc.append(escape(a))
        elif a == r"\$":
            acc.append("$")
        elif a == "**":
            if bold is None:
                bold = len(acc)
                acc.append("<strong>")
            else:
                bold = None
                acc.append("</strong>")
        elif a.startswith(chr(96)):
            acc.append("<code>" + escape(a[1:-1]) + "</code>")
        else:
            acc.append('<span data-math="' + escape(a[1:-1], quote=True) + '"></span>')
    if bold is not None:
        acc[bold] = "**"
    return "".join(acc)


def split(row):
    if not row.startswith("|") or not row.endswith("|"):
        raise ValueError("incomplete table row")
    buf = []
    cells = []
    math = False
    bsl = False
    for x in row[1:-1]:
        if x == "$" and not bsl:
            math = not math
        if x == "|" and not bsl and not math:
            cells.append("".join(buf).strip())
            buf = []
        elif x == "|" and bsl and not math:
            buf[-1] = "|"
        else:
            buf.append(x)
        bsl = (not bsl) and x == "\\"
    if math:
        raise ValueError("unbalanced formula in table")
    return cells + ["".join(buf).strip()]


def numeric(x, a, b):
    x = float(x)
    if not a <= x <= b:
        raise ValueError("dimension out of range")
    return x


def table(lines, opts):
    # An empty worksheet row is data. Only a Markdown header delimiter is structural.
    data = [split(row) for row in lines]
    if not data:
        raise ValueError("empty grid")
    cols = len(data[0])
    w = opts.get("w", [1] * cols)
    if any(len(r) != cols for r in data) or len(w) != cols:
        raise ValueError("table columns " + str([len(r) for r in data]))
    if len(data) > 1 and all(re.fullmatch(r":?-{3,}:?", value) for value in data[1]):
        data.pop(1)
    w = [numeric(v, 0.1, 500) for v in w]
    headers = int(numeric(opts.get("head", 1), 0, len(data)))
    fs = numeric(opts.get("fs", 0.86), 0.55, 1.25)
    ht = numeric(opts.get("h", 2.12), 1.05, 18)
    custom = opts.get("rows", {})
    acc = [f'<table class="sheet" style="font-size:{fs}em;--h:{ht}em"><colgroup>']
    for v in w:
        acc.append(f'<col style="width:{v / sum(w) * 100:.3f}%">')
    acc.append("</colgroup>")
    leaders = {}
    for i, row in enumerate(data):
        for j, t in enumerate(row):
            if t in ("^", ">"):
                prev = (i - 1, j) if t == "^" else (i, j - 1)
                if prev not in leaders:
                    raise ValueError("invalid span")
                leaders[i, j] = leaders[prev]
            else:
                leaders[i, j] = (i, j)
    groups = {}
    for cell, anchor in leaders.items():
        groups.setdefault(anchor, []).append(cell)
    for i, row in enumerate(data):
        if i in opts.get("sep", []):
            acc.append(f'<tr class="sep"><td colspan="{cols}"></td></tr>')
        sty = ' class="avg"' if any(t in ("平均", "平均值") for t in row) else ""
        if str(i) in custom:
            sty += f' style="--h:{numeric(custom[str(i)], 1, 22)}em"'
        acc.append("<tr" + sty + ">")
        for j, t in enumerate(row):
            if leaders[i, j] != (i, j):
                continue
            cells = groups[i, j]
            nr = max(z[0] for z in cells) - i + 1
            nc = max(z[1] for z in cells) - j + 1
            if nr * nc != len(cells):
                raise ValueError("non rectangular merge")
            tag = "th" if i < headers else "td"
            attrs = ""
            if nr > 1:
                attrs += f' rowspan="{nr}"'
            if nc > 1:
                attrs += f' colspan="{nc}"'
            if j in opts.get("left", []):
                attrs += ' class="left"'
            acc.append(
                f"<{tag}{attrs}>"
                + "<br>".join(inline(v) for v in t.split("<br>"))
                + f"</{tag}>"
            )
        acc.append("</tr>")
    return "".join(acc) + "</table>"


def getimg(work, n):
    data = (work / f"clean/{n}.jpg").read_bytes()
    item = s.read(work / "release.json")["pages"][str(n)]
    if s.sha(data) != item["sha256"]:
        raise ValueError("image mismatch " + str(n))
    return data


def figure(work, n, args, icon=False):
    a = args.split()
    if len(a) not in (5, 6):
        raise ValueError("figure L T R B height [width]")
    l, t, r, b, h = map(float, a[:5])
    width = numeric(a[5], 18, 521) if len(a) > 5 else 515
    if not (0 <= l < r <= 1000 and 0 <= t < b <= 1000):
        raise ValueError("crop beyond page")
    numeric(h, 6, 35 if icon else 732)
    if icon:
        width = min(width, 82)
    with pdf.open("jpeg", getimg(work, n)) as d:
        p = d[0]
        w, y = p.rect.width, p.rect.height
        q = p.get_pixmap(
            matrix=pdf.Matrix(1.35, 1.35),
            clip=pdf.Rect(l * w / 1e3, t * y / 1e3, r * w / 1e3, b * y / 1e3),
            alpha=False,
        )
        scaled = min(width, h * q.width / q.height)
        blob = q.tobytes("jpeg", jpg_quality=96)
        image = f'<img alt="PDF {n}" src="data:image/jpeg;base64,{b64(blob)}" style="width:{scaled:.2f}pt">'
        return image if icon else "<figure>" + image + "</figure>"


def fragments(work, n, parts):
    if not isinstance(parts, list) or len(parts) < 3 or len(parts) % 2 != 1:
        raise ValueError("bad inline scan")
    out = []
    with pdf.open("jpeg", getimg(work, n)) as doc:
        p = doc[0]
        x, y = p.rect.width, p.rect.height
        for k, value in enumerate(parts):
            if k % 2 == 0:
                if not isinstance(value, str):
                    raise TypeError("expected text")
                out.append(escape(value))
                continue
            if not isinstance(value, list) or len(value) != 5:
                raise ValueError("bad inline bounds")
            l, t, r, b, h = map(float, value)
            if not (0 <= l < r <= 1000 and 0 <= t < b <= 1000 and 0.4 <= h <= 3.5):
                raise ValueError("bad inline crop")
            im = p.get_pixmap(
                clip=pdf.Rect(l * x / 1000, t * y / 1000, r * x / 1000, b * y / 1000),
                matrix=pdf.Matrix(1.45, 1.45),
                alpha=False,
            )
            width = h * im.width / im.height
            out.append(
                f'<img class="facsimile" alt="原页行内公式" src="data:image/png;base64,{b64(im.tobytes("png"))}" style="width:{width:.3f}em;max-width:100%;height:auto;vertical-align:middle">'
            )
    return "<p>" + "".join(out) + "</p>"


def blocks(work, n, text, edited):
    text = re.sub(
        r"\$\$(.+?)\$\$",
        lambda m: "\n$$" + m[1].strip().replace("\n", " ") + "$$\n",
        text,
        flags=re.DOTALL,
    )
    text = re.sub(
        r"\\\[(.*?)\\\]",
        lambda m: "\n$$" + m[1].strip().replace("\n", " ") + "$$\n",
        text,
        flags=re.DOTALL,
    )
    rows = [r.strip() for r in text.splitlines() if r.strip()]
    acc = []
    i = 0
    cfg = None
    while i < len(rows):
        line = rows[i]
        i += 1
        if line.startswith("|") and line.endswith("|"):
            ls = [line]
            while i < len(rows) and rows[i].startswith("|") and rows[i].endswith("|"):
                ls.append(rows[i])
                i += 1
            acc.append(table(ls, cfg or {}))
            cfg = None
            continue
        if cfg is not None:
            raise ValueError("table directive must precede table")
        if edited and line.startswith("@"):
            op, _, params = line.partition(" ")
            if op == "@fragments":
                acc.append(fragments(work, n, json.loads(params)))
            elif op in ("@margin", "@margin-json"):
                value = params if op == "@margin" else json.loads(params)
                if not isinstance(value, str):
                    raise ValueError("invalid margin")
                acc.append(
                    '<aside class="sidenote"><p>' + escape(value) + "</p></aside>"
                )
            elif op == "@literal":
                value = json.loads(params)
                if not isinstance(value, str):
                    raise ValueError("literal requires a JSON string")
                acc.append("<p>" + escape(value) + "</p>")
            elif op == "@table":
                cfg = json.loads(params)
            elif op == "@figure":
                acc.append(figure(work, n, params))
            elif op == "@icon":
                if not acc or not acc[-1].endswith("</p>"):
                    raise ValueError("icon must follow a paragraph")
                acc[-1] = acc[-1][:-4] + figure(work, n, params, True) + "</p>"
            elif op == "@lines":
                a = params.split()
                k = int(numeric(a[0], 1, 36))
                height = numeric(a[1], 8, 65) if len(a) == 2 else 23
                acc.append(
                    f'<div class="lines" style="--rh:{height}pt">'
                    + k * '<div class="line"></div>'
                    + "</div>"
                )
            elif op == "@toc":
                target, desc = params.split(" ", 1)
                page, label = desc.split(" ", 1) if " " in desc else (target, desc)
                acc.append(
                    f'<div class="entry" data-target="{int(target)}"><span>{inline(label)}</span><i></i><b>{escape(page)}</b></div>'
                )
            elif op == "@space":
                acc.append(f'<div style="height:{numeric(params, 1, 420)}pt"></div>')
            elif op[1:] in (
                "caption",
                "center",
                "warning",
                "tagline",
                "subhead",
                "detail",
                "quote",
                "verse",
                "step",
                "legend",
            ):
                acc.append(f'<p class="{op[1:]}">' + inline(params) + "</p>")
            elif op == "@rule":
                acc.append("<hr>")
            elif op == "@original" and len(rows) == 1:
                acc.append('<div class="plate"></div>')
            else:
                raise ValueError("bad layout instruction " + op)
            continue
        if line.startswith("$$") and line.endswith("$$"):
            acc.append(
                '<div class="formula" data-math="'
                + escape(line[2:-2].strip())
                + '"></div>'
            )
            continue
        h = re.match(r"^(#{1,5})\s+(.+)", line)
        if h:
            level = min(3, len(h[1]))
            acc.append(f"<h{level}>" + inline(h[2]) + f"</h{level}>")
            continue
        if re.match(r"^图中[：:]", line):
            acc.append('<p class="caption">' + inline(line[3:]) + "</p>")
            continue
        if line == "---":
            acc.append("<hr>")
            continue
        m = re.match(r"^((?:\d+[.、)]|\([a-z0-9]+\)|（[a-z0-9]+）|[-•]))\s*(.*)", line)
        if m and not re.match(r"^\d+\.\d", line):
            acc.append(
                '<p class="q"><b>' + escape(m[1]) + "</b>" + inline(m[2]) + "</p>"
            )
        else:
            acc.append("<p>" + inline(line) + "</p>")
    if cfg is not None:
        raise ValueError("orphan table schema")
    return "\n".join(acc)


def source_text(work, n, strict):
    path = work / f"edit/{n}.md"
    if not path.exists() and not strict:
        path = work / f"draft/{n}.md"
    if not path.exists() or not path.read_text().strip():
        raise ValueError("missing edit " + str(n))
    return path.read_text().strip(), path.parent.name == "edit"


def make(work, pp, strict=True):
    meta = s.read(work / "book.json")
    mf = s.read(work / "manifest.json")
    N = mf["count"]
    if not pp or sorted(set(pp)) != pp or min(pp) < 1 or max(pp) > N:
        raise ValueError("invalid page set")
    text = [
        """<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">""",
        "<title>"
        + escape(meta["title"])
        + "</title><style>"
        + (HERE / "style.css").read_text()
        + "</style></head><body>",
    ]
    for n in pp:
        t, edited = source_text(work, n, strict)
        a = meta.get("pages", {}).get(str(n), {})
        if (a.get("kind") == "plate") != (edited and t == "@original"):
            raise ValueError(f"page {n}: plate and @original must match")
        try:
            b = blocks(work, n, t, edited)
        except Exception as e:
            raise ValueError(f"page {n}: {e}") from e
        variant = a.get("kind", "reading")
        if variant not in (
            "reading",
            "front",
            "back",
            "contents",
            "copyright",
            "plate",
            "dense",
            "opening",
        ):
            raise ValueError("invalid style")
        tag = escape(a.get("title", f"第 {n} 页"))
        ch = escape(a.get("chapter", ""))
        code = escape(meta.get("code", ""))
        title = escape(meta["title"])
        color = int(numeric(a.get("accent", 0), 0, 4))
        size = numeric(a.get("size", 12.5), 8, 21)
        lead = numeric(a.get("leading", 1.49), 1.05, 2.1)
        zh = escape(meta.get("edition", "简体中文译本"))
        folio = escape(str(a.get("folio", "")))
        folio = "　·　书内第 " + folio + " 页" if folio else ""
        text.append(f'''<article data-n="{n}" data-max="{size}" class="{variant} theme{color}" style="--lead:{lead}">
   <header><div><b>{code}</b>　{title}</div><div><strong>{ch}</strong>　{tag}</div></header>
   <main>{b}</main>
   <footer><span>{zh}{folio}</span><span>原 PDF　<b>{n:03d}</b>　/　{N}</span></footer></article>''')
    return "\n".join(text) + "</body></html>"


def outline(meta, pp):
    toc = []
    for j, n in enumerate(pp):
        row = meta.get("pages", {}).get(str(n), {})
        if row.get("bookmark"):
            lv = min(int(row["bookmark"]), 1 + toc[-1][0] if toc else 1)
            toc.append([lv, row.get("toc") or row.get("title") or str(n), j + 1])
    return toc or [[1, meta["title"], 1]]


def verify_render(work, fresh):
    if not (work / "render-proof.json").is_file():
        raise ValueError("no render proof, rerender")
    proof = s.read(work / "render-proof.json")
    if proof.get("book.html") != s.sha(fresh.encode("utf8")):
        raise ValueError("source changed, rerender")
    for name in ["book.html", "render.pdf", "geometry.json"]:
        if proof.get(name) != s.filehash(work / name):
            raise ValueError("stale " + name + ", rerender")


def save_verified(doc, path):
    # Avoid aggressive xref deduplication of Chromium Type 3 font resources.
    temp = path.with_suffix(".part.pdf")
    doc.save(temp, garbage=1, deflate=True)
    with pdf.open(temp) as saved:
        if len(saved) != len(doc):
            raise ValueError("saved page count differs")
        for page in saved:
            if any(not item[2] for item in page.get_fonts()):
                raise ValueError(f"bad embedded font on saved page {page.number + 1}")
    temp.replace(path)


def finish(work, out, part=False):
    work = Path(work)
    out = Path(out)
    out.mkdir(exist_ok=True, parents=True)
    meta = s.read(work / "book.json")
    geom = s.read(work / "geometry.json")
    pp = [p["n"] for p in geom]
    mf = s.read(work / "manifest.json")
    if not part and pp != list(range(1, mf["count"] + 1)):
        raise ValueError("incomplete render")
    toc = outline(meta, pp)
    with pdf.open(work / "render.pdf") as pages, pdf.open() as zh, pdf.open() as side:
        if len(pages) != len(pp):
            raise ValueError("page break error")
        for j, n in enumerate(pp):
            g = geom[j]
            if g.get("errors"):
                raise ValueError(("format issue", n, g["errors"]))
            row = meta.get("pages", {}).get(str(n), {})
            clean = getimg(work, n)
            cz = zh.new_page(width=595, height=842)
            view = side.new_page(width=1200, height=842)
            place = pdf.Rect(0, 0, 595, 842)
            right = place + (605, 0, 605, 0)
            if row.get("kind") == "plate":
                cz.insert_image(place, stream=clean)
            else:
                cz.show_pdf_page(place, pages, j)
            view.insert_image(place, stream=clean)
            view.draw_rect(
                pdf.Rect(595, 0, 605, 842), fill=(0.89, 0.93, 0.94), color=None
            )
            if row.get("kind") == "plate":
                view.insert_image(right, stream=clean)
            else:
                view.show_pdf_page(right, pages, j)
        for doc, title, shift, fn in [
            (zh, "中文版", 0, "Chinese"),
            (side, "原文与中文对照", 605, "Parallel"),
        ]:
            doc.set_toc(toc)
            doc.set_metadata(
                {
                    "title": meta["title"] + " · " + title,
                    "author": meta.get("author", ""),
                    "subject": meta.get("edition", ""),
                }
            )
            for j, row in enumerate(geom):
                for k in row["links"]:
                    if int(k["target"]) not in pp:
                        if part:
                            continue
                        raise ValueError("TOC destination missing")
                    y = float(k["y"])
                    dest = pp.index(int(k["target"]))
                    doc[j].insert_link(
                        {
                            "kind": pdf.LINK_GOTO,
                            "from": pdf.Rect(
                                38 + shift, y, 557 + shift, y + float(k.get("h", 21))
                            ),
                            "page": dest,
                            "to": pdf.Point(0, 0),
                        }
                    )
            path = out / (fn + ".pdf")
            save_verified(doc, path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["make", "finish", "all"])
    ap.add_argument("work", type=Path)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--preview", help="comma-separated original PDF page ids")
    args = ap.parse_args()
    w = args.work.resolve()
    nums = (
        list(range(1, s.read(w / "manifest.json")["count"] + 1))
        if not args.preview
        else [int(v) for v in args.preview.split(",")]
    )
    if args.mode in ("make", "all"):
        s.save(w / "book.html", make(w, nums, not args.preview))
    if args.mode == "all":
        subprocess.run(["node", str(HERE / "print.cjs"), str(w)], check=True)
    if args.mode in ("finish", "all"):
        verify_render(w, make(w, nums, not args.preview))
        finish(
            w,
            args.out or (w / "preview" if args.preview else w / "output"),
            bool(args.preview),
        )


if __name__ == "__main__":
    main()
