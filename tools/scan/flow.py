"""Reflow native text or Vision lines. Keep page/outline anchors and marginalia.

The fast path works offline and can verify uncertain short captions. Only pages
with visual gaps or mixed figures are candidates for the local layout detector.
"""

import json
import re
import subprocess
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from html import unescape
from pathlib import Path
from statistics import median

import chinese as zh
import proof
import pymupdf as pdf
import source as s

HERE = Path(__file__).resolve().parent
LATIN = r"A-Za-zÀ-ɏ0-9"
HAN = zh.HAN
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\ud800-\udfff\ufffe\uffff]")
EDGE_NUM = re.compile(r"^(?:[-–—•·]\s*)?\d{1,5}(?:\s*[-–—•·])?$")


def clean(t):
    t = zh.clean_line(CONTROL.sub("", t))
    t = re.sub(r"(?<=（) +| +(?=）)", "", t)
    return re.sub(
        r"(?<=["
        + HAN
        + "，。？！：、；《〈（“‘「]) +(?=["
        + HAN
        + r"，。！？；：、”’）』》])",
        "",
        t,
    )


def combine(a, b, vocabulary=None):
    if not a or not b:
        return a or b
    if a.endswith("\u00ad") and re.match("[a-z]", b):
        return a[:-1] + b
    if vocabulary and a.endswith("-"):
        first = re.search(r"([a-zA-Z]{2,})-$", a)
        second = re.match(r"([a-z]{2,})", b)
        if first and second:
            l, r = first[1].lower(), second[1].lower()
            if l + r in vocabulary and l + "-" + r not in vocabulary:
                return a[:-1] + b
    # English word boundaries must survive wrapped lines and split OCR boxes.
    space = re.search("[" + LATIN + r"’'.,!?;:)\]]$", a) and re.match(
        "[" + LATIN + r"“(']", b
    )
    return a + (" " if space else "") + b


def native(page):
    if page.rotation:
        return None
    data = page.get_text(
        "dict", flags=pdf.TEXTFLAGS_DICT & ~pdf.TEXT_PRESERVE_IMAGES, sort=True
    )
    lines = []
    rect = page.rect
    for i, block in enumerate(data["blocks"]):
        if block["type"] != 0:
            continue
        for line in block["lines"]:
            value = clean("".join(v["text"] for v in line["spans"]))
            if not value:
                continue
            if line["dir"][0] < 0.95 or re.search(
                r"[�\ue000-\uf8ff]|\(cid:\d+\)", value
            ):
                return None
            area = pdf.Rect(line["bbox"]) & rect
            if area.is_empty:
                continue
            box = [
                max(0, min(1, j / (rect.height if k % 2 else rect.width)))
                for k, j in enumerate(area)
            ]
            lines.append(dict(box=box, text=value, confidence=1, block=i))
    words = "".join(row["text"] for row in lines)
    if not words or not re.search(r"\w", words):
        return None
    # A page number or hidden garbage behind a whole-page scan is not a usable layer.
    if len(words) < 48 and page.get_images(full=True):
        return None
    if sum(c.isalnum() for c in words) < len(words) * 0.32:
        return None
    return lines


def surface(page, light):
    if not light:
        ims = page.get_images(full=True)
        if (
            len(ims) == 1
            and 300_000 <= ims[0][2] * ims[0][3] <= 8_000_000
            and not ims[0][1]
            and ims[0][5] in ("DeviceGray", "DeviceRGB")
        ):
            try:
                return s.render(page, raw=True)
            except (ValueError, RuntimeError):
                pass
    z = (1100 if light else 2420) / max(page.rect.width, page.rect.height)
    return page.get_pixmap(
        matrix=pdf.Matrix(z, z), colorspace=pdf.csRGB, alpha=False
    ).tobytes("jpeg", jpg_quality=94)


