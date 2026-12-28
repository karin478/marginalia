"""Prepare editable pages, flag likely losses, verify paired PDF delivery, and package clean inputs."""

import argparse
import itertools
import json
import math
import re
import zipfile
from pathlib import Path

import compose as c
import pymupdf as pdf
import source as s


def layout_hints(path, N):
    """Read boxes only. Never extract files or interpret text from an archive."""
    with zipfile.ZipFile(path) as z:
        info = z.getinfo("structured_content.json")
        if info.file_size > 100_000_000:
            raise ValueError("layout metadata too large")
        pages = json.loads(z.read(info))["pages"]
    if len(pages) != N:
        raise ValueError("layout length mismatch")
    hints = {}
    for n, p in enumerate(pages, 1):
        if p["page_idx"] != n - 1:
            raise ValueError("layout page order mismatch")
        hits = hints[str(n)] = []
        for item in p["blocks"]:
            typ = item["type"]
            if typ not in ("image", "chart", "table", "equation"):
                continue
            a, b, x, y = map(float, item["bbox"])
            if not (0 <= a < x <= 1 and 0 <= b < y <= 1):
                raise ValueError(f"bad layout box p{n}")
            hit = {"type": typ, "box": [a, b, x, y]}
            if typ in ("image", "chart", "table"):
                rect = [max(0, math.floor(v * 1000) - 4) for v in [a, b]] + [
                    min(1000, math.ceil(v * 1000) + 4) for v in [x, y]
                ]
                hit["suggestion"] = (
                    "@figure "
                    + " ".join(str(i) for i in rect)
                    + " "
                    + str(min(310, max(34, round((y - b) * 750))))
                )
            hits.append(hit)
    return hints


def scaffold(
    work, title, plates=(), layout=None, author="", code="", edition="简体中文译本"
):
    w = Path(work)
    N = s.read(w / "manifest.json")["count"]
    if any(type(i) != int or not 1 <= i <= N for i in plates):
        raise ValueError("bad plate list")
    if layout:
        s.save(w / "qc/layout.json", layout_hints(layout, N))
    if not (w / "book.json").exists():
        headers = {
            str(n): {
                "kind": "plate" if n in plates else "reading",
                "title": f"第 {n} 页",
                "chapter": "",
                "accent": 0,
            }
            for n in range(1, N + 1)
        }
        s.save(
            w / "book.json",
            {
                "title": title,
                "author": author,
                "code": code,
                "edition": edition,
                "pages": headers,
            },
        )
    meta = s.read(w / "book.json")
    if any(meta["pages"][str(n)].get("kind") != "plate" for n in plates):
        raise ValueError("existing book.json conflicts with plates")
    missing = []
    for n in range(1, N + 1):
        dst = w / f"edit/{n}.md"
        if dst.exists():
            continue
        draft = w / f"draft/{n}.md"
        if meta["pages"][str(n)].get("kind") == "plate":
            if draft.exists():
                raise ValueError(f"plate {n} has draft, review before using it")
            s.save(dst, "@original\n")
        elif draft.exists():
            text = draft.read_text(encoding="utf8")
            s.save(dst, re.sub(r"(?m)^([^\S\n]*)@", r"\1＠", text))
        else:
            missing.append(n)
    return missing


def coverage(rect, crops):
    """Area of the intersection with the union of all crops, including split images."""
    a, b, x, y = rect
    inside = [
        (max(a, u), max(b, v), min(x, w), min(y, h))
        for u, v, w, h in crops
        if u < x and v < y and w > a and h > b
    ]
    cuts = sorted({i for l, t, r, d in inside for i in (l, r)})
    total = 0.0
    for start, end in itertools.pairwise(cuts):
        low = b
        for top, bot in sorted(
            (t, d) for l, t, r, d in inside if l < end and r > start
        ):
            total += (end - start) * max(0, bot - max(low, top))
            low = max(bot, low)
    return total / ((x - a) * (y - b))


