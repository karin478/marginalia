"""Create reflowable EPUB 3 from a checked local page manuscript, with optional facsimiles."""

import argparse
import base64
import copy
import datetime
import json
import math
import posixpath
import re
import struct
import subprocess
import uuid
import xml.etree.ElementTree as E
import zipfile
import zlib
from html import escape
from pathlib import Path
from urllib.parse import unquote, urlsplit

import compose as c
import pymupdf as pdf
import source as s

HERE = Path(__file__).resolve().parent
XML = '<?xml version="1.0" encoding="utf-8"?>\n'
PUB = "http://www.idpf.org/2007/ops"
XHTML = "http://www.w3.org/1999/xhtml"
MIME = "application/epub+zip"


def raw(node):
    return E.tostring(node, encoding="unicode", method="xml")


def tree(text):
    # The renderer owns these tags. All strings in the manuscript were escaped upstream.
    text = re.sub(r"<(img|col|hr|br)(\b[^>]*?)(?<!/)>", r"<\1\2 />", text)
    return E.fromstring("<section>" + text + "</section>")


def strip(tag):
    return tag.rsplit("}", 1)[-1]


def native(mml):
    """Accept a small, lossless subset of KaTeX MathML as reader-native text."""

    def convert(node):
        k = strip(node.tag)
        if k in ("annotation", "annotation-xml"):
            return ""
        if k == "mspace":
            return "\u2009"
        if k in ("mi", "mo", "mn", "mtext"):
            text = escape(node.text or "")
            if (
                k == "mi"
                and len(text) == 1
                and node.get("mathvariant", "italic") == "italic"
            ):
                return "<i>" + text + "</i>"
            return text
        if k in ("msub", "msup") and len(node) == 2:
            tag = "sub" if k == "msub" else "sup"
            return (
                convert(node[0]) + "<" + tag + ">" + convert(node[1]) + "</" + tag + ">"
            )
        if k in ("math", "span", "semantics", "mrow", "mstyle"):
            return "".join(convert(child) for child in node)
        raise ValueError(k)

    try:
        value = convert(E.fromstring(mml.replace("&nbsp;", "&#160;")))
        if not value.strip() or "\u2061" in value:
            return None
        return value
    except (ValueError, E.ParseError):
        return None


def chapters(meta, n):
    pages = meta.get("pages", {})
    groups = []
    for i in range(1, n + 1):
        a = pages.get(str(i), {})
        previous = pages.get(str(i - 1), {})
        if (
            not groups
            or bool(a.get("auxiliary")) != bool(previous.get("auxiliary"))
            or (a.get("bookmark") == 1 and not a.get("at_heading"))
            or a.get("kind") in ("contents", "front", "back")
            or previous.get("kind") in ("contents", "front")
            or (
                len(groups[-1]) >= (54 if meta.get("epub", {}).get("prose") else 26)
                and i not in meta.get("epub", {}).get("join_previous", [])
            )
        ):
            groups.append([])
        groups[-1].append(i)
    return groups


def empty_cells(table):
    return sum(
        not "".join(x.itertext()).strip()
        and x.find(".//img") is None
        and x.find(".//*[@data-math]") is None
        for row in table.iter("tr")
        if row.get("class") != "sep"
        for x in row.findall("td")
    )


def spacing(text):
    return re.sub(" +([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])$", r" \1", re.sub("　{2,}", "　", text))


def mobile_tables(table, plan=None):
    """Project a grid onto narrower groups without forgetting merged cells or left keys."""
    width = len(table.findall("colgroup/col"))
    if not width:
        raise ValueError("no source columns")
    rows = []
    until = [0] * width
    for idx, row in enumerate(table.findall("tr")):
        cells = []
        col = 0
        for cell in row:
            while col < width and until[col] > idx:
                col += 1
            span = int(cell.get("colspan", "1"))
            down = int(cell.get("rowspan", "1"))
            if col + span > width or any(
                until[j] > idx for j in range(col, col + span)
            ):
                raise ValueError("overlapping table spans")
            for j in range(col, col + span):
                until[j] = idx + down
            cells.append((set(range(col, col + span)), cell))
            col += span
        if any(z <= idx for z in until):
            raise ValueError("incomplete table")
        rows.append((row.get("class"), cells))
    if any(z > len(rows) for z in until):
        raise ValueError("rowspan beyond table")
    if not plan:
        if width <= 5:
            plan = [list(range(width))]
        elif (
            not any(True for _ in table.iter("th"))
            or len(rows) == 2
            and all(not "".join(col.itertext()).strip() for _, col in rows[1][1])
        ):
            plan = [list(range(i, min(i + 4, width))) for i in range(0, width, 4)]
        else:
            # Balance the repeated key and remaining columns, including a three-column subheading.
            count = math.ceil((width - 1) / 4)
            lengths = [
                (width - 1) // count + int(j < (width - 1) % count)
                for j in range(count)
            ]
            plan = []
            start = 1
            for length in lengths:
                plan.append([0, *range(start, start + length)])
                start += length
    if set().union(*[set(q) for q in plan]) != set(range(width)) or any(
        not q or len(q) > 5 or sorted(set(q)) != q for q in plan
    ):
        raise ValueError("missing or invalid projected columns")
    output = []
    for part in plan:
        out = E.Element("table", {"class": "grid cols" + str(len(part))})
        for style, cells in rows:
            attrs = {"class": style} if style else {}
            tr = E.SubElement(out, "tr", attrs)
            for source, el in cells:
                columns = source.intersection(part)
                if not columns:
                    continue
                item = copy.deepcopy(el)
                item.attrib.pop("colspan", None)
                item.attrib.pop("style", None)
                if len(columns) > 1:
                    item.set("colspan", str(len(columns)))
                if item.tag == "th" and len(columns) == 1:
                    item.set("scope", "col")
                tr.append(item)
            if not len(tr):
                out.remove(tr)
        output.append(out)
    return output