def prepare(src, work, language, paired, progress):
    work.mkdir(parents=True, exist_ok=True)
    for name in ("scans", "ocr", "clean", "draft", "replies", "edit", "qc"):
        (work / name).mkdir(exist_ok=True)
    with pdf.open(src) as doc:
        mf = dict(
            count=doc.page_count,
            language=language,
            sha256=s.filehash(src),
            raw=False,
            surface="flow",
        )
        s.save(work / "manifest.json", mf)
        originals = {}
        digital = []
        mixed = []
        for n, p in enumerate(doc, 1):
            target = work / f"scans/{n}.jpg"
            rows = native(p)
            art = bool(rows and (p.get_images(full=True) or len(p.get_drawings()) > 6))
            if rows:
                digital.append(n)
                if art:
                    mixed.append(n)
                s.save(work / f"ocr/{n}.json", rows)
            if not target.is_file():
                image = surface(p, rows and not paired and not art and n > 1)
                # Interrupted preparation must never make a partial scan resumable.
                tmp = target.with_suffix(".jpg.part")
                tmp.write_bytes(image)
                tmp.replace(target)
            originals[str(n)] = s.filehash(target)
            progress(n)
        s.save(work / "originals.json", originals)
        s.save(work / "native.json", dict(digital=digital, mixed=mixed))
    return mf


def recognize(work, language, count, notify):
    nums = [n for n in range(1, count + 1) if not (work / f"ocr/{n}.json").is_file()]
    completed = count - len(nums)
    notify(completed)
    if not nums:
        return
    failed = set()

    def batch(group):
        inputs = [str(work / f"scans/{n}.jpg") for n in group]
        r = subprocess.run(
            [str(HERE / "vision"), str(work / "ocr"), language, *inputs],
            check=False,
            stdout=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
        )
        if r.returncode:
            missing = [i for i in group if not (work / f"ocr/{i}.json").exists()]
            if len(group) == 1:
                # A non-text page must not invalidate an otherwise readable book.
                if missing:
                    failed.add(missing[0])
            elif missing:
                for i in missing:
                    batch([i])
        return len(group)

    with ThreadPoolExecutor(max_workers=2) as pool:
        for done in pool.map(
            batch, [nums[i : i + 10] for i in range(0, len(nums), 10)]
        ):
            completed += done
            notify(completed)
    if len(failed) == len(nums) or len(failed) > max(4, count * 0.08):
        raise RuntimeError("Vision failed")
    for n in failed:
        s.save(work / f"ocr/{n}.json", [])


def detect(work, count, notify):
    cfg = s.read(work / "native.json") if (work / "native.json").exists() else {}
    gaps = s.read(work / "qc/ocr-gaps.json")
    nums = sorted(set(map(int, gaps)) | set(cfg.get("mixed", [])))
    nums = [n for n in nums if not (work / f"qc/regions-{n}.json").exists()]
    if nums:
        weight = (
            zh.BASE
            / "home/models/MinerU-4_models_onnx/Layout/PP-DocLayoutV2/inference.onnx"
        )
        cmd = [
            str(zh.BASE / ".venv/bin/python"),
            "-IB",
            str(HERE / "regions.py"),
            str(weight),
            str(work.resolve()),
        ]
        with subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            env=zh.mineru_env(zh.BASE),
        ) as child:
            child.stdin.write(json.dumps(nums))
            child.stdin.close()
            done = 0
            for line in child.stdout:
                if line.strip().isdigit():
                    done += 1
                    notify(min(count, round(count * done / len(nums))))
        if child.returncode or not all(
            (work / f"qc/regions-{n}.json").is_file() for n in nums
        ):
            raise RuntimeError("layout model unavailable")
    notify(count)


def outline(src):
    marks = defaultdict(list)
    with pdf.open(src) as book:
        try:
            items = book.get_toc()
        except (ValueError, RuntimeError):
            return {}
        for depth, title, n in items[:15000]:
            label = clean(unescape(title))[:512]
            if (
                1 <= n <= len(book)
                and label
                and not re.search(r"sk-or-[a-zA-Z0-9_-]{18,}", label)
            ):
                marks[n].append([max(1, min(6, depth)), label])
    return marks


def header_key(row):
    _, y, _, b = row["box"]
    if y > 0.065 and b < 0.945:
        return ""
    t = clean(row["text"])
    if EDGE_NUM.fullmatch(t):
        return "#"
    return re.sub(r"\s|\d", "", t) if len(t) < 56 else ""


def headers(pages):
    counts = Counter(k for rows in pages for k in set(map(header_key, rows)) if k)
    return {"#"} | {
        v for v, c in counts.items() if c >= max(3, min(7, len(pages) * 0.06))
    }


def width(row):
    return row["box"][2] - row["box"][0]


def height(row):
    return row["box"][3] - row["box"][1]


def mid(row):
    return (row["box"][1] + row["box"][3]) / 2


