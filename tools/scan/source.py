"""Local scan inventory, secret review and per-page raster preparation."""

import argparse
import hashlib
import json
import math
import re
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path

import pymupdf as pdf


def sha(data):
    return hashlib.sha256(data).hexdigest()


def filehash(src):
    with Path(src).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def save(p, x):
    p = Path(p)
    p.parent.mkdir(exist_ok=True, parents=True)
    temp = p.with_suffix(p.suffix + ".part")
    temp.write_text(
        json.dumps(x, ensure_ascii=False, indent=2) + "\n"
        if not isinstance(x, str)
        else x,
        encoding="utf8",
    )
    temp.replace(p)


def read(p):
    return json.loads(Path(p).read_text(encoding="utf8"))


def render(pg, raw=False):
    if raw:
        ims = pg.get_images(full=True)
        if (
            pg.rotation
            or len(ims) != 1
            or ims[0][8] != "DCTDecode"
            or pg.get_text().strip()
            or pg.get_drawings()
            or pg.first_annot
            or pg.get_links()
        ):
            raise ValueError("raw JPEG extraction requires verified full-page scans")
        bbox, transform = pg.get_image_bbox(ims[0], transform=True)
        if (
            max(abs(i - j) for i, j in zip(bbox, pg.rect)) > 1
            or transform.a < 0
            or transform.d < 0
            or transform.b != 0
            or transform.c != 0
        ):
            raise ValueError("unexpected image placement")
        return pg.parent.extract_image(ims[0][0])["image"]
    z = 2573 / max(pg.rect.width, pg.rect.height)
    return pg.get_pixmap(
        matrix=pdf.Matrix(z, z), colorspace=pdf.csRGB, alpha=False
    ).tobytes("jpeg", jpg_quality=96)


def init(src, work, lang="en", raw=False, progress=None):
    work = Path(work)
    src = Path(src)
    if lang not in ("en", "ja", "auto", "zh", "zh-Hant"):
        raise ValueError("expected en/ja/auto/zh/zh-Hant")
    work.mkdir(exist_ok=True, parents=True)
    for name in ("scans", "ocr", "clean", "draft", "replies", "edit", "qc"):
        (work / name).mkdir(exist_ok=True)
    with pdf.open(src) as doc:
        if doc.needs_pass or not len(doc):
            raise ValueError("unreadable source")
        m = {
            "count": len(doc),
            "language": lang,
            "sha256": filehash(src),
            "raw": bool(raw),
        }
        fp = work / "manifest.json"
        if fp.exists() and read(fp) != m:
            raise ValueError("different input; choose an empty workspace")
        save(fp, m)
        for n, p in enumerate(doc, 1):
            target = work / f"scans/{n}.jpg"
            b = render(p, raw)
            if target.is_file() and target.read_bytes() != b:
                raise ValueError(f"conflicting scan {n}")
            if not target.exists():
                temp = target.with_suffix(".jpg.part")
                temp.write_bytes(b)
                temp.replace(target)
            if progress:
                progress(n)
        save(
            work / "originals.json",
            {
                str(n): filehash(work / f"scans/{n}.jpg")
                for n in range(1, m["count"] + 1)
            },
        )
        return m


def risk(t):
    t = unicodedata.normalize("NFKC", t)
    compact = re.sub(r"\s+", "", t)
    if re.search(
        r"パス(?:ワード|コード)|暗証番号|ログイン|認証コード|APIキー|PIN番号|秘密鍵|合言葉|合い言葉|密码|密碼|口令",
        compact,
        re.IGNORECASE,
    ):
        return "access"
    if re.search(r"メールアドレス|電話番号|携帯番号|連絡先", compact):
        return "contact"
    for name, rx in [
        (
            "access",
            r"pass\s*(?:w[o0]rd|code)|\blog[\s-]?(?:in|on)\b|\bsign[\s-]?in\b|user\s*(?:name|id)\b|pin\s*code|access[\s-]?code|API\s*key|sk-[a-z0-9_-]{15,}|bearer\s+[a-z0-9_.-]{8,}|secret key|パスワード|暗証番号|ログイン|口令|密码|密碼|用户名",
        ),
        (
            "contact",
            r"\b[\w.\-+]+@[\w.-]+\.\w+|\b\d{3}\D{1,3}\d{3}[\s.-]\d{4}\b|\b1[3-9]\d{9}\b",
        ),
    ]:
        if re.search(rx, t, re.IGNORECASE):
            return name
    return ""