def content(w, n, meta):
    t, _ = c.source_text(w, n, True)
    if bool(t == "@original") != (
        meta.get("pages", {}).get(str(n), {}).get("kind") == "plate"
    ):
        raise ValueError(f"plate mismatch {n}")
    if re.search(r"\x60\x60\x60|<think>|sk-or-[a-zA-Z0-9_\-]{18,}", t):
        raise ValueError(f"unreviewed content p{n}")
    return tree(c.blocks(w, n, t, True))


def itemkey(el):
    return el.attrib["data-math"], el.tag == "div"


def math_assets(pages, assets, cache):
    items = list(
        dict.fromkeys(
            itemkey(el)
            for part in pages
            for el in part.iter()
            if "data-math" in el.attrib
        )
    )
    if not items:
        return {}
    args = [dict(tex=key[0], block=key[1]) for key in items]
    marker = s.sha(
        json.dumps(args, ensure_ascii=False).encode()
        + (HERE / "flow-math.cjs").read_bytes()
        + (HERE / "print.cjs").read_bytes()
    )
    tmp = cache / marker[:16]
    tmp.mkdir(exist_ok=True, parents=True)
    f = tmp / "math.pdf"
    data = tmp / "math-out.json"
    proof = tmp / "fingerprint"
    if not (
        proof.is_file()
        and f.exists()
        and data.exists()
        and proof.read_text() == marker + s.filehash(f) + s.filehash(data)
    ):
        s.save(tmp / "math-in.json", args)
        subprocess.run(
            ["node", str(HERE / "flow-math.cjs"), str(tmp.resolve())], check=True
        )
        s.save(proof, marker + s.filehash(f) + s.filehash(data))
    metrics = s.read(data)
    out = {}
    with pdf.open(f) as doc:
        if len(metrics) != len(items) or len(doc) != len(items):
            raise ValueError("bad equation pagination")
        for i, (entry, (tex, block)) in enumerate(zip(metrics, items)):
            native_text = (
                native(entry["mml"]) if not block and entry["width"] < 12 else None
            )
            if native_text is not None:
                out[tex, block] = f'<span class="math">{native_text}</span>'
            else:
                q = doc[i]
                x1, y1, x2, y2 = entry["box"]
                sx = q.rect.width / 2400
                sy = q.rect.height / 420
                clip = pdf.Rect(x1 * sx - 1, y1 * sy - 1, x2 * sx + 1, y2 * sy + 1)
                pix = q.get_pixmap(
                    matrix=pdf.Matrix(3, 3), clip=clip, colorspace=pdf.csGRAY
                )
                if min(pix.samples) > 175:
                    raise ValueError("empty math render")
                path = f"images/f{i + 1:04}.png"
                assets[path] = pix.tobytes("png")
                width = entry["width"] + 0.1
                style = f"width:{width:.2f}em;max-width:100%;height:auto"
                if not block:
                    style += f";vertical-align:-{min(1.9, entry['depth'] + 0.04):.2f}em"
                kind = "div" if block else "span"
                cl = "math display" if block else "math"
                alt = " ".join(tex.split())
                out[tex, block] = (
                    f'<{kind} class="{cl}"><img class="eq" src="{path}" alt="{escape(alt)}" style="{style}" /></{kind}>'
                )
    return out


def resized(blob, width=1480, quality=88):
    with pdf.open("jpeg", blob) as doc:
        p = doc[0]
        f = width / p.rect.width
        if pdf.Pixmap(blob).width <= width:
            return blob
        return p.get_pixmap(matrix=pdf.Matrix(f, f)).tobytes(
            "jpeg", jpg_quality=quality
        )


def one_bit(width, height, pixels):
    """Encode a strictly two-tone grayscale raster. Never threshold a gray scan."""
    if (
        width < 1
        or height < 1
        or len(pixels) != width * height
        or pixels.strip(b"\x00\xff")
    ):
        return None

    def chunk(header, data):
        return (
            struct.pack(">I", len(data))
            + header
            + data
            + struct.pack(">I", zlib.crc32(header + data))
        )

    n = (width + 7) // 8
    table = b"0" * 255 + b"1"
    rows = bytearray()
    for start in range(0, len(pixels), width):
        row = pixels[start : start + width].translate(table)
        rows.append(0)
        rows.extend((int(row, 2) << (8 * n - width)).to_bytes(n, "big"))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">2I5B", width, height, 1, 0, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(rows, 6))
        + chunk(b"IEND", b"")
    )