def column_side(r):
    start, _, end, _ = r["box"]
    if width(r) > 0.49:
        return 0
    if end <= 0.565 and (start + end) / 2 < 0.44:
        return -1
    if start >= 0.435 and (
        (start + end) / 2 > 0.56 or start >= 0.465 and width(r) < 0.27
    ):
        return 1
    return 0


def crossings(rows):
    # A single Vision box can span two columns. Only ask for a second
    # local look where matched rows establish a gutter above AND below.
    left = [r for r in rows if column_side(r) < 0 and width(r) > 0.26]
    right = [r for r in rows if column_side(r) > 0 and width(r) > 0.26]
    if min(len(left), len(right)) < 3:
        return []
    typical = median(height(r) for r in left + right)
    pairs = []
    for r in left:
        for v in right:
            if (
                abs(mid(r) - mid(v)) < typical * 0.72
                and v["box"][0] - r["box"][2] < 0.15
            ):
                pairs.append((mid(r), r["box"][2], v["box"][0]))
                break
    if len(pairs) < 3:
        return []
    merged = []
    for i, r in enumerate(rows):
        if column_side(r) or len(r["text"]) < 9 or height(r) > typical * 1.55:
            continue
        region = [(y, e, x) for y, e, x in pairs if abs(y - mid(r)) < typical * 6.5]
        if len(region) < 3 or not (min(region)[0] < mid(r) < max(region)[0]):
            continue
        gutter = (median(x[1] for x in region) + median(x[2] for x in region)) / 2
        if r["box"][0] + 0.035 < gutter < r["box"][2] - 0.035:
            merged.append((i, gutter))
    return merged


def divide(row, gutter, first, second):
    # Preserve the recognized text exactly. A second reading can supply
    # the break point, never a new word.
    a, b = proof.chars(first), proof.chars(second)
    text = row["text"]
    if not a or not b or proof.chars(text) != a + b:
        return None
    # One original code point can normalize to two. Split only at a
    # real character boundary, keeping inter-column spaces on the left.
    offset = 0
    for cut, char in enumerate(text):
        if char.isspace():
            continue
        if offset == len(a):
            break
        offset += len(proof.chars(char))
        if offset > len(a):
            return None
    else:
        return None
    x, y, e, h = row["box"]
    return [
        dict(row, text=text[:cut], box=[x, y, gutter - 0.001, h]),
        dict(row, text=text[cut:], box=[gutter + 0.001, y, e, h]),
    ]


def split_scan(work, n, rows, language, issues):
    found = crossings(rows)
    if not found:
        return rows
    out = list(rows)
    with (
        tempfile.TemporaryDirectory(dir=work / "qc") as td,
        pdf.open(work / f"scans/{n}.jpg") as scan,
    ):
        page = scan[0]
        w, h = page.rect.width, page.rect.height
        for i, gutter in reversed(found):
            x, y, e, b = rows[i]["box"]
            crops = []
            for j, (start, end) in enumerate(
                ((x - 0.004, gutter), (gutter, e + 0.004))
            ):
                clip = pdf.Rect(start * w, (y - 0.002) * h, end * w, (b + 0.002) * h)
                tmp = Path(td) / f"{i}-{j}.png"
                page.get_pixmap(clip=clip, matrix=pdf.Matrix(2.5, 2.5)).save(tmp)
                crops.append(tmp)
            parts = None
            try:
                status = subprocess.run(
                    [str(HERE / "vision"), td, language, *crops],
                    check=False,
                    stdin=subprocess.DEVNULL,
                    stdout=subprocess.DEVNULL,
                    timeout=12,
                )
                if status.returncode == 0:
                    read = [
                        "".join(r["text"] for r in s.read(p.with_suffix(".json")))
                        for p in crops
                    ]
                    parts = divide(rows[i], gutter, *read)
            except (OSError, ValueError, subprocess.TimeoutExpired):
                pass
            if parts:
                out[i : i + 1] = parts
            else:
                issues.append(dict(page=n, reason="unrecognized-block"))
    return out


