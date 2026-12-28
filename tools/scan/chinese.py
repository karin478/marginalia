"""Reconstruct a scan with local layout recognition and independent OCR checks."""

import argparse
import json
import math
import os
import re
import subprocess
import tempfile
import zipfile
from difflib import SequenceMatcher
from pathlib import Path

import pymupdf as pdf
import review
import source as s

HERE = Path(__file__).resolve().parent
BASE = (
    Path(os.getenv("SCAN_BOOK_HOME", Path.home() / ".local/share/scan-book-zh"))
    / "mineru"
)
MARGINS = {"header", "footer", "page_number", "page_footnote_marker"}
OBJECTS = {"image", "equation", "table", "chart", "code", "algorithm", "seal"}
HAN = r"\u3400-\u4dbf\u4e00-\u9fff\U00020000-\U0002ffff"
FULL = [0.0, 0.0, 1.0, 1.0]


def ready():
    return (BASE / ".venv/bin/mineru-kit").is_file() and (
        BASE / "home/models/MinerU-4_models_onnx"
    ).is_dir()


def mineru_env(base):
    env = {
        k: v
        for k, v in os.environ.items()
        if k in ("PATH", "TMPDIR", "LANG", "LC_ALL", "USER", "LOGNAME", "SYSTEMROOT")
    }
    env.update(
        HOME=str(base / "home"),
        MINERU_HOME=str(base / "home"),
        HF_HOME=str(base / "hf"),
        MODELSCOPE_CACHE=str(base / "ms"),
        MINERU_MODEL_BASE_DIR=str(base / "home/models"),
        MINERU_TELEMETRY_DISABLED="1",
        HF_HUB_DISABLE_TELEMETRY="1",
        HF_HUB_DISABLE_IMPLICIT_TOKEN="1",
        HF_HUB_DISABLE_XET="1",
        DO_NOT_TRACK="1",
        OMP_NUM_THREADS="3",
        OPENBLAS_NUM_THREADS="2",
        MINERU_MODEL_SOURCE="local",
        MINERU_MODEL_SMALL_BACKEND="onnx",
        MINERU_DEVICE_MODE="cpu",
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
        PYTHONDONTWRITEBYTECODE="1",
    )
    return env


def run_mineru(src, out):
    if not ready():
        raise RuntimeError(
            "Missing local MinerU and ONNX weights. See references/setup.md. Use --vision for a text draft."
        )
    cmd = [
        str(BASE / ".venv/bin/mineru-kit"),
        "parse",
        str(src.resolve()),
        "-o",
        str(out.resolve()),
        "--tier",
        "basic",
        "--ocr-mode",
        "ocr",
        "--format",
        "zip",
        "--disable-image-analysis",
    ]
    with (out.parent / "mineru.log").open("ab") as log:
        subprocess.run(
            cmd,
            cwd=BASE,
            env=mineru_env(BASE),
            check=True,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=log,
        )


def sealed(w):
    mf = s.read(w / "manifest.json")
    rel = s.read(w / "release.json")
    if (
        mf["language"] not in ("zh", "zh-Hant", "en")
        or rel["language"] != mf["language"]
        or rel["send"] != []
        or rel["source"] != mf["sha256"]
    ):
        raise ValueError("expected a sealed local workspace")
    for n in range(1, mf["count"] + 1):
        s.preview_image(w, n, rel)
    return mf, rel


def norm(box):
    l, t, r, b = map(float, box)
    if not (0 <= l < r <= 1 and 0 <= t < b <= 1):
        raise ValueError("invalid region")
    return [l, t, r, b]


def read_layout(path, count):
    with zipfile.ZipFile(path) as z:
        target = "structured_content.json"
        if z.namelist().count(target) != 1 or z.getinfo(target).file_size > 100_000_000:
            raise ValueError("missing, duplicate or oversized layout")
        pages = json.loads(z.read(target))["pages"]
    if len(pages) != count:
        raise ValueError("wrong number of pages")
    for j, page in enumerate(pages):
        if page["page_idx"] != j:
            raise ValueError("unexpected layout order")
        for b in page["blocks"]:
            for item in [b, *(b.get("captions") or []), *(b.get("footnotes") or [])]:
                norm(item["bbox"])
                if not isinstance(item.get("content", ""), str):
                    raise ValueError("unsupported layout text")
    return pages