def monochrome(w, mf, path, assets):
    """Use visible page pixels only on unmasked local sources."""
    release = s.read(w / "release.json")
    if (
        mf["language"] not in ("zh", "zh-Hant", "en")
        or release.get("language") != mf["language"]
        or release.get("send") != []
        or release["source"] != mf["sha256"]
        or s.filehash(path) != mf["sha256"]
        or mf.get("raw")
        or any(
            release["pages"][str(n)].get("redactions") != []
            for n in range(1, mf["count"] + 1)
        )
    ):
        raise ValueError(
            "bilevel mode requires the original local source without redactions"
        )
    with pdf.open(path) as doc:
        if not doc.is_pdf or doc.page_count != mf["count"]:
            raise ValueError("wrong scan source")
        for n, p in enumerate(doc, 1):
            ims = p.get_images(full=True)
            if (
                len(ims) != 1
                or ims[0][4:6] != (1, "DeviceGray")
                or ims[0][1]
                or p.rotation
                or p.first_annot
                or p.first_widget
                or p.get_drawings()
                or p.get_text().strip()
            ):
                continue
            w0, h0 = ims[0][2:4]
            if w0 * h0 > 30_000_000 or max(w0, h0) > 10000:
                continue
            box = p.get_image_bbox(ims[0])
            if max(abs(a - b) for a, b in zip(box, p.rect)) > 0.01:
                continue
            if mf.get("surface") == "flow":
                from flow import surface

                image = surface(p, False)
            else:
                image = s.render(p, False)
            if s.sha(image) != release["pages"][str(n)]["sha256"]:
                raise ValueError(f"page {n} differs from the reviewed image")
            mat = pdf.Matrix(w0 / p.rect.width, h0 / p.rect.height)
            visible = p.get_pixmap(matrix=mat, colorspace=pdf.csGRAY, alpha=False)
            if (visible.width, visible.height) != (w0, h0):
                continue
            pixels = visible.samples
            data = one_bit(w0, h0, pixels)
            if data is not None and pdf.Pixmap(data).samples == pixels:
                assets[f"images/src{n:04}.png"] = data
    if s.filehash(path) != mf["sha256"]:
        raise ValueError("scan source changed during conversion")


def cover(w, meta, first, cover_pdf, n):
    if cover_pdf:
        with pdf.open(cover_pdf) as doc:
            if len(doc) != n:
                raise ValueError("cover source page count mismatch")
            p = doc[0]
            z = 1440 / p.rect.width
            return p.get_pixmap(matrix=pdf.Matrix(z, z)).tobytes("jpeg", jpg_quality=92)
    if meta.get("pages", {}).get("1", {}).get("kind") in (
        "front",
        "plate",
    ) and meta.get("epub", {}).get("use_first_scan"):
        return resized(c.getimg(w, 1))
    # Make a self-contained title card from text and an optional approved illustration.
    with pdf.open() as book:
        page = book.new_page(width=660, height=920)
        page.draw_rect(page.rect, fill=(0.96, 0.97, 0.95), color=None)
        page.draw_rect(pdf.Rect(54, 68, 606, 76), fill=(0.0, 0.38, 0.37), color=None)
        title = meta["title"]
        for size in [54, 44, 36, 28, 21, 16]:
            if (
                page.insert_textbox(
                    pdf.Rect(54, 133, 608, 377),
                    title,
                    fontname="china-s",
                    fontsize=size,
                    color=(0.07, 0.18, 0.24),
                    lineheight=1.25,
                )
                >= 0
            ):
                break
        fig = first.find("figure/img")
        if fig is not None:
            page.insert_image(
                pdf.Rect(54, 388, 606, 695),
                stream=base64.b64decode(fig.get("src").split(",")[1]),
            )
        page.insert_textbox(
            pdf.Rect(54, 730, 606, 816),
            meta.get("author", ""),
            fontname="china-s",
            fontsize=20,
            color=(0.14, 0.25, 0.3),
        )
        page.insert_textbox(
            pdf.Rect(54, 820, 606, 893),
            meta.get("edition", ""),
            fontname="china-s",
            fontsize=16,
            color=(0.0, 0.36, 0.36),
        )
        return page.get_pixmap(matrix=pdf.Matrix(2, 2)).tobytes("jpeg", jpg_quality=91)


def document(title, body, lang, kind=""):
    return (
        XML
        + f'''<html xmlns="{XHTML}" xmlns:epub="{PUB}" lang="{lang}" xml:lang="{lang}"><head>
 <title>{escape(title)}</title><link rel="stylesheet" type="text/css" href="reader.css"/></head>
 <body class="{kind}">{body}</body></html>'''
    )


def content_title(meta, n):
    a = meta.get("pages", {}).get(str(n), {})
    return (
        a.get("toc")
        or "　".join(x for x in (a.get("chapter"), a.get("title")) if x)
        or f"第 {n} 页"
    )


def list_tree(points, uid, root_title):
    # A shared tree keeps EPUB 3 contents and NCX navigation in the same order.
    root = E.Element("ol")
    nav = E.Element("navMap")
    stack = [(root, nav)]
    depth = 1
    for i, (level, label, target) in enumerate(points, 1):
        level = max(1, min(6, level))
        if level < len(stack):
            stack = stack[:level]
        if level > len(stack) and len(stack[-1][0]):
            stack.append((E.SubElement(stack[-1][0][-1], "ol"), stack[-1][1][-1]))
        depth = max(depth, len(stack))
        ol, nc = stack[-1]
        E.SubElement(E.SubElement(ol, "li"), "a", href=target).text = label
        pt = E.SubElement(nc, "navPoint", id="item-" + str(i), playOrder=str(i))
        E.SubElement(E.SubElement(pt, "navLabel"), "text").text = label
        E.SubElement(pt, "content", src=target)
    ncx = (
        XML
        + f'''<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="{uid}"/><meta name="dtb:depth" content="{depth}"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head><docTitle><text>{escape(root_title)}</text></docTitle>{raw(nav)}</ncx>'''
    )
    return raw(root), ncx


def add_math(part, eqs):
    for parent in list(part.iter()):
        for i, el in enumerate(list(parent)):
            if "data-math" not in el.attrib:
                continue
            new = E.fromstring(eqs[itemkey(el)])
            new.tail = el.tail
            parent[i] = new


CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩"
NOTE_SYMBOL = re.compile("[" + CIRCLED + "]")