def columns(rows):
    # A narrow outside rail is a note, not a second column of prose.
    wide = [r for r in rows if width(r) > 0.50]
    if len(wide) >= 3:
        left = median(r["box"][0] for r in wide)
        right = median(r["box"][2] for r in wide)
        side = [
            r
            for r in rows
            if width(r) <= 0.205
            and any(abs(mid(r) - mid(q)) < 2.1 * height(q) for q in wide)
            and (
                (left > 0.145 and r["box"][2] < left - 0.002)
                or (right < 0.855 and r["box"][0] > right + 0.002)
            )
        ]
        # A note can extend a few lines past the main paragraph. Follow
        # only a contiguous run in the same outside rail, never the footer.
        if len(side) >= 2:
            for reverse in (False, True):
                rail = None
                for item in sorted(rows, key=mid, reverse=reverse):
                    if item in side:
                        rail = item
                    elif (
                        rail
                        and width(item) <= 0.205
                        and abs(mid(item) - mid(rail))
                        < 1.85 * max(height(rail), height(item))
                        and (
                            (left > 0.145 and item["box"][2] < left - 0.002)
                            or (right < 0.855 and item["box"][0] > right + 0.002)
                        )
                        and min(item["box"][2], rail["box"][2])
                        - max(item["box"][0], rail["box"][0])
                        > 0.5 * min(width(item), width(rail))
                    ):
                        side.append(item)
                        rail = item
        if side and len(side) < len(rows) * 0.7:
            return [*bands([r for r in rows if r not in side]), (side, True)]
    return bands(rows)


def bands(rows):
    # Split across actual gaps and full-width blocks, then read each pair of
    # sustained columns as units. OCR boxes may overlap the gutter slightly.
    if len(rows) < 4:
        return [(rows, False)]
    ordered = sorted(rows, key=mid)
    gap = max(0.044, 2.35 * median(map(height, ordered)))
    groups = []
    pending = []
    band = []

    def flush():
        left = [r for r in band if column_side(r) < 0]
        right = [r for r in band if column_side(r) > 0]
        if (
            min(len(left), len(right)) >= 2
            and median(map(width, left)) > 0.20
            and median(map(width, right)) > 0.20
            and median(r["box"][2] for r in left)
            < median(r["box"][0] for r in right) + 0.02
            and max(min(map(mid, left)), min(map(mid, right)))
            < min(max(map(mid, left)), max(map(mid, right)))
        ):
            if pending:
                groups.append((pending.copy(), False))
                pending.clear()
            groups.extend(((left, False), (right, False)))
        else:
            pending.extend(band)
        band.clear()

    for r in ordered:
        if not column_side(r):
            flush()
            pending.append(r)
        else:
            if band and mid(r) - mid(band[-1]) > gap:
                flush()
            band.append(r)
    flush()
    if pending:
        groups.append((pending, False))
    return groups


def line_order(rows):
    joined = []
    for row in sorted(rows, key=mid):
        if joined and abs(mid(row) - mid(joined[-1][0])) < 0.48 * max(
            height(row), height(joined[-1][0])
        ):
            joined[-1].append(row)
        else:
            joined.append([row])
    for group in joined:
        group.sort(key=lambda r: r["box"][0])
        box = [
            min(r["box"][i] for r in group)
            if i < 2
            else max(r["box"][i] for r in group)
            for i in range(4)
        ]
        t = ""
        for row in group:
            t = combine(t, clean(row["text"]))
        if t:
            yield {**group[0], "box": box, "text": t}


def norm(text):
    return re.sub(r"[\W_]+", "", text).casefold()


def supplements(pages, outline):
    # A number of scanners append a second, machine-generated copy of the
    # bookmarks. Require both the scanner header and an exact list, in order.
    labels = [norm(t) for i in sorted(outline) for _, t in outline[i]]
    if len(labels) < 8:
        return set()
    for start in range(len(pages) - 2, max(-1, len(pages) - 202), -1):
        pg = pages[start]
        if not pg or pg[0]["text"].strip().lower() != "[general information]":
            continue
        extra = [
            norm(unescape(r["text"]))
            for lines in pages[start + 1 :]
            for r in lines
            if norm(r["text"])
        ]
        if extra == labels and start >= max(outline):
            return set(range(start + 1, len(pages) + 1))
    return set()


def opener(first, second, entries):
    if not re.fullmatch(
        r"第[0-9一二三四五六七八九十百]+[章节篇部]|chapter +\d+", first, re.IGNORECASE
    ):
        return None
    return next(
        (t for lvl, t in entries if lvl == 1 and norm(t) == norm(first + second)), None
    )


def align_openers(pages, outline):
    # Keep a section that starts on the next page intact. Move only a top-level
    # entry whose exact two-line title is already printed on an art page.
    for n, entries in list(outline.items()):
        if n < 2 or not entries or entries[0][0] != 1:
            continue
        lead = [clean(r["text"]) for r in pages[n - 2] if not header_key(r)]
        if 2 <= len(lead) <= 4 and opener(lead[0], lead[1], entries):
            outline.setdefault(n - 1, []).append(entries.pop(0))