def ocr(work):
    work = Path(work).resolve()
    mf = read(work / "manifest.json")
    lang = mf["language"]
    paths = [
        str(work / f"scans/{n}.jpg")
        for n in range(1, mf["count"] + 1)
        if not (work / f"ocr/{n}.json").exists()
    ]
    if not paths:
        return
    if sys.platform != "darwin":
        raise RuntimeError(
            "local Vision requires macOS; supply local OCR JSON on other platforms"
        )
    swift = Path(__file__).with_name("vision.swift")
    with tempfile.TemporaryDirectory() as td:
        exe = Path(td) / "read"
        subprocess.run(
            [
                "swiftc",
                "-module-cache-path",
                str(Path(sys.prefix).parent / "vision-module-cache"),
                str(swift),
                "-o",
                str(exe),
            ],
            check=True,
        )
        for j in range(0, len(paths), 48):
            subprocess.run(
                [str(exe), str(work / "ocr"), lang, *paths[j : j + 48]], check=True
            )


def unrecognized_bands(scan, rows):
    """Flag ink outside OCR lines. Figures also trigger this visual-review hint."""
    if not rows:
        return []
    with pdf.open(scan) as doc:
        p = doc[0]
        z = min(1, 720 / max(p.rect.width, p.rect.height))
        pix = p.get_pixmap(matrix=pdf.Matrix(z, z), colorspace=pdf.csGRAY, alpha=False)
    w, h = pix.width, pix.height
    covered = bytearray(w * h)
    for row in rows:
        l, t, r, b = row["box"]
        x = max(int(w * l) - 3, 0)
        right = min(math.ceil(w * r) + 3, w)
        for y in range(max(int(t * h) - 3, 0), min(math.ceil(b * h) + 3, h)):
            covered[y * w + x : y * w + right] = b"\x01" * (right - x)
    dots = pix.samples.translate(bytes(int(i < 155) for i in range(256)))
    bands = []
    for y in range(2, h - 2):
        start = y * w + 2
        end = (y + 1) * w - 2
        if dots.count(1, start, end) < 3:
            continue
        free = sum(1 for j in range(start, end) if dots[j] and not covered[j])
        if free < max(3, w // 170):
            continue
        if not bands or y - bands[-1][1] > max(6, h // 36):
            bands.append([y, y, 1])
        else:
            bands[-1][1] = y
            bands[-1][2] += 1
    return [
        [round(t / h, 4), round((b + 1) / h, 4)]
        for t, b, n in bands
        if n >= max(12, h // 28)
    ]


def screen(work):
    work = Path(work)
    alerts = {}
    gaps = {}
    native = read(work / "native.json") if (work / "native.json").is_file() else {}
    plain = set(native.get("digital", [])) - set(native.get("mixed", []))
    mf = read(work / "manifest.json")
    for i in range(1, mf["count"] + 1):
        ls = read(work / f"ocr/{i}.json")
        if not isinstance(ls, list):
            raise TypeError("invalid OCR list")
        if not any(row["text"].strip() for row in ls):
            alerts.setdefault(i, []).append({"kind": "empty-ocr", "box": [0, 0, 1, 1]})
        for row in ls:
            x, y, r, b = row["box"]
            if not 0 <= x < r <= 1 or not 0 <= y < b <= 1:
                raise ValueError(f"invalid OCR region on p{i}")
            key = risk(row["text"])
            if key:
                alerts.setdefault(i, []).append({"kind": key, "box": row["box"]})
        if i not in plain and (native or mf["language"] != "en"):
            bands = unrecognized_bands(work / f"scans/{i}.jpg", ls)
            if bands:
                gaps[i] = bands
    save(work / "alerts.json", alerts)
    save(work / "qc/ocr-gaps.json", gaps)
    return alerts


def mask_rules(n, rects, local, excepted):
    for i in [*rects, *local, *excepted]:
        if type(i) != int or i < 1 or i > n:
            raise ValueError(f"invalid page {i}")
    for boxes in rects.values():
        for box in boxes:
            a, b, c, d = box
            if not (0 <= a < c <= 1 and 0 <= b < d <= 1):
                raise ValueError("normalized rectangles must be inside page")


def masked(b, boxes):
    if not boxes:
        return b
    # Flatten onto a new raster. Never place a removable mask over the original in output.
    with pdf.open("jpeg", b), pdf.open() as flat:
        im = pdf.Pixmap(b)
        w, h = im.width, im.height
        del im
        p = flat.new_page(width=w, height=h)
        p.insert_image(p.rect, stream=b)
        for a, t, c, d in boxes:
            p.draw_rect(
                pdf.Rect(a * w, t * h, c * w, d * h),
                color=None,
                fill=(0.13, 0.22, 0.25),
            )
        return p.get_pixmap(alpha=False, colorspace=pdf.csRGB).tobytes(
            "jpeg", jpg_quality=96
        )


def glossary_hash(w):
    file = Path(w) / "glossary.txt"
    return filehash(file) if file.exists() else sha(b"")


def seal(work, rects, local, excepted):
    work = Path(work)
    mf = read(work / "manifest.json")
    n = mf["count"]
    if mf["language"] in ("zh", "zh-Hant", "en"):
        local = list(range(1, n + 1))
    if any((work / "replies").glob("*.json")) or any(
        (work / "replies").glob("*.pending")
    ):
        raise ValueError(
            "existing paid batch, preserve release and use a new directory for different inputs"
        )
    orig = read(work / "originals.json")
    mask_rules(n, rects, local, excepted)
    for i, alerts in screen(work).items():
        if i in excepted or i in local:
            continue
        for alert in alerts:
            a, b, c, d = alert["box"]
            if not any(
                t <= b and d <= bot and x <= a and right >= c
                for x, t, right, bot in rects.get(i, [])
            ):
                raise ValueError(
                    f"confirm all alerts or fully cover the region on page {i}"
                )
    info = {
        "source": mf["sha256"],
        "language": mf["language"],
        "glossary_sha": glossary_hash(work),
        "pages": {},
        "send": [i for i in range(1, n + 1) if i not in local],
    }
    for i in range(1, n + 1):
        b = (work / f"scans/{i}.jpg").read_bytes()
        if sha(b) != orig[str(i)]:
            raise ValueError(f"changed image {i}")
        redactions = rects.get(i, [])
        img = masked(b, redactions)
        (work / f"clean/{i}.jpg").write_bytes(img)
        info["pages"][str(i)] = {"sha256": sha(img), "redactions": redactions}
    save(work / "release.json", info)
    return info


def checked(work, i):
    work = Path(work)
    doc = read(work / "release.json")
    if type(i) != int or i not in doc["send"]:
        raise ValueError("page not cleared for this run")
    if doc["source"] != read(work / "manifest.json")["sha256"]:
        raise ValueError("changed input")
    img = (work / f"clean/{i}.jpg").read_bytes()
    if sha(img) != doc["pages"][str(i)]["sha256"]:
        raise ValueError("changed file after review")
    return img


def preview_image(w, n, release):
    b = (w / f"clean/{n}.jpg").read_bytes()
    if sha(b) != release["pages"][str(n)]["sha256"]:
        raise ValueError(f"unverified clean image p{n}")
    return b


def proof(w, path):
    """Build a raster-only PDF for a local structure detector or human review."""
    w = Path(w)
    path = Path(path)
    info = read(w / "release.json")
    N = read(w / "manifest.json")["count"]
    with pdf.open() as doc:
        for n in range(1, N + 1):
            data = preview_image(w, n, info)
            with pdf.open("jpeg", data) as src:
                box = src[0].rect
                scale = 842 / max(box.width, box.height)
                p = doc.new_page(width=box.width * scale, height=box.height * scale)
                p.insert_image(p.rect, stream=data)
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".part.pdf")
        doc.save(temp, deflate=True)
        temp.replace(path)


def sheet(w, source, nums, path, width=360, cols=3):
    """Numbered review sheet for clean rasters, final PDFs or an existing local proof."""
    w = Path(w)
    path = Path(path)
    N = read(w / "manifest.json")["count"]
    if (
        not nums
        or min(nums) < 1
        or max(nums) > N
        or not 1 <= cols <= 8
        or not 140 <= width <= 2200
    ):
        raise ValueError("invalid sheet bounds")
    src = pdf.open(source) if source else None
    try:
        if src is not None and len(src) != N:
            raise ValueError("expected full PDF in source page order")
        info = read(w / "release.json")
        cols = min(cols, len(nums))
        h = (
            round(
                width
                * (
                    min(1.6, src[0].rect.height / src[0].rect.width)
                    if src is not None
                    else 1.42
                )
            )
            + 20
        )
        height = h * math.ceil(len(nums) / cols)
        if height * width * cols > 50000000:
            raise ValueError("use smaller batches for contact sheets")
        with pdf.open() as thumbs:
            p = thumbs.new_page(width=width * cols, height=height)
            for j, n in enumerate(nums):
                x = j % cols * width
                y = j // cols * h
                rect = pdf.Rect(x + 2, y + 18, x + width - 2, y + h - 2)
                if src is not None:
                    pg = src[n - 1]
                    z = min(rect.width / pg.rect.width, rect.height / pg.rect.height)
                    data = pg.get_pixmap(matrix=pdf.Matrix(z, z)).tobytes("png")
                else:
                    data = preview_image(w, n, info)
                p.insert_image(rect, stream=data)
                p.insert_text(
                    (x + 4, y + 13), f"PDF {n}", fontsize=12, color=(0, 0.27, 0.31)
                )
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(p.get_pixmap().tobytes("jpeg", jpg_quality=94))
    finally:
        if src is not None:
            src.close()


def main():
    a = argparse.ArgumentParser()
    a.add_argument("mode", choices=["prepare", "screen", "seal", "sheet", "proof"])
    a.add_argument("work", type=Path)
    a.add_argument("--out", type=Path)
    a.add_argument("--pages")
    a.add_argument("--render-only", action="store_true")
    a.add_argument("--cols", type=int, default=3)
    a.add_argument("--width", type=int, default=360)
    a.add_argument("--source", type=Path)
    a.add_argument(
        "--language", choices=["auto", "en", "ja", "zh", "zh-Hant"], default="auto"
    )
    a.add_argument("--policy", type=Path)
    o = a.parse_args()
    work = o.work
    if o.mode == "proof":
        proof(work, o.out or work / "qc/clean.pdf")
        return
    if o.mode == "sheet":
        if not o.pages:
            a.error("supply --pages 1,2,3")
        sheet(
            work,
            o.source,
            [int(i) for i in o.pages.split(",")],
            o.out or work / "qc/sheet.jpg",
            o.width,
            o.cols,
        )
        return
    if o.mode == "prepare":
        if not o.source:
            a.error("supply --source PDF")
        print(init(o.source, work, o.language))
        if o.render_only:
            return
    if o.mode in ("prepare", "screen"):
        ocr(work)
        print("Check alerts on pages", sorted(screen(work)))
        if gaps := read(work / "qc/ocr-gaps.json"):
            print(
                "Inspect unrecognized ink, vertical columns or illustrations on pages",
                sorted(map(int, gaps)),
            )
        return
    if not o.policy:
        a.error("supply --policy JSON")
    cfg = read(o.policy)
    if not all(x in cfg for x in ["masks", "local", "reviewed"]):
        a.error("need masks, local and reviewed")
    result = seal(
        work,
        {int(k): v for k, v in cfg["masks"].items()},
        cfg["local"],
        cfg["reviewed"],
    )
    print(
        "Online page count",
        len(result["send"]),
        "release",
        filehash(work / "release.json"),
    )


if __name__ == "__main__":
    main()