def decimals(text):
    return set(re.findall(r"(?<![\d.])\d{1,7}\.\d{1,9}(?!\d)", text))


def triage(work):
    w = Path(work)
    mf = s.read(w / "manifest.json")
    meta = s.read(w / "book.json")
    lay = s.read(w / "qc/layout.json") if (w / "qc/layout.json").exists() else {}
    release = s.read(w / "release.json")
    gaps = s.read(w / "qc/ocr-gaps.json") if (w / "qc/ocr-gaps.json").is_file() else {}
    report = {"pages": {}, "errors": [], "flagged": []}
    for n in range(1, mf["count"] + 1):
        k = str(n)
        edit = w / f"edit/{n}.md"
        draft = w / f"draft/{n}.md"
        t = edit.read_text(encoding="utf8").strip() if edit.exists() else ""
        base = draft.read_text(encoding="utf8") if draft.exists() else ""
        plate = meta.get("pages", {}).get(k, {}).get("kind") == "plate"
        errors = []
        flags = []
        missing = []
        ocr_diff = []
        if not t:
            errors.append("missing")
        if (t == "@original") != plate:
            errors.append("plate-conflict")
        if re.search(
            r"〔不清〕|【不清】|\[UNK\]|待补译|待翻译|<think>|[\ufffd]|\x60{3}|(?im:^＠(?:figure|original|lines|icon|table)\b)|\bTODO\b|sk-[a-zA-Z0-9_-]{22,}",
            t,
        ):
            errors.append("unresolved")
        if not plate:
            if k in gaps:
                flags.append("ocr-gaps")
            if not re.search(r"[\u3400-\u9fff]", t):
                flags.append("no-Chinese")
            if re.search(r"[\u3041-\u309f\u30a0-\u30ff]{5,}", t):
                flags.append("Japanese")
            if re.search(r"(?:[a-zA-Z]{2,}[ \t]+){8}", t):
                flags.append("English")
            crops = []
            body = []
            for line in t.splitlines():
                if line.strip().startswith(("@figure ", "@icon ")):
                    try:
                        a, b, x, y = map(float, line.split()[1:5])
                        crops.append([v / 1000 for v in [a, b, x, y]])
                    except ValueError:
                        errors.append("bad-figure")
                elif not re.match(r"^\s*@(table|space|lines)\b", line):
                    body.append(line)
            body = (
                meta.get("pages", {}).get(k, {}).get("chapter", "")
                + "\n"
                + "\n".join(body)
            )
            ocr = w / f"ocr/{n}.json"
            if ocr.is_file():
                seen = set()
                hidden = release["pages"][k].get("redactions", [])
                for ob in s.read(ocr):
                    a, b, x, y = ob["box"]
                    if x <= a or y <= b or s.risk(ob["text"]):
                        continue
                    if (
                        coverage(ob["box"], hidden) > 0
                        or coverage(ob["box"], crops) > 0.45
                    ):
                        continue
                    seen |= decimals(ob["text"])
                ocr_diff = sorted(seen - decimals(body))
                if ocr_diff:
                    flags.append("ocr-decimals")
            tables = len(re.findall(r"(?m)^\s*\|[^\n]*\|\s*$", t))
            if not crops and re.search(r"(?m)^(?:图中[:：]|@(?:legend|caption) )", t):
                flags.append("caption-only")
            need_tables = 0
            displays = 0
            for block in lay.get(k, []):
                typ = block["type"]
                cov = coverage(block["box"], crops)
                if typ in ("image", "chart") and cov < 0.90:
                    flags.append(typ)
                elif typ == "table" and cov < 0.90:
                    need_tables += 1
                elif typ == "equation" and cov < 0.8:
                    displays += 1
            if need_tables and not tables:
                flags.append("table")
            if displays and "$" not in t:
                flags.append("equation")
            if base:
                missing = sorted(decimals(base) - decimals(body))
                if missing:
                    flags.append("decimals")
                if len(base) > 280 and len(body) < 0.35 * len(base) and not crops:
                    flags.append("short")
            if re.search(r"(?m)^\s*\|[^|\n]+\|", base) and not tables and not crops:
                flags.append("lost-grid")
            if re.search(r"(?m)^[ \t]*[-+]?[ \t]*\|.+[^|\s]\s*$", t):
                flags.append("incomplete-row")
            if "〔已隐去〕" in t or "已隐去" in t:
                flags.append("masked")
        report["pages"][k] = {
            "flags": sorted(set(flags)),
            "errors": errors,
            "decimals_missing": missing,
            "ocr_check": ocr_diff,
        }
        if errors:
            report["errors"].append(n)
        if flags:
            report["flagged"].append(n)
    s.save(w / "qc/triage.json", report)
    return report