def heading_text(text, entries):
    if text.endswith(("一", "一—", "—一")):
        base = text.rstrip("一—")
        if any(norm(t) == norm(base) for _, t in entries):
            return base
    return text


def heading_level(text, entries):
    if len(text) > 120:
        return 0
    key = norm(heading_text(text, entries))
    for lvl, label in entries:
        title = norm(label)
        if key and (
            key == title
            or (len(key) >= 4 and (title.endswith(key) or title.startswith(key)))
        ):
            return min(3, lvl)
    return 0


def paragraphs(rows, margin, entries, english, contents=False, vocabulary=None):
    lines = list(line_order(rows))
    if not lines:
        return
    if (
        not margin
        and len(lines) >= 2
        and (head := opener(lines[0]["text"], lines[1]["text"], entries))
    ):
        yield lines[0]["box"][1], "# " + head
        lines = lines[2:]
        if not lines:
            return
    heights = [height(x) for x in lines]
    typical = median(heights)
    right = sorted(l["box"][2] for l in lines)[int(0.88 * len(lines))]
    left = sorted(l["box"][0] for l in lines)[int(0.12 * len(lines))]
    prior = None
    paragraph = ""
    top = 0

    def finish():
        line = zh.literal(paragraph)
        if not margin:
            return line
        # The source checker must see the same escapes in notes and body text.
        if line.startswith("@literal "):
            return "@margin-json " + line.removeprefix("@literal ")
        return "@margin " + line

    for row in lines:
        x, y, _, _ = row["box"]
        t = row["text"]
        if not margin:
            t = heading_text(t, entries)
        head = 0 if margin else heading_level(t, entries)
        separated = not prior or y - prior["box"][3] > typical * 0.86
        short_title = len(t) <= 18 and width(row) < 0.48
        if (
            not head
            and not margin
            and len(t) < 70
            and (
                (
                    height(row) > typical * 1.35
                    and (len(t) <= 18 or width(row) < 0.8 * (right - left))
                    and not re.search("[。；，？！]", t)
                )
                or (
                    (
                        height(row) > typical * 1.25
                        or (
                            separated
                            and (short_title or width(row) < 0.84 * (right - left))
                        )
                    )
                    and re.match(
                        r"^(?:第[0-9一二三四五六七八九十百]+[章节篇部]|Chapter +\d+|[0-9]{1,2}\.[0-9]{1,2}(?:\s+|(?=["
                        + HAN
                        + r"])))",
                        t,
                        re.IGNORECASE,
                    )
                )
            )
            and not re.search("[。；，？！]$", t)
        ):
            head = 2
        if head and zh.literal(t) == t:
            if paragraph:
                yield top, finish()
            yield y, "#" * head + " " + t
            paragraph = ""
            prior = None
            continue
        if prior:
            px, _, pr, pb = prior["box"]
            gap = y - pb
            indent = x - left > 0.023 and x - px > 0.018
            short = pr < right - max(0.038, 0.09 * (right - left))
            numbered = re.match(
                r"^(?:(?:\(\d+\)|（\d+）|\d+(?:[、)]|\.(?!\d))|\([a-z]\))\s*|[-•·●]\s+)",
                t,
            )
            split = gap > typical * (0.78 if margin else 0.87) or contents
            if not margin:
                # Paired notes can be full width and left-aligned even when
                # their continuation lines are indented.
                note = not english and bool(re.match(r"^[①-⑩]", paragraph))
                split = (
                    split
                    or bool(numbered)
                    or (note and bool(re.match(r"^[①-⑩]", t)))
                    or (not english and not note and indent and x < left + 0.16)
                    or short
                    and (
                        pr < right - 0.14
                        or re.search(r"[。!！?？；.”』）:]$", paragraph)
                    )
                    or (row.get("block") != prior.get("block") and short)
                )
            if split:
                yield top, finish()
                paragraph = ""
        if margin and paragraph and not english:
            # Sidenote titles occupy a short line, followed by a definition.
            # Do not reinterpret a leading 一 in ordinary prose as a dash.
            if (
                pr - left < (right - left) * 0.8
                and re.fullmatch("[" + HAN + "]{2,14}", paragraph)
                and re.match("一个|一种|一项|一条|根据这|这[些项种个一条]|指的", t)
            ):
                paragraph += "："
            if re.search("[。！？]$", paragraph) and (
                re.match("[-—–]", t) or re.match("一[^。？！、，]{1,14}[·•]", t)
            ):
                t = "——" + re.sub("^[-—–一]{1,2}", "", t)
            if "——" in paragraph or t.startswith("——"):
                t = t.replace("•", "·")
        if not paragraph:
            top = y
        paragraph = combine(paragraph, t, vocabulary)
        prior = row
    if paragraph:
        yield top, finish()