def batches(w, path, archive, total, batch_size, key, progress=None):
    if total <= batch_size:
        run_mineru(path, archive)
        if progress:
            progress(total)
        return
    cache = w / "qc" / "zh-parts" / key
    cache.mkdir(parents=True, exist_ok=True)
    pages = []
    with pdf.open(path) as d:
        if len(d) != total:
            raise ValueError("wrong proof length")
        for begin in range(0, total, batch_size):
            end = min(begin + batch_size, total)
            dest = cache / f"{begin + 1:05}-{end:05}.zip"
            stamp = dest.with_suffix(".json")

            def receipt():
                return dict(
                    release=key, first=begin + 1, last=end, archive=s.filehash(dest)
                )

            if not (stamp.is_file() and dest.is_file() and s.read(stamp) == receipt()):
                part = archive.with_name("pages.pdf")
                with pdf.open() as piece:
                    piece.insert_pdf(
                        d, from_page=begin, to_page=end - 1, links=False, annots=False
                    )
                    piece.save(part)
                tmp = archive.with_name("part.zip")
                run_mineru(part, tmp)
                read_layout(tmp, end - begin)
                if s.filehash(w / "release.json") != key:
                    raise ValueError("release changed during recognition")
                tmp.replace(dest)
                s.save(stamp, receipt())
            for i, page in enumerate(read_layout(dest, end - begin), begin):
                pages.append(dict(page, page_idx=i))
            if progress:
                progress(end)
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr(
            "structured_content.json", json.dumps(dict(pages=pages), ensure_ascii=False)
        )


def layout(w, batch_size=26, progress=None):
    if type(batch_size) != int or not 1 <= batch_size <= 10000:
        raise ValueError("invalid batch size")
    mf, _ = sealed(w)
    qc = w / "qc"
    target = qc / "zh-layout.zip"
    fingerprint = qc / "zh-layout.json"
    key = s.filehash(w / "release.json")
    if (
        fingerprint.exists()
        and target.exists()
        and s.read(fingerprint) == dict(release=key, archive=s.filehash(target))
    ):
        read_layout(target, mf["count"])
        return dict(pages=mf["count"], cached=True)
    path = qc / "clean.pdf"
    s.proof(w, path)
    with tempfile.TemporaryDirectory(dir=qc) as td:
        archive = Path(td) / "structure.zip"
        try:
            batches(w, path, archive, mf["count"], batch_size, key, progress)
        finally:
            log = Path(td) / "mineru.log"
            if log.exists():
                log.replace(qc / "mineru.log")
        read_layout(archive, mf["count"])
        if s.filehash(w / "release.json") != key:
            raise ValueError("release changed while recognizing")
        archive.replace(target)
    s.save(fingerprint, dict(release=key, archive=s.filehash(target)))
    return dict(pages=mf["count"], cached=False)


def clean_line(t):
    # Rejoin Chinese soft line breaks, retaining English word separators and punctuation.
    t = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", t)
    t = re.sub(
        r"(?<=["
        + HAN
        + r"，。！？；：、」』])\s*\n\s*(?=["
        + HAN
        + r"，。！？；：、「『])",
        "",
        t,
    )
    return re.sub(r"\s+", " ", t).strip()


def literal(t):
    t = clean_line(t)
    if not re.search(r"(^[@#|]|</?think>|\x60|\*\*|\$|\\[()\[\]]|^---$|^图中[:：])", t):
        return t
    val = (
        json.dumps(t, ensure_ascii=False)
        .replace("\\\\", r"\u005c")
        .replace("<", r"\u003c")
        .replace("$", r"\u0024")
        .replace("`", r"\u0060")
    )
    return "@literal " + val


def expand(box, pad):
    return [
        max(0, box[0] - pad),
        max(0, box[1] - pad),
        min(1, box[2] + pad),
        min(1, box[3] + pad),
    ]


def figure(box):
    x, y, r, b = expand(box, 0.004)
    return "@figure %d %d %d %d %d %d" % (
        math.floor(1000 * x),
        math.floor(1000 * y),
        math.ceil(1000 * r),
        math.ceil(1000 * b),
        max(24, round(725 * (b - y))),
        min(515, max(108, round(595 * (r - x)))),
    )


def inside(point_box, region):
    x, y, r, b = point_box
    l, t, a, d = region
    return l <= (x + r) / 2 <= a and t <= (y + b) / 2 <= d


def han(t):
    return "".join(re.findall("[" + HAN + "]", t))