def export(work, path):
    """Allow-list an editable reprint package. Do not include OCR, prompts, receipts or original layers."""
    w = Path(work)
    p = Path(path)
    N = s.read(w / "manifest.json")["count"]
    names = ["book.json", "manifest.json", "release.json"]
    for i in range(1, N + 1):
        c.getimg(w, i)
        c.source_text(w, i, True)
        names.extend([f"edit/{i}.md", f"clean/{i}.jpg"])
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".part.zip")
    with zipfile.ZipFile(tmp, "w") as z:
        for name in names:
            z.write(
                w / name,
                name,
                compress_type=zipfile.ZIP_STORED
                if name.endswith(".jpg")
                else zipfile.ZIP_DEFLATED,
            )
    with zipfile.ZipFile(tmp) as z:
        if z.testzip() or set(z.namelist()) != set(names):
            raise ValueError("archive verification failed")
    tmp.replace(p)


def blank_rows(text):
    """Count empty input rows independently from the Markdown table renderer."""
    return sum(
        bool(re.fullmatch(r"\|[ \t|]*\|", line.strip())) for line in text.splitlines()
    )


def audit(work, out):
    """Verify source identity, navigation, page order, text, and Chinese-view raster equivalence."""
    w = Path(work)
    out = Path(out)
    N = s.read(w / "manifest.json")["count"]
    meta = s.read(w / "book.json")
    release = s.read(w / "release.json")
    nums = list(range(1, N + 1))
    geom = s.read(w / "geometry.json")
    if [g["n"] for g in geom] != nums:
        raise ValueError("incomplete geometry")
    c.verify_render(w, c.make(w, nums))
    tri = triage(w)
    names = ["Chinese.pdf", "Parallel.pdf"]
    summary = dict(
        count=N,
        errors=[],
        plates=[],
        pages={},
        pairs_verified=0,
        links=0,
        bookmarks=0,
        hashes={name: s.filehash(out / name) for name in names},
        **{
            key: sum(g[key] for g in geom)
            for key in ("grids", "math", "blanks", "lines", "figures", "rows")
        },
        smallest_body_pt=min(g["fs"] for g in geom),
        empty_rows=sum(g.get("emptyrows", 0) for g in geom),
    )
    outline = c.outline(meta, nums)
    with (
        pdf.open(out / names[0]) as zh,
        pdf.open(out / names[1]) as both,
        pdf.open(w / "render.pdf") as src,
    ):
        if len(zh) != N or len(both) != N or len(src) != N:
            raise ValueError("wrong page count")
        for doc in [zh, both]:
            if doc.get_toc() != outline:
                raise ValueError("bookmarks mismatch")
            if doc.embfile_count() != 0:
                raise ValueError("unexpected attachments")
        summary["bookmarks"] = len(outline)
        for n, g in zip(nums, geom):
            k = str(n)
            x = zh[n - 1]
            y = both[n - 1]
            entry = meta.get("pages", {}).get(k, {})
            errors = list(tri["pages"][k]["errors"])
            plate = entry.get("kind") == "plate"
            if g["errors"]:
                errors.append("layout")
            if blank_rows((w / f"edit/{n}.md").read_text(encoding="utf8")) > g.get(
                "emptyrows", 0
            ):
                errors.append("missing-worksheet-row")
            if plate:
                summary["plates"].append(n)
            if x.rect != pdf.Rect(0, 0, 595, 842) or y.rect != pdf.Rect(
                0, 0, 1200, 842
            ):
                errors.append("wrong-size")
            targets = [int(i["target"]) for i in g["links"]]
            summary["links"] += len(targets)
            for page, off in [(x, 0), (y, 605)]:
                links = page.get_links()
                if any(not font[2] for font in page.get_fonts()):
                    errors.append("invalid-font")
                if [i.get("page", -1) + 1 for i in links] != targets or any(
                    i["kind"] != pdf.LINK_GOTO
                    or i["from"].x0 < off
                    or i["from"].x1 > off + 595
                    for i in links
                ):
                    errors.append("link")
            raw = release["pages"][k]["sha256"]
            c.getimg(w, n)
            for page in [x, y] if plate else [y]:
                if not any(
                    s.sha(page.parent.xref_stream_raw(i[0])) == raw
                    for i in page.get_images()
                ):
                    errors.append("source-bytes")
            expected = g["figures"] + int(plate)
            left = y.get_image_info()
            if len(x.get_image_info()) != expected or len(left) != expected + 1:
                errors.append("image-count")
            if not left or left[0]["bbox"][2] > 595.1:
                errors.append("left-scan")
            txt = x.get_text()
            if txt != y.get_text():
                errors.append("text-pair")
            if not plate:
                if not txt.strip():
                    errors.append("empty-page")
                if re.sub(r"\s", "", txt) != re.sub(r"\s", "", src[n - 1].get_text()):
                    errors.append("render-text")
                if re.search(
                    r"\*\*|\\(?:frac|begin|tag|lvert)\b|\$\$|�|〔不清〕|@(?:table|figure|lines|icon)\b",
                    txt,
                ):
                    errors.append("unrendered")
            a = x.get_pixmap(colorspace=pdf.csGRAY, alpha=False)
            # Reset the origin for identical subpixel rounding in both renders.
            b = y.get_pixmap(
                colorspace=pdf.csGRAY,
                alpha=False,
                matrix=pdf.Matrix(1, 0, 0, 1, -605, 0),
                clip=pdf.Rect(605, 0, 1200, 842),
            )
            if a.samples != b.samples:
                errors.append("paired-pixels")
            if errors:
                summary["errors"].append(n)
            else:
                summary["pairs_verified"] += 1
            summary["pages"][k] = {
                "errors": sorted(set(errors)),
                "flags": tri["pages"][k]["flags"],
                "characters": len(txt),
                "fs": g["fs"],
                "figures": g["figures"],
                "grids": g["grids"],
                "math": g["math"],
                "lines": g["lines"],
                "blanks": g["blanks"],
            }
    s.save(w / "qc/audit.json", summary)
    return summary


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["scaffold", "triage", "audit", "export"])
    ap.add_argument("work", type=Path)
    ap.add_argument("--title")
    ap.add_argument("--author", default="")
    ap.add_argument("--code", default="")
    ap.add_argument("--edition", default="简体中文译本")
    ap.add_argument("--plates", default="")
    ap.add_argument("--layout", type=Path)
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()
    w = a.work
    if a.mode == "scaffold":
        if not a.title and not (w / "book.json").exists():
            ap.error("supply --title")
        print(
            "Awaiting local edits",
            scaffold(
                w,
                a.title,
                [int(q) for q in a.plates.split(",") if q],
                a.layout,
                a.author,
                a.code,
                a.edition,
            ),
        )
    elif a.mode == "export":
        export(w, a.out or w / "output/Editable.zip")
    else:
        rep = triage(w) if a.mode == "triage" else audit(w, a.out or w / "output")
        print({k: v for k, v in rep.items() if k != "pages"})
        if rep["errors"]:
            raise SystemExit(2)


if __name__ == "__main__":
    main()