def reflow(rows, regions, entries, remove, english, contents=False, vocabulary=None):
    objects = [
        b["box"]
        for b in regions
        if b["label"]
        in (
            "image",
            "table",
            "chart",
            "code",
            "display_formula",
            "formula",
            "equation",
            "algorithm",
        )
        and b["score"] >= 0.37
    ]
    valid = [
        r
        for r in rows
        if clean(r["text"])
        and header_key(r) not in remove
        and not any(zh.inside(r["box"], box) for box in objects)
    ]
    if not valid:
        return "@original", 0
    prose = []
    notes = []
    cols = columns(valid)
    prior_col = None
    for col, side in cols:
        chunks = list(paragraphs(col, side, entries, english, contents, vocabulary))
        if side:
            notes.extend(chunks)
        else:
            # At the actual column boundary a wrapped word may continue
            # straight into the right column, within the same page anchor.
            if prior_col and col and prose and chunks and not contents:
                last = max(prior_col, key=mid)
                first = min(col, key=mid)
                old = prose[-1][1]
                start = chunks[0][1]
                if (
                    mid(first) < mid(last)
                    and last["box"][2] < first["box"][0] + 0.03
                    and last["box"][2] >= median(r["box"][2] for r in prior_col) - 0.02
                    and first["box"][0] <= min(r["box"][0] for r in col) + 0.018
                    and not old.startswith(("#", "@"))
                    and (
                        re.search("[" + HAN + "，、]$", old)
                        or english
                        and re.search(r"[a-z,-]$", old)
                    )
                    and re.match("[" + HAN + "a-z]", start)
                ):
                    prose[-1] = (prose[-1][0], combine(old, start, vocabulary))
                    chunks.pop(0)
            prose.extend(chunks)
            prior_col = col
    for box in objects:
        y = box[1]
        prose.insert(
            next((i for i, (t, _) in enumerate(prose) if t > y), len(prose)),
            (y, zh.figure(box)),
        )
    # Place side quotations after their nearest paragraph. They must never
    # split sentences, even when OCR read the entire outside rail first.
    for y, quote in reversed(notes):
        at = next((i for i, (t, _) in enumerate(prose) if t > y), len(prose))
        prose.insert(max(1, at), (y, quote))
    return "\n\n".join(v for _, v in prose) or "@original", len(objects)


def verify_captions(work, pages, language):
    # On sparse scans Vision can miss a glyph in a short title. Batch these
    # pages once with the optional offline recognizer. Ordinary text pages
    # and previously verified pages never need the second pass here.
    if language not in ("zh", "zh-Hant"):
        return
    candidates = [
        n
        for n, lines in enumerate(pages, 1)
        if 0 < len(lines) <= 12
        and any(
            r.get("confidence", 1) <= 0.55
            and re.fullmatch(r"[\u3400-\u9fff]{3,18}", r["text"].strip())
            for r in lines
        )
        and not (work / f"second/{n}.json").exists()
    ]
    if candidates:
        try:
            second_read(work, len(pages), lambda _: None, only=candidates)
        except (OSError, RuntimeError):
            # The fast profile does not require PP-OCR. Leave Vision intact.
            pass


def second_read(work, count, notify, *, only=None):
    cfg = s.read(work / "native.json")
    skip = set(cfg.get("digital", []))
    nums = [
        n
        for n in (only if only is not None else range(1, count + 1))
        if n not in skip and not (work / f"second/{n}.json").exists()
    ]
    if nums:
        weights = zh.BASE / "home/models/MinerU-4_models_onnx/OCR/paddleocr"
        cmd = [
            str(zh.BASE / ".venv/bin/python"),
            "-IB",
            str(HERE / "proof.py"),
            str(weights),
            str(work.resolve()),
        ]
        with subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            env=zh.mineru_env(zh.BASE),
        ) as child:
            child.stdin.write(json.dumps(nums))
            child.stdin.close()
            done = count - len(nums)
            notify(done)
            for line in child.stdout:
                if line.strip().isdigit():
                    done += 1
                    notify(min(count, done))
        if child.returncode or not all(
            (work / f"second/{n}.json").is_file() for n in nums
        ):
            raise RuntimeError("local second OCR unavailable")
    notify(count)