def note_field(el):
    # Only the plain text fields produced by the scan composer are eligible.
    # In a list item the bullet is in <b> and the sentence is its tail.
    if el.tag in ("p", "h1", "h2", "h3") and not el.attrib and not len(el):
        return el, None, el.text or ""
    if el.tag == "p" and el.get("class") == "q" and len(el) == 1 and el[0].tag == "b":
        return el, el[0], el[0].tail or ""
    if (
        el.tag == "aside"
        and el.get("class") == "sidenote"
        and len(el) == 1
        and el[0].tag == "p"
        and not len(el[0])
    ):
        return el[0], None, el[0].text or ""
    return None


def footnote_count(part):
    """Match only a one-to-one set of inline marks and terminal note paragraphs."""
    count = 0
    for block in reversed(part):
        value = block.text or ""
        if (
            block.tag != "p"
            or len(block)
            or block.attrib
            or not value
            or value[0] not in CIRCLED
        ):
            break
        if not 3 <= len(value[1:].strip()) <= 5000 or NOTE_SYMBOL.search(value, 1):
            return 0
        count += 1
    if not count or count >= len(part) or count > len(CIRCLED):
        return 0
    markers = CIRCLED[:count]
    if "".join(el.text[0] for el in part[-count:]) != markers:
        return 0
    seen = []
    for el in part[:-count]:
        text = "".join(el.itertext())
        found = NOTE_SYMBOL.findall(text)
        if not found:
            continue
        field = note_field(el)
        if (
            not field
            or NOTE_SYMBOL.findall(field[2]) != found
            or field[2].lstrip()[0] in CIRCLED
        ):
            return 0
        seen.extend(found)
    return count if "".join(seen) == markers else 0


def detach_notes(part, n):
    count = footnote_count(part)
    if not count:
        return []
    E.register_namespace("epub", PUB)
    notes = part[-count:]
    del part[-count:]
    linked = []
    for el in part:
        field = note_field(el)
        if not field or not NOTE_SYMBOL.search(field[2]):
            continue
        block, bullet, value = field
        pieces = re.split("([①-⑩])", value)
        if bullet is not None:
            bullet.tail = pieces[0]
        else:
            block.text = pieces[0]
        for symbol, tail in zip(pieces[1::2], pieces[2::2]):
            i = len(linked)
            key = f"{n:04}-{i + 1}"
            ref = "r-note-" + key
            target = "note-" + key
            typ = "{" + PUB + "}type"
            a = E.SubElement(
                block,
                "a",
                {
                    "id": ref,
                    "href": "#" + target,
                    typ: "noteref",
                    "role": "doc-noteref",
                },
            )
            a.text = symbol
            a.tail = tail
            aside = E.Element(
                "aside",
                {
                    "id": target,
                    typ: "footnote",
                    "role": "doc-footnote",
                    "class": "sidenote",
                },
            )
            back = E.SubElement(
                E.SubElement(aside, "p"),
                "a",
                {"href": "#" + ref, typ: "backlink", "role": "doc-backlink"},
            )
            back.text = symbol
            back.tail = notes[i].text[1:]
            linked.append(aside)
    return linked


def stitch(parts, meta, paired, groups):
    joins = meta.get("epub", {}).get("join_previous", [])
    if not joins:
        return
    if (
        not isinstance(joins, list)
        or any(type(i) != int or not 2 <= i <= len(parts) for i in joins)
        or len(joins) != len(set(joins))
    ):
        raise ValueError("bad page joins")
    E.register_namespace("epub", PUB)
    for n in sorted(joins, reverse=True):
        if any(g[0] == n for g in groups):
            raise ValueError(f"join across chapters on p{n}")
        previous, current = parts[n - 2 : n]
        if not len(previous) or not len(current):
            raise ValueError("no paragraph to join")
        a, b = previous[-1], current[0]
        if any(
            t.tag != "p" or t.attrib or t.find(".//img") is not None for t in [a, b]
        ):
            raise ValueError(f"only plain paragraphs can be joined on p{n}")
        mark = E.SubElement(
            a,
            "span",
            {
                "id": f"p{n:04}",
                "{" + PUB + "}type": "pagebreak",
                "role": "doc-pagebreak",
                "title": str(n),
                "aria-label": str(n),
            },
        )
        if paired:
            mark = E.SubElement(a, "sup")
            E.SubElement(mark, "a", href=f"ref{n:04d}.xhtml").text = f"〔{n}〕"
        mark.tail = b.text or ""
        a.extend(list(b))
        current.remove(b)