def math_text(t):
    if not t or not re.fullmatch(r"(?:[^$]|\$[^$\n]{1,650}\$)+", t):
        return False
    if re.search(
        r"^(?:[@#|]|图中[:：])|\*\*|\x60|\\(?:\[|\]|html|url|href|includegraphics|newcommand|def|gdef|flat\b|sharp\b|natural\b)",
        t,
        re.IGNORECASE,
    ):
        return False
    return "$" in t


def bad_formulas(pages):
    terms = sorted(
        {
            part
            for p in pages
            for b in p["blocks"]
            if b["type"] in ("text", "list_item")
            for part in re.findall(r"\$([^$]+)\$", clean_line(b.get("content", "")))
        }
    )
    if not terms:
        return set()
    js = "const k=require('katex'),read=require('node:fs').readFileSync;const bad=JSON.parse(read(0,'utf8')).map(t=>{try{if(t.length>650)return true;const h=k.renderToString(t,{throwOnError:true,trust:false,strict:'ignore',maxExpand:350,maxSize:8});return /#cc0000|katex-error/i.test(h)}catch{return true}});console.log(JSON.stringify(bad))"
    status = subprocess.run(
        ["node", "-e", js],
        input=json.dumps(terms),
        text=True,
        capture_output=True,
        check=True,
    )
    return {a for a, b in zip(terms, json.loads(status.stdout), strict=True) if b}


def scan_math(w, pages):
    wanted = {
        str(n): str((w / f"clean/{n}.jpg").resolve())
        for n, p in enumerate(pages, 1)
        if any(b["type"] == "text" and "$" in b.get("content", "") for b in p["blocks"])
    }
    if not wanted:
        return {}
    qc = w / "qc"
    fp = qc / "math-boxes.json"
    signature = s.sha(
        (
            s.filehash(w / "release.json")
            + s.filehash(HERE / "scanmath.py")
            + s.filehash(qc / "zh-layout.zip")
        ).encode()
    )
    if fp.is_file() and s.read(fp).get("signature") == signature:
        detected = s.read(fp)["detected"]
    else:
        if not ready():
            raise RuntimeError(
                "For scanned inline equations use the local ONNX runtime or choose a different math mode"
            )
        with (
            tempfile.TemporaryDirectory(dir=qc) as td,
            (qc / "scanmath.log").open("wb") as log,
        ):
            out = Path(td).resolve() / "inline.json"
            subprocess.run(
                [
                    str(BASE / ".venv/bin/python"),
                    "-B",
                    str(HERE / "scanmath.py"),
                    str(out),
                ],
                input=json.dumps(wanted).encode(),
                cwd=BASE,
                env=mineru_env(BASE),
                stdout=log,
                stderr=log,
                check=True,
            )
            detected = s.read(out)
        s.save(fp, dict(signature=signature, detected=detected))
    if set(detected) != set(wanted):
        raise ValueError("wrong inline layout")
    return {int(k): [norm(b) for b in v] for k, v in detected.items()}


def line_order(boxes):
    lines = []
    for box in sorted(boxes, key=lambda b: (b[1] + b[3]) / 2):
        l, t, r, b = box
        if not lines or min(b, lines[-1][0][3]) - max(t, lines[-1][0][1]) < 0.4 * min(
            b - t, lines[-1][0][3] - lines[-1][0][1]
        ):
            lines.append([])
        lines[-1].append(box)
    return [b for line in lines for b in sorted(line, key=lambda a: a[0])]


def suspect(text):
    # Prefer the whole source region to an ambiguous OCR token or punctuation in a formula.
    return bool(
        re.search(
            r"\$\s*[oOCc]\s*$|_\s*\{\s*\\circ\s*\}|\$\s*\d\s*\$|\\(?:flat|sharp|natural)\b|\x60|\$\s+\$|\\ldots\s*\$\s*\.|\\begin\{array\}",
            text,
        )
    )


def unescape_markdown(t):
    return "".join(
        q if j % 2 else re.sub(r"\\([#_\-~<>*])", r"\1", q)
        for j, q in enumerate(re.split(r"(\$[^$]+\$)", t))
    )


def grayscale(w, n, rel):
    p = pdf.Pixmap(s.preview_image(w, n, rel))
    if p.n != 1:
        p = pdf.Pixmap(pdf.csGRAY, p)
    return p.width, p.height, p.samples