def make(work, src, title, author, notify):
    mf, _ = zh.sealed(work)
    count = mf["count"]
    metadata = {
        "title": title,
        "author": author,
        "edition": "本机重排版",
        "code": "",
        "pages": {},
        "epub": {
            "prose": True,
            "link_footnotes": mf["language"] in ("zh", "zh-Hant"),
            "language": {"en": "en", "zh-Hant": "zh-Hant"}.get(
                mf["language"], "zh-Hans"
            ),
        },
    }
    original = outline(src)
    if original:
        metadata["epub"]["outline"] = True
    pages = [s.read(work / f"ocr/{n}.json") for n in range(1, count + 1)]
    verify_captions(work, pages, mf["language"])
    changes = []
    for n, lines in enumerate(pages, 1):
        more = work / f"second/{n}.json"
        if more.is_file():
            pages[n - 1], differences = proof.correct(lines, s.read(more))
            if differences:
                changes.append(dict(page=n, reason="second-ocr", lines=differences))
    vocabulary = None
    if mf["language"] == "en":
        vocabulary = {
            word.lower()
            for lines in pages
            for line in lines
            for word in re.findall(r"\b[A-Za-z]{2,}(?:-[a-zA-Z]+)*\b", line["text"])
        }
    extra = supplements(pages, original)
    align_openers(pages, original)
    remove = headers(pages)
    issues = []
    to_review = []
    total = 0
    notes = 0
    contents = False
    for n, rows in enumerate(pages, 1):
        info = {"kind": "reading"}
        entries = original.get(n, [])
        if n in extra:
            info["auxiliary"] = True
            if n == min(extra):
                info["title"] = "扫描资料与附录目录"
        if entries:
            info.update(bookmark=entries[0][0], toc=entries[0][1], outline=entries)
            contents = norm(entries[0][1]) in (
                "目录",
                "目錄",
                "contents",
                "tableofcontents",
            )
        path = work / f"qc/regions-{n}.json"
        regions = s.read(path) if path.exists() else []
        if n == 1 and any(
            x["label"] == "image" and x["box"][3] - x["box"][1] > 0.5 for x in regions
        ):
            text, figures = "@original", 0
        else:
            if not any("block" in r for r in rows):
                rows = split_scan(work, n, rows, mf["language"], issues)
            text, figures = reflow(
                rows,
                regions,
                entries,
                remove,
                mf["language"] == "en",
                contents,
                vocabulary,
            )
        if contents and text != "@original":
            info["kind"] = "contents"
        if text == "@original":
            info["kind"] = "plate"
            issues.append(dict(page=n, reason="whole-page"))
        elif not original:
            if m := re.search(r"^#{1,3} (.+)$", text, flags=re.MULTILINE):
                info.update(bookmark=1, title=m[1])
        if (
            "�" in text
            or "□" in text
            or any(r.get("confidence", 1) < 0.25 for r in rows)
        ):
            issues.append(dict(page=n, reason="weak-ocr"))
        if path.exists() and not figures and text != "@original" and not contents:
            issues.append(dict(page=n, reason="caption-review"))
        if n > 1 and n not in extra and not contents and info.get("bookmark") != 1:
            to_review.append(n)
        total += figures
        notes += text.count("@margin")
        s.save(work / f"edit/{n}.md", text + "\n")
        metadata["pages"][str(n)] = info
        if n % 12 == 0 or n == count:
            notify(n)
    s.save(work / "book.json", metadata)
    s.save(
        work / "qc/reread.json",
        dict(
            backend="native+vision",
            regions=issues,
            possible_joins=to_review,
            objects={"figure": total, "aside": notes},
        ),
    )
    s.save(work / "qc/variants.json", dict(regions=changes))


def attach_outline(work, src):
    original = outline(src)
    if not original:
        return
    book = s.read(work / "book.json")
    book["epub"]["outline"] = True
    for n, entries in original.items():
        book["pages"][str(n)].update(
            bookmark=entries[0][0], toc=entries[0][1], outline=entries
        )
    s.save(work / "book.json", book)