def make_chapter_page(w, meta, n, part, assets, eqs, links, paired):
    p = copy.deepcopy(part)
    for node in p.iter():
        if node.text:
            node.text = spacing(node.text)
        if node.tail:
            node.tail = spacing(node.tail)
    page = meta.get("pages", {}).get(str(n), {})
    kind = page.get("kind", "reading")
    pg = f"p{n:04}"
    name = content_title(meta, n)
    opts = meta.get("epub", {})
    english = opts.get("language") == "en"
    prose = opts.get("prose") is True
    if page.get("at_heading"):
        head = p.find("h1")
        if head is None:
            raise ValueError(f"page {n} needs a first-level heading for navigation")
        head.set("id", f"h{n:04}")
        head.set("class", "chapter-start")
    prefix = escape(str(page.get("folio", "")))
    badge = f"原书 {prefix}　·　PDF {n}" if prefix else f"PDF {n}"
    b = f'<span id="{pg}" epub:type="pagebreak" role="doc-pagebreak" title="{n}" aria-label="{n}">{"" if prose and not paired else badge}</span>'
    if paired:
        label = "View original" if english else "查看原页"
        b += f'　<a href="ref{n:04d}.xhtml">{label} ↗</a>'
    if n in opts.get("join_previous", []):
        b = ""
    if kind not in (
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
    result = [
        f'<div class="leaf {kind} tone{int(page.get("accent", 0))}"><p class="origin">{b}</p>'
    ]
    if prose and not paired:
        result[0] = result[0].replace(f'<p class="origin">{b}</p>', b)
    if not b:
        result[0] = result[0].replace('<p class="origin"></p>', "")
    if page.get("chapter") and page.get("bookmark") == 1:
        result.append('<p class="eyebrow">' + escape(page["chapter"]) + "</p>")

    # Multiple PDF headings on one page need unique anchors, even when
    # a scanned chapter opener has no matching text. Prefer the actual heading.
    def key(t):
        return re.sub(r"[\W_]+", "", t).casefold()

    last = -1
    followers = {}
    for i, (_, label) in enumerate(page.get("outline", [])):
        anchor = f"nav{n:04}-{i}"
        title = key(label)
        found = next(
            (
                j
                for j, el in enumerate(p)
                if j > last
                and el.tag in {"h1", "h2", "h3", "p"}
                and el.get("id") is None
                and (v := key("".join(el.itertext())))
                and (title == v or len(v) > 3 and title.endswith(v))
            ),
            None,
        )
        if found is None:
            marker = f'<span id="{anchor}"></span>'
            if last < 0:
                result.append(marker)
            else:
                followers.setdefault(last, []).append(marker)
        else:
            p[found].set("id", anchor)
            last = found
    images = 0
    tableid = 0
    skip = None
    # Remove fixed dimensions, repeated page furniture and editor-only markers.
    for j, el in enumerate(p):
        if j == skip:
            continue
        cl = el.get("class", "")
        if cl == "plate":
            if page.get("epub_blank") is True:
                result.append('<p class="mute">原书此页留白。</p>')
                continue
            rotation = page.get("plate_rotation", 0)
            if rotation not in (0, 90, 180, 270):
                raise ValueError("invalid plate rotation")
            src = f"images/src{n:04}.jpg"
            if f"images/src{n:04}.png" in assets:
                src = f"images/src{n:04}.png"
            if rotation:
                src = f"images/rot{n:04}.jpg"
                with pdf.open("jpeg", c.getimg(w, n)) as srcdoc:
                    srcpage = srcdoc[0]
                    z = min(2430 / max(srcpage.rect.width, srcpage.rect.height), 1.46)
                    assets[src] = srcpage.get_pixmap(
                        matrix=pdf.Matrix(z, z).prerotate(rotation)
                    ).tobytes("jpeg", jpg_quality=94)
            if src not in assets:
                assets[src] = resized(c.getimg(w, n), 1450, 86)
            result.append(
                f'<div class="picture"><img class="pic" src="{src}" alt="{escape(name)}"/></div>'
            )
            continue
        if cl == "entry":
            target = int(el.get("data-target"))
            label = el.find("span")
            number = el.find("b")
            if target not in links:
                raise ValueError(f"bad contents entry {target}")
            add_math(label, eqs)
            subtitle = ""
            if prose and j + 1 < len(p) and p[j + 1].get("class") == "tagline":
                tag = copy.deepcopy(p[j + 1])
                tag.tag = "span"
                tag.tail = None
                tag.set("class", "translation")
                add_math(tag, eqs)
                subtitle = raw(tag)
                skip = j + 1
            result.append(
                f'<p class="tocrow"><a href="{links[target]}"><span class="folio">{escape(number.text)}</span>{raw(label)}{subtitle}</a></p>'
            )
            continue
        if el.tag == "div" and el.get("style") and cl == "":
            if prose:
                result.append('<div class="gap" aria-hidden="true"></div>')
            continue
        if cl == "lines":
            result.append(
                f'<div class="answer" title="作答区，印刷版留有 {len(el)} 行"><hr/></div>'
            )
            continue
        for im in el.iter("img"):
            images += 1
            if im.get("class") == "facsimile":
                path = f"images/scanmath{n:04}-{images:03}.png"
                assets[path] = base64.b64decode(
                    im.get("src").split(",")[1], validate=True
                )
                im.set("src", path)
                continue
            is_icon = el.tag != "figure"
            width = float(re.search(r"[\d.]+", im.get("style"))[0])
            path = f"images/ill{n:04}-{images:02}.jpg"
            blob = base64.b64decode(im.get("src").split(",")[1], validate=True)
            assets[path] = resized(blob, 1650 if not is_icon else 260, 92)
            if english:
                label = "Icon" if is_icon else f"{name}, figure {images}"
            else:
                label = "软件图标" if is_icon else name + "，图 " + str(images)
            if not is_icon:
                prior = (
                    [p[j - 1]]
                    if j
                    and (
                        p[j - 1].get("class") == "legend"
                        or p[j - 1].tag in ("h2", "h3")
                    )
                    and re.match(r"^\s*表", "".join(p[j - 1].itertext()))
                    else []
                )
                for near in prior + list(p[j + 1 : j + 4]):
                    if near in prior or near.get("class") == "legend":
                        label = "".join(near.itertext()).strip() or label
                        break
            im.attrib.clear()
            im.set("src", path)
            im.set("alt", label[:160])
            im.set("class", "icon" if is_icon else "pic")
            if not is_icon:
                limit = max(10, min(35, width / 12))
                im.set("style", f"max-width:{limit:.1f}em")
        if el.tag == "figure":
            el.tag = "div"
            el.set("class", "picture")
        if "data-math" in el.attrib:
            result.append(eqs[itemkey(el)])
            continue
        add_math(el, eqs)
        if el.tag == "table":
            tableid += 1
            k = f"{n}.{tableid}"
            plan = opts.get("grids", {}).get(k)
            pieces = mobile_tables(el, plan)
            result.append(f'<div class="tablegroup" id="t{n:04}-{tableid}">')
            for index, piece in enumerate(pieces, 1):
                if len(pieces) > 1:
                    result.append(f'<p class="part">分栏 {index} / {len(pieces)}</p>')
                result.append(raw(piece))
            result.append("</div>")
            continue
        if cl == "q" and el.find("b") is not None:
            lead = el.find("b")
            lead.tail = "\u2005" + (lead.tail or "")
        result.append(raw(el))
        result.extend(followers.get(j, []))
    result.append("</div>")
    return "\n".join(result)


def build(w, path, paired=False, cover_pdf=None, bilevel_pdf=None, provenance=None):
    w = Path(w)
    path = Path(path)
    if path.suffix.lower() != ".epub":
        raise ValueError("output must use .epub")
    meta = s.read(w / "book.json")
    mf = s.read(w / "manifest.json")
    N = mf["count"]
    if s.read(w / "release.json")["source"] != mf["sha256"]:
        raise ValueError("wrong original")
    if N < 1:
        raise ValueError("empty manuscript")
    nums = range(1, N + 1)
    for i in nums:
        c.getimg(w, i)
    lang = meta.get("epub", {}).get(
        "language", "zh-Hant" if mf.get("language") == "zh-Hant" else "zh-Hans"
    )
    if lang not in ("zh-Hans", "zh-Hant", "zh", "zh-CN", "zh-TW", "en"):
        raise ValueError("unsupported language")
    english = lang == "en"
    suffix = " · With originals" if english else " · 原页对照版"
    title = meta["title"] + (suffix if paired else "")
    uid = "urn:uuid:" + str(
        uuid.uuid5(uuid.NAMESPACE_URL, mf["sha256"] + "|" + title + "|" + lang)
    )
    assets = {"reader.css": (HERE / "reader.css").read_bytes()}
    if bilevel_pdf:
        if not paired:
            raise ValueError("bilevel PDF is for the paired edition")
        monochrome(w, mf, bilevel_pdf, assets)
    parts = [content(w, n, meta) for n in nums]
    assets["images/cover.jpg"] = cover(w, meta, parts[0], cover_pdf, N)
    eqs = math_assets(parts, assets, w / "qc/flow")
    groups = chapters(meta, N)
    # Move only verified, paired footnotes past the completed paragraph.
    # Otherwise a page break can insert the entire note mid-sentence.
    if meta.get("epub", {}).get("link_footnotes"):
        notes = [detach_notes(part, n) for n, part in enumerate(parts, 1)]
        stitch(parts, meta, paired, groups)
        for part, attached in zip(parts, notes):
            part.extend(attached)
    else:
        stitch(parts, meta, paired, groups)
    links = {i: f"c{g[0]:04}.xhtml#p{i:04}" for g in groups for i in g}
    targets = {
        i: u.replace("#p", "#h")
        if meta.get("pages", {}).get(str(i), {}).get("at_heading")
        else u
        for i, u in links.items()
    }
    spine = []
    points = []
    for g in groups:
        name = links[g[0]].split("#")[0]
        body = []
        for n in g:
            a = meta.get("pages", {}).get(str(n), {})
            if meta.get("epub", {}).get("outline"):
                for i, (level, label) in enumerate(a.get("outline", [])):
                    points.append((level, label, f"{name}#nav{n:04}-{i}"))
            elif a.get("bookmark") or n == g[0]:
                points.append(
                    (int(a.get("bookmark") or 1), content_title(meta, n), targets[n])
                )
            body.append(
                make_chapter_page(
                    w, meta, n, parts[n - 1], assets, eqs, targets, paired
                )
            )
        assets[name] = document(
            content_title(meta, g[0]),
            "\n".join(body),
            lang,
            "prose" if meta.get("epub", {}).get("prose") else "",
        )
        spine.append(
            (name, not meta.get("pages", {}).get(str(g[0]), {}).get("auxiliary", False))
        )
    if paired:
        for n in nums:
            path_ref = f"ref{n:04}.xhtml"
            image = f"images/src{n:04}.jpg"
            if f"images/src{n:04}.png" in assets:
                image = f"images/src{n:04}.png"
            if image not in assets:
                assets[image] = resized(c.getimg(w, n), 1530, 85)
            back = "Back to text" if english else "返回正文"
            original = f"PDF page {n}" if english else f"原 PDF 第 {n} 页"
            nav = f'<a href="{links[n]}">← {back}</a>　{original}'
            alt = f"Original scan {n}" if english else f"原始扫描页 {n}"
            markup = f'<p class="return">{nav}</p><div class="picture"><img src="{image}" class="pic" alt="{alt}"/></div>'
            assets[path_ref] = document(original, markup, lang, "ref")
            spine.append((path_ref, False))
    toc, ncx = list_tree(points, uid, title)
    pages = "".join(f'<li><a href="{links[n]}">{n}</a></li>' for n in nums)
    contents, numbers = ("Contents", "PDF pages") if english else ("目录", "PDF 页码")
    nav = f'<nav epub:type="toc" id="toc"><h1>{contents}</h1>{toc}</nav><nav epub:type="page-list" id="pages" hidden="hidden"><h2>{numbers}</h2><ol>{pages}</ol></nav>'
    assets["nav.xhtml"] = document(contents, nav, lang, "navigation")
    assets["toc.ncx"] = ncx
    manifest = []
    ids = {}
    types = {
        "xhtml": "application/xhtml+xml",
        "css": "text/css",
        "png": "image/png",
        "jpg": "image/jpeg",
        "ncx": "application/x-dtbncx+xml",
    }
    for j, name in enumerate(assets):
        tag, prop = {
            "images/cover.jpg": ("cover", "cover-image"),
            "nav.xhtml": ("nav", "nav"),
            "toc.ncx": ("ncx", ""),
        }.get(name, (f"r{j}", ""))
        ids[name] = tag
        extra = f' properties="{prop}"' if prop else ""
        manifest.append(
            f'<item id="{tag}" href="{name}" media-type="{types[name.split(".")[-1]]}"{extra}/>'
        )
    refs = "".join(
        f'<itemref idref="{ids[u]}" linear="{"yes" if linear else "no"}"/>'
        for u, linear in spine
    )
    stamp = datetime.datetime.now(datetime.UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    author = meta.get("author", "")
    author_tag = f"<dc:creator>{escape(author)}</dc:creator>" if author else ""
    description = escape(meta.get("edition", ""))
    opf = (
        XML
        + f'''<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid" xml:lang="{lang}">
 <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">{uid}</dc:identifier><dc:title>{escape(title)}</dc:title>
 {author_tag}<dc:language>{lang}</dc:language><dc:description>{description}</dc:description>
 <meta property="dcterms:modified">{stamp}</meta><meta name="cover" content="cover"/></metadata>
 <manifest>{"".join(manifest)}</manifest><spine toc="ncx">{refs}</spine></package>'''
    )
    container = (
        XML
        + """<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"""
    )
    path.parent.mkdir(exist_ok=True, parents=True)
    temp = path.with_suffix(".part.epub")
    with zipfile.ZipFile(temp, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("mimetype", MIME, compress_type=zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml", container)
        if provenance is not None:
            if (
                provenance["source"] != mf["sha256"]
                or provenance["pages"] != N
                or provenance["paired"] != paired
            ):
                raise ValueError("wrong edition source")
            z.writestr(
                "META-INF/yebian.json",
                json.dumps(dict(schema=1, edition=provenance), separators=(",", ":")),
            )
        z.writestr("EPUB/package.opf", opf)
        for name, b in assets.items():
            z.writestr(
                "EPUB/" + name,
                b,
                compress_type=zipfile.ZIP_STORED
                if name.endswith((".jpg", ".png"))
                else zipfile.ZIP_DEFLATED,
            )
    rep = check(temp)
    if rep["pages"] != N or rep["originals"] != (N if paired else 0):
        raise ValueError("missing pages")
    temp.replace(path)
    return rep


def verify_navigation(roots, manifest, flow, nav, refs):
    pages = []
    positions = []
    scans = []
    originals = []
    for ident in flow:
        name = manifest[ident]
        tree = roots["EPUB/" + name]
        if name.startswith("ref"):
            originals.append(name)
            continue
        for el in tree.iter():
            if el.get("{" + PUB + "}type") == "pagebreak":
                n = int(el.get("title"))
                if el.get("id") != f"p{n:04}":
                    raise ValueError("page marker mismatch")
                pages.append(n)
                positions.append(f"{name}#p{n:04}")
            if strip(el.tag) == "a" and el.get("href", "").startswith("ref"):
                if not pages or el.get("href") != f"ref{pages[-1]:04}.xhtml":
                    raise ValueError("wrong scan link")
                scans.append(el.get("href"))
    navroot = roots["EPUB/nav.xhtml"]

    def targets(kind):
        group = navroot.find(".//{*}nav[@id='" + kind + "']")
        if group is None:
            raise ValueError("missing navigation")
        return [el.get("href") for el in group.findall(".//{*}a")]

    if pages != nav or positions != targets("pages"):
        raise ValueError("reading order mismatch")
    toc = targets("toc")
    ncx = [el.get("src") for el in roots["EPUB/toc.ncx"].findall(".//{*}content")]
    if (
        not toc
        or toc != ncx
        or len(set(toc)) != len(toc)
        or not {re.sub(r"#nav(\d+)-\d+$", r"#p\1", u.replace("#h", "#p")) for u in toc}
        <= set(positions)
    ):
        raise ValueError("contents and legacy navigation disagree")
    expected = [f"ref{n:04}.xhtml" for n in pages] if refs else []
    if originals != expected or scans != expected or refs != len(expected):
        raise ValueError("scan order mismatch")
    for i, name in enumerate(expected, 1):
        tree = roots["EPUB/" + name]
        if [a.get("href") for a in tree.findall(".//{*}a")] != [positions[i - 1]] or [
            a.get("src") for a in tree.findall(".//{*}img")
        ] not in ([f"images/src{i:04}.jpg"], [f"images/src{i:04}.png"]):
            raise ValueError("wrong return link or scan image")
    return len(toc)


def readable_size(entries):
    # Match the ranged EPUB reader's limits before an edition is published.
    return (
        len(entries) <= 50000
        and sum(a.file_size for a in entries) <= 2_000_000_000
        and all(
            a.file_size
            <= (
                32_000_000
                if a.filename.lower().endswith(
                    (".xml", ".xhtml", ".html", ".opf", ".ncx", ".css")
                )
                else 65_000_000
            )
            for a in entries
        )
    )


def check(path):
    """Read back every link, manifest item, internal fragment and local image. No extraction."""
    with zipfile.ZipFile(path) as z:
        files = z.namelist()
        names = set(files)
        if (
            not files
            or files[0] != "mimetype"
            or z.getinfo("mimetype").compress_type != 0
            or z.read("mimetype") != MIME.encode()
        ):
            raise ValueError("wrong mimetype")
        if len(files) != len(names) or any(
            name.startswith(("/", "\\")) or "\\" in name or ".." in name.split("/")
            for name in files
        ):
            raise ValueError("unsafe archive")
        if not readable_size(z.infolist()) or Path(path).stat().st_size > 2_000_000_000:
            raise ValueError("excessive archive size")
        if z.testzip():
            raise ValueError("ZIP verification failed")
        if not {"EPUB/package.opf", "META-INF/container.xml"} <= names:
            raise ValueError("missing EPUB files")
        roots = {}
        for f in names:
            if f.endswith((".xml", ".xhtml", ".opf", ".ncx")):
                roots[f] = E.fromstring(z.read(f))
            if f.endswith((".jpg", ".png")):
                data = z.read(f)
                if not (
                    (
                        f.endswith(".jpg")
                        and data.startswith(b"\xff\xd8")
                        and data.endswith(b"\xff\xd9")
                    )
                    or (
                        f.endswith(".png")
                        and data.startswith(b"\x89PNG\r\n\x1a\n")
                        and data.endswith(b"IEND\xaeB\x60\x82")
                    )
                ):
                    raise ValueError("invalid image " + f)
        ids = {}
        manifest = {}
        flow = []
        labels = []
        nums = []
        refs = 0
        blanks = 0
        nav = []
        eqs = 0
        tables = 0
        figs = 0
        for f, root in roots.items():
            ids[f] = set()
            for el in root.iter():
                tag = strip(el.tag)
                if tag in (
                    "script",
                    "object",
                    "iframe",
                    "embed",
                    "form",
                    "input",
                ) or any(a.startswith("on") for a in el.attrib):
                    raise ValueError("active content")
                if "id" in el.attrib:
                    key = el.get("id")
                    if key in ids[f]:
                        raise ValueError(f"duplicate ID {f} {key}")
                    ids[f].add(key)
                if tag == "item":
                    manifest[el.get("id")] = el.get("href")
                if tag == "itemref":
                    flow.append(el.get("idref"))
                if el.get("{" + PUB + "}type") == "page-list":
                    nav = [int(u.text) for u in el.iter() if strip(u.tag) == "a"]
                if el.get("{" + PUB + "}type") == "pagebreak":
                    nums.append(int(el.get("title")))
                if tag == "body" and el.get("class") == "ref":
                    refs += 1
                if tag == "tr" and el.get("class") != "sep":
                    for cell in el:
                        if (
                            strip(cell.tag) == "td"
                            and not "".join(cell.itertext()).strip()
                            and not any(
                                strip(node.tag) == "img" for node in cell.iter()
                            )
                        ):
                            blanks += 1
                if "math" in el.get("class", "").split():
                    eqs += 1
                if el.get("class") == "tablegroup":
                    tables += 1
                if tag == "img":
                    if el.get("alt") is None:
                        raise ValueError("missing image label")
                    if el.get("src", "").startswith("images/ill"):
                        figs += 1
                for a in ("src", "href"):
                    if a in el.attrib:
                        labels.append((f, el.attrib[a]))
        if set("EPUB/" + v for v in manifest.values()) != names - {
            "EPUB/package.opf",
            "META-INF/container.xml",
            "META-INF/yebian.json",
            "mimetype",
        }:
            raise ValueError("incomplete manifest")
        if not flow or not set(flow) <= set(manifest):
            raise ValueError("bad spine")
        for f, ref in labels:
            u = urlsplit(ref)
            if u.scheme or u.netloc or u.query:
                raise ValueError("external reference")
            loc = (
                posixpath.normpath(
                    posixpath.join(posixpath.dirname(f), unquote(u.path))
                )
                if u.path
                else f
            )
            if loc not in names or (u.fragment and u.fragment not in ids[loc]):
                raise ValueError("bad internal link " + ref + " from " + f)
        if not nums or sorted(nums) != nav or nav != list(range(1, len(nums) + 1)):
            raise ValueError("PDF reference list mismatch")
        items = verify_navigation(roots, manifest, flow, nav, refs)
        if any(
            re.search(rb"(?:@import|url\()", z.read(name), re.IGNORECASE)
            for name in names
            if name.endswith(".css")
        ):
            raise ValueError("unexpected CSS resource")
        return {
            "pages": len(nums),
            "originals": refs,
            "images": sum(q.endswith((".jpg", ".png")) for q in files),
            "figures": figs,
            "empty_cells": blanks,
            "tables": tables,
            "math": eqs,
            "links": len(labels),
            "sections": len(flow) - refs,
            "contents": items,
            "scan_fragments": sum(q.startswith("EPUB/images/scanmath") for q in names),
        }


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("action", choices=["make", "check"])
    cli.add_argument("source", type=Path)
    cli.add_argument("--out", type=Path)
    cli.add_argument("--paired", action="store_true")
    cli.add_argument("--cover-pdf", type=Path)
    cli.add_argument(
        "--bilevel-pdf",
        type=Path,
        help="unmasked local source PDF for lossless black-and-white originals",
    )
    a = cli.parse_args()
    if a.action == "check":
        print(check(a.source))
    else:
        name = "Parallel.epub" if a.paired else "Chinese.epub"
        print(
            build(
                a.source,
                a.out or a.source / "output" / name,
                a.paired,
                a.cover_pdf,
                a.bilevel_pdf,
            )
        )


if __name__ == "__main__":
    main()