def whitespace(box, gray):
    w, h, pix = gray
    left, top, right, bottom = [round(v * u) for v, u in zip(norm(box), [w, h, w, h])]
    if right - left < 4 or bottom - top < 4:
        return None
    search = max(4, min(14, round((bottom - top) * 0.23)))
    tol = max(1, min(3, round((bottom - top) * 0.04)))

    def outside(q, d, blank):
        for delta in [*range(search + 1), *range(-1, -tol - 1, -1)]:
            pos = q + delta * d
            if blank(pos) and blank(pos + d):
                return pos
        return None

    def col(x):
        return (
            0 <= x < w and min(pix[top * w + x : bottom * w + x : w], default=0) > 182
        )

    l = outside(left, -1, col)
    r = outside(right, 1, col)
    if l is None or r is None or l >= r:
        return None

    def row(y):
        return 0 <= y < h and min(pix[y * w + l : y * w + r + 1], default=0) > 182

    t = outside(top, -1, row)
    b = outside(bottom, 1, row)
    if t is None or b is None or t >= b or all(row(y) for y in range(t, b + 1)):
        return None
    return [l / w, t / h, (r + 1) / w, (b + 1) / h]


def row_crops(box, gray, protected):
    """Keep an ambiguous formula in context. Only break at whitespace, outside formula boxes."""
    if not gray:
        return None
    w, h, pix = gray
    a, t, r, b = [round(v * size) for v, size in zip(expand(box, 0.0019), (w, h, w, h))]
    ink = bytes(int(i < 168) for i in range(256))
    runs = []
    for y in range(t, b):
        if not pix[y * w + a : y * w + r].translate(ink).count(1):
            continue
        if not runs or y - runs[-1][1] > max(2, h // 460):
            runs.append([y, y])
        else:
            runs[-1][1] = y
    if not runs or any(
        bot - top + 1 > h * 0.029 or bot - top + 1 < h * 0.005 for top, bot in runs
    ):
        return None
    chunks = [""]
    for top, bot in runs:
        y0 = max(t, top - 2)
        y1 = min(b, bot + 3)
        cols = [
            x
            for x in range(a, r)
            if min(pix[top * w + x : (bot + 1) * w + x : w]) < 168
        ]
        if not cols:
            return None
        intervals = [
            (l * w - 2, rgt * w + 2)
            for l, upper, rgt, lower in protected
            if upper * h < y1 and lower * h > y0
        ]
        gaps = []
        for prev, nxt in zip(cols, cols[1:]):
            middle = (prev + nxt) // 2
            if nxt - prev < 3 or any(l <= middle <= right for l, right in intervals):
                continue
            gaps.append((middle, nxt - prev))
        start = max(a, cols[0] - 2)
        right = min(r, cols[-1] + 3)
        while start < right:
            stop = right
            if right - start > w * 0.304:
                best = [
                    (pos, width)
                    for pos, width in gaps
                    if start + 0.108 * w <= pos <= start + 0.354 * w
                    and right - pos > 0.042 * w
                ]
                if best:
                    stop = min(
                        best,
                        key=lambda q: (
                            abs(q[0] - start - 0.255 * w) - min(q[1], 10) * 0.95
                        ),
                    )[0]
                elif right - start > w * 0.392:
                    return None
            coords = [
                round(v * 1000 / size, 3)
                for v, size in zip((start, y0, stop, y1), (w, h, w, h))
            ]
            chunks.extend(
                [coords + [round(min(2.3, max(0.82, 68 * (y1 - y0) / h)), 3)], ""]
            )
            start = stop
    if len(chunks) <= 3:
        return None
    return "@fragments " + json.dumps(chunks, separators=(",", ":"))


def fragments(text, box, scans):
    if not math_text(text) or suspect(text):
        return None
    chunks = re.split(r"\$[^$\n]+\$", text)
    coords = line_order([p for p in scans[0] if inside(p, box)])
    if len(coords) != len(chunks) - 1 or not coords:
        return None
    parts = [chunks[0]]
    for source, tail in zip(coords, chunks[1:], strict=True):
        clean = whitespace(source, scans[1])
        if not clean:
            return None
        a, t, x, b = clean
        if x - a > 0.35 or b - t > 0.055:
            return None
        height = max(0.95, min(2.3, (b - t) * 67))
        parts.extend([[*(round(v * 1000, 3) for v in clean), round(height, 3)], tail])
    return "@fragments " + json.dumps(
        parts, ensure_ascii=False, separators=(",", ":")
    ).replace("\\\\", r"\u005c").replace("$", r"\u0024")


def restore_years(text, vision_text):
    """Only restore dropped circles; the second reading must supply every digit."""
    if "年" not in text or not re.search("[〇○]", vision_text):
        return text
    independent = re.sub(r"\s+", "", vision_text).replace("○", "〇")
    digits = "一二三四五六七八九"

    def fix(m):
        left = re.sub(r"\s+", "", text[: m.start()])[-8:]
        right = re.sub(r"\s+", "", text[m.end() :])[:8]
        if len(han(left + right)) < 6:
            return m.group()
        # Only the zeroes can differ. Both neighbouring strings must match.
        pattern = re.escape(left) + "([一二][" + digits + "〇]{3})" + re.escape(right)
        years = re.findall(pattern, independent)
        if len(years) == 1 and years[0].replace("〇", "") == m.group():
            return years[0]
        return m.group()

    # A range can put 年 only after the second endpoint. Require that
    # endpoint in full so that counts and spans of pages stay untouched.
    end = "(?=年|[至到—～][一二][" + digits + "〇○]{3}年)"
    return re.sub(
        "(?<![" + digits + "〇○])[一二][" + digits + "]{1,2}" + end, fix, text
    )


def english_line(text, other):
    """Join a line break. Drop a real hyphen only when the second OCR reads one word."""

    def join(m):
        word = m[1] + m[2]
        if re.search(r"\b" + re.escape(word) + r"\b", other):
            return word
        return m[1] + "-" + m[2]

    return clean_line(
        re.sub(r"([A-Za-z]{2,})-[ \t]*\r?\n[ \t]*([a-z]{2,})", join, text)
    )


def one_page(n, blocks, rows, hidden, invalid, vision, scans=None, english=False):
    marks = []
    lines = []
    assets = []
    head = ""
    level = 0
    covered = []
    active = []

    def flag(box, reason):
        record = dict(page=n, box=box, reason=reason)
        if record not in marks:
            marks.append(record)

    def crop(box, kind):
        if (
            scans is not None
            and kind in ("math-passage", "caption")
            and not review.coverage(box, hidden)
        ):
            visual = row_crops(box, scans[1], scans[0])
            if visual:
                lines.append(visual)
                assets.append(dict(type=kind, box=box, wrapped=True))
                return
        lines.append(figure(box))
        assets.append(dict(type=kind, box=box))

    def add_note(box, a, style):
        covered.append(expand(box, 0.003))
        if not a or review.coverage(box, hidden) > 0 or "$" in a:
            crop(box, "caption")
            flag(box, "caption-review")
        else:
            lines.append(style + a if literal(a) == a else literal(a))
            if s.risk(a):
                flag(box, "privacy-review")
            other = "".join(
                row["text"] for row in active if inside(row["box"], expand(box, 0.003))
            )
            if not vision and han(a) != han(other):
                flag(box, "different-text")
            if not vision and review.decimals(a) != review.decimals(other):
                flag(box, "different-decimal")

    for row in rows:
        box = norm(row["box"])
        if review.coverage(box, hidden) > 0:
            continue
        active.append(row)
    if vision:
        blocks = [dict(type="text", content=b["text"], bbox=b["box"]) for b in active]
        flag(FULL, "vision-only")
    for b in blocks:
        box = norm(b["bbox"])
        typ = b["type"]
        t = clean_line(b.get("content", ""))
        if not vision:
            t = unescape_markdown(t)
        covered.append(expand(box, 0.003))
        if typ in MARGINS and (box[3] < 0.13 or box[1] > 0.87):
            continue
        if typ in MARGINS:
            flag(box, "interior-margin")
        notes = []
        for field, style in [("captions", "@legend "), ("footnotes", "@detail ")]:
            for note in b.get(field) or []:
                notes.append(
                    (norm(note["bbox"]), clean_line(note.get("content", "")), style)
                )
        notes.sort(key=lambda rec: rec[0][1])
        for note in notes:
            if note[0][1] < box[1]:
                add_note(*note)
        if review.coverage(box, hidden) > 0:
            flag(box, "redaction")
            crop(box, "masked")
        elif typ in OBJECTS:
            crop(box, typ)
        elif not t or typ not in (
            "text",
            "list_item",
            "paragraph_title",
            "title",
            "doc_title",
            "footnote",
            "page_footnote",
            *MARGINS,
        ):
            flag(box, "unrecognized-block")
            crop(box, "unrecognized")
        else:
            nearby = [row for row in active if inside(row["box"], expand(box, 0.003))]
            other = "".join(row["text"] for row in nearby)
            if typ == "text" and not vision and "$" not in t:
                if english:
                    t = english_line(
                        unescape_markdown(b["content"]),
                        " ".join(row["text"] for row in nearby),
                    )
                else:
                    t = restore_years(t, other)
            if not vision and han(t) != han(other) and (han(t) or han(other)):
                flag(box, "different-text")
            if not vision and review.decimals(t) != review.decimals(other):
                flag(box, "different-decimal")
            if (vision or not han(t) or re.search(r"\d", t)) and any(
                float(row.get("confidence", 1)) < 0.4 for row in nearby
            ):
                flag(box, "weak-ocr")
            if "�" in t or "□" in t:
                flag(box, "replacement-character")
            if s.risk(t):
                flag(box, "privacy-review")
            if (
                "$" in t
                and not vision
                and "$"
                in re.sub(r"\$\s*\d+(?:[,.]\d+)*(?=\s|美元|元|[,.;:!?)］。]|$)", "", t)
            ):
                terms = re.findall(r"\$([^$]+)\$", t)
                if scans is not None and (frag := fragments(t, box, scans)):
                    lines.append(frag)
                    flag(box, "inline-scan")
                elif (
                    scans is None
                    and math_text(t)
                    and not invalid.intersection(terms)
                    and not suspect(t)
                ):
                    lines.append(t)
                    flag(box, "inline-formula")
                else:
                    flag(box, "math-unverified")
                    crop(box, "math-passage")
            elif typ in ("paragraph_title", "title", "doc_title") and literal(t) == t:
                primary = (not lines and not head) or b.get("level") == 1
                if not head:
                    head = t
                    level = 1 if primary else 2
                lines.append(("# " if primary else "## ") + t)
            elif typ in ("footnote", "page_footnote") and literal(t) == t:
                lines.append("@detail " + t)
            else:
                lines.append(literal(t))
        for note in notes:
            if note[0][1] >= box[1]:
                add_note(*note)
    if not lines:
        lines = ["@original"]
        marks = []
        flag(FULL, "whole-page")
    else:
        for row in active:
            if (row["box"][1] > 0.93 or row["box"][3] < 0.07) and re.fullmatch(
                r"(?i)\s*(?:(?:原\s*)?pdf\s*)?\d+\s*(?:[/／]\s*\d+)?\s*", row["text"]
            ):
                continue
            if not any(inside(row["box"], q) for q in covered) and (
                len(han(row["text"])) > 0
                or re.search(r"\d{2}|[A-Za-z]{2}", row["text"])
            ):
                flag(row["box"], "no-layout-block")
    d = dict(
        title=head or (f"Page {n}" if english else f"第 {n} 页"),
        chapter="",
        accent=0,
        kind="plate" if lines == ["@original"] else "reading",
    )
    if level or n == 1:
        d["bookmark"] = 1 if n == 1 else level
    return "\n\n".join(lines) + "\n", d, marks, assets


def continues(previous, current):
    """Suggest a plain Chinese sentence crossing a page. Confirmation belongs in book.json."""
    before = [b for b in previous if b["type"] not in MARGINS]
    after = [b for b in current if b["type"] not in MARGINS]
    if not before or not after:
        return False
    a, b = before[-1], after[0]
    if a["type"] != "text" or b["type"] != "text":
        return False
    x, _, r, t = norm(a["bbox"])
    l, y, end, _ = norm(b["bbox"])
    first = clean_line(a["content"])
    second = clean_line(b["content"])
    if any(q != literal(q) or "$" in q for q in (first, second)):
        return False
    return bool(
        t > 0.78
        and y < 0.21
        and min(r - x, end - l) > 0.48
        and abs(x - l) < 0.023
        and len(han(first)) >= 12
        and re.search("[" + HAN + "，、]$", first)
        and re.match("[" + HAN + "]", second)
    )


def checked_pages(w, key, count):
    data = w / "qc/zh-layout.zip"
    stamp = w / "qc/zh-layout.json"
    if not stamp.is_file() or not data.is_file():
        raise ValueError("run chinese layout first, or choose --vision")
    if s.read(stamp) != dict(release=key, archive=s.filehash(data)):
        raise ValueError("layout mismatch; rerun chinese layout")
    return read_layout(data, count)


def variants(n, blocks, rows, hidden):
    """Project OCR differences onto scan lines. No transcribed text goes in the index."""
    marks = []

    def cleaned(value):
        return re.sub(r"\s+", "", unescape_markdown(clean_line(value)))

    active = [
        a
        for a in rows
        if not review.coverage(norm(a["box"]), hidden) and cleaned(a["text"])
    ]
    for block in blocks:
        if block["type"] not in (
            "text",
            "paragraph_title",
            "title",
            "doc_title",
            "list_item",
            "footnote",
        ):
            continue
        region = norm(block["bbox"])
        if review.coverage(region, hidden):
            continue
        local = sorted(
            [a for a in active if inside(a["box"], expand(region, 0.003))],
            key=lambda a: ((a["box"][1] + a["box"][3]) / 2, a["box"][0]),
        )
        src = ""
        ranges = []
        for a in local:
            end = len(src)
            src += cleaned(a["text"])
            ranges.append((end, len(src), a["box"]))
        dst = cleaned(block.get("content", ""))
        if src == dst:
            continue
        if not src or max(len(src), len(dst)) > 4096:
            marks.append(dict(page=n, box=region, reason="alignment"))
            continue
        priority = ["possible-formula", "numeric", "text", "punctuation"]
        choices = {}
        for op, i, j, k, l in SequenceMatcher(
            None, src, dst, autojunk=False
        ).get_opcodes():
            if op == "equal":
                continue
            test = src[i:j] + dst[k:l]
            if re.search(r"\$|\\[a-zA-Z]", test):
                reason = priority[0]
            elif re.search(r"[\d○〇一二三四五六七八九十百千萬万亿億]", test):
                reason = priority[1]
            elif any(c.isalnum() for c in test):
                reason = priority[2]
            else:
                reason = priority[3]
            for t, (start, end, _) in enumerate(ranges):
                if (i == j and start <= i <= end) or (i < end and j > start):
                    choices[t] = min(
                        choices.get(t, len(priority)), priority.index(reason)
                    )
        for t in sorted(choices):
            marks.append(dict(page=n, box=ranges[t][2], reason=priority[choices[t]]))
    return marks


def collate(w):
    mf, rel = sealed(w)
    key = s.filehash(w / "release.json")
    pages = checked_pages(w, key, mf["count"])
    regions = []
    for n, page in enumerate(pages, 1):
        items = variants(
            n,
            page["blocks"],
            s.read(w / f"ocr/{n}.json"),
            rel["pages"][str(n)]["redactions"],
        )
        regions.extend(items)
    order = ["possible-formula", "numeric", "alignment", "text", "punctuation"]
    regions.sort(key=lambda a: (order.index(a["reason"]), a["page"], a["box"][1]))
    if key != s.filehash(w / "release.json"):
        raise ValueError("release changed during collation")
    s.save(
        w / "qc/variants.json",
        dict(release=key, archive=s.filehash(w / "qc/zh-layout.zip"), regions=regions),
    )
    return dict(pages=mf["count"], lines=len(regions), online_pages=0)


def make(w, title, author="", vision=False, math_mode="typeset", prose=False):
    mf, rel = sealed(w)
    N = mf["count"]
    qc = w / "qc"
    key = s.filehash(w / "release.json")
    if (w / "book.json").exists() or any((w / "edit").glob("*.md")):
        raise FileExistsError(
            "preserving existing edited content; choose a new workspace"
        )
    if not title.strip():
        raise ValueError("missing book title")
    if vision:
        pages = [dict(blocks=[]) for _ in range(N)]
    else:
        pages = checked_pages(w, key, N)
    if math_mode not in ("typeset", "scan", "block"):
        raise ValueError("choose math handling")
    invalid = bad_formulas(pages) if math_mode == "typeset" else set()
    found = scan_math(w, pages) if math_mode == "scan" and not vision else {}
    book = dict(
        title=title, author=author, code="", edition="中文扫描 · 本机识别稿", pages={}
    )
    if prose:
        book["epub"] = dict(prose=True)
    english = mf["language"] == "en"
    if english:
        book["edition"] = "English · Local OCR draft"
        book.setdefault("epub", {})["language"] = "en"
    edits = {}
    regions = []
    assets = {}
    totals = {}
    for n, p in enumerate(pages, 1):
        scans = (
            None
            if math_mode == "typeset"
            else (found.get(n, []), grayscale(w, n, rel) if found.get(n) else None)
        )
        text, info, marks, objects = one_page(
            n,
            p["blocks"],
            s.read(w / f"ocr/{n}.json"),
            rel["pages"][str(n)]["redactions"],
            invalid,
            vision,
            scans,
            english=english,
        )
        book["pages"][str(n)] = info
        edits[n] = text
        regions.extend(marks)
        assets[str(n)] = objects
        for obj in objects:
            totals[obj["type"]] = totals.get(obj["type"], 0) + 1
    if s.filehash(w / "release.json") != key:
        raise ValueError("release changed")
    priority = [
        "privacy-review",
        "redaction",
        "whole-page",
        "unrecognized-block",
        "math-unverified",
        "no-layout-block",
        "different-decimal",
        "different-text",
        "replacement-character",
        "weak-ocr",
        "caption-review",
        "interior-margin",
        "inline-formula",
        "inline-scan",
        "vision-only",
    ]
    regions.sort(
        key=lambda row: (priority.index(row["reason"]), row["page"], row["box"][1])
    )
    s.save(qc / "layout.json", assets)
    suggestions = [
        j + 1
        for j in range(1, N)
        if continues(pages[j - 1]["blocks"], pages[j]["blocks"])
        and not rel["pages"][str(j)]["redactions"]
        and not rel["pages"][str(j + 1)]["redactions"]
    ]
    s.save(
        qc / "reread.json",
        dict(
            release=key,
            backend="vision" if vision else "mineru+vision",
            regions=regions,
            objects=totals,
            possible_joins=suggestions,
        ),
    )
    for n, t in edits.items():
        s.save(w / f"edit/{n}.md", t)
    s.save(w / "book.json", book)
    return dict(pages=N, objects=totals, review_regions=len(regions), online_pages=0)


def clips(w, limit=24, variants=False):
    _, rel = sealed(w)
    qc = w / "qc"
    data = s.read(qc / ("variants.json" if variants else "reread.json"))
    if variants and data["archive"] != s.filehash(qc / "zh-layout.zip"):
        raise ValueError("stale review variants")
    if data["release"] != s.filehash(w / "release.json"):
        raise ValueError("stale review regions")
    if not (1 <= limit <= 100000):
        raise ValueError("invalid limit")
    dest = qc / ("variant-clips" if variants else "clips")
    dest.mkdir(exist_ok=True)
    found = set()
    outputs = []
    for i, item in enumerate(data["regions"], 1):
        n = item["page"]
        box = norm(item["box"])
        idx = (n, *box)
        if idx in found:
            continue
        found.add(idx)
        src = s.preview_image(w, n, rel)
        with pdf.open("jpeg", src) as doc:
            pg = doc[0]
            x, y = pg.rect.width, pg.rect.height
            l, t, r, b = expand(box, 0.012)
            q = pg.get_pixmap(
                clip=pdf.Rect(l * x, t * y, r * x, b * y),
                matrix=pdf.Matrix(1.5, 1.5),
                alpha=False,
            )
            path = dest / f"{i:05d}-p{n:04d}.jpg"
            path.write_bytes(q.tobytes("jpeg", jpg_quality=94))
            outputs.append(path)
        if len(outputs) == limit:
            break
    return outputs


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("action", choices=["doctor", "layout", "collate", "make", "clips"])
    cli.add_argument(
        "--batch-size", type=int, default=26, help="save layout progress every N pages"
    )
    cli.add_argument(
        "--variants",
        action="store_true",
        help="crop differing lines from chinese collate",
    )
    cli.add_argument(
        "--prose",
        action="store_true",
        help="use a continuous reading layout with paragraph indents",
    )
    cli.add_argument("work", type=Path, nargs="?")
    cli.add_argument("--title")
    cli.add_argument("--author", default="")
    cli.add_argument(
        "--vision",
        action="store_true",
        help="text-only draft without layout recognition",
    )
    cli.add_argument(
        "--math",
        choices=["scan", "block", "typeset"],
        default="scan",
        help="inline formula handling in Chinese OCR",
    )
    cli.add_argument("--limit", type=int, default=24)
    a = cli.parse_args()
    w = a.work
    if a.action == "doctor":
        print(
            "Local Chinese layout (optional):",
            "MinerU ONNX files present"
            if ready()
            else "missing; use --vision or see references/setup.md",
        )
        return
    if not w:
        cli.error("specify a working directory")
    if a.action == "layout":
        print(layout(w, a.batch_size))
    elif a.action == "collate":
        print(collate(w))
    elif a.action == "make":
        if not a.title:
            cli.error("supply --title")
        print(make(w, a.title, a.author, a.vision, a.math, a.prose))
    else:
        print("Local review crops:", len(clips(w, a.limit, a.variants)))


if __name__ == "__main__":
    main()
