"""Independent, local line recognition for difficult scans.

Keep Vision's geometry, spaces and punctuation. Restrict changes to small
aligned disagreements. A second reading is not ground truth.
"""

import io
import json
import re
import sys
import unicodedata
from difflib import SequenceMatcher
from functools import lru_cache
from pathlib import Path

HAN = r"\u3400-\u9fff"
LETTER = "A-Za-zÀ-ɏ"
WORD = re.compile("[" + LETTER + "]")
EQUIV = str.maketrans("。•⋯—–“”‘’", ".·…--\"\"''")


@lru_cache(maxsize=1)
def dictionary():
    try:
        return set(
            Path("/usr/share/dict/words")
            .read_text(errors="replace")
            .lower()
            .splitlines()
        )
    except OSError:
        return set()


def fix_breaks(text, alternate):
    if not re.search(r"[a-z] [a-z]", text):
        return text

    def merge(match):
        a, b = match.groups()
        joined = (a + b).lower()
        words = dictionary()
        if (
            len(joined) >= 7
            and joined in words
            and joined in alternate.lower()
            and (a.lower() not in words or b.lower() not in words)
        ):
            return a + b
        return match.group()

    return re.sub(r"\b([A-Za-z]{2,}) ([a-z]{2,})\b", merge, text)


def chars(line):
    return "".join(
        unicodedata.normalize("NFC", x.translate(EQUIV))
        if not "\uff01" <= x <= "\uff5e"
        else chr(ord(x) - 65248)
        for x in line
        if not x.isspace()
    )


def reconcile(first, second, confidence):
    if not second or not first or confidence < 0.95:
        return first
    a, b = chars(first), chars(second)
    if a == b:
        return fix_breaks(first, second)
    indices = [i for i, x in enumerate(first) if not x.isspace()] + [len(first)]
    # NFC can expand a single source character (e.g. Devanagari QA). Never
    # apply a normalized index to a different character in the manuscript.
    if len(indices) != len(a) + 1:
        return first
    if not a or len(b) < len(a) * 0.70 or len(b) > len(a) * 1.32 + 1 or len(a) > 600:
        return first
    diff = SequenceMatcher(None, a, b, autojunk=False)
    if diff.ratio() < 0.75 and not re.fullmatch(r"非?[pq]o", a):
        return first
    changes = []
    for op, i, j, k, l in diff.get_opcodes():
        if op == "equal":
            continue
        old, new = a[i:j], b[k:l]
        if max(len(old), len(new)) > 3:
            continue
        # Do not silently rewrite transcription of quantities, formulae or note numbers.
        if old == "o" and i and a[i - 1] in "pq" and new == "." and j == len(a):
            new = "。"
        elif old == "9" and new == "q" and re.search(r"[pP].*(?:或者|则|非)$", a[:i]):
            pass
        elif any(x.isnumeric() for x in old + new):
            continue
        elif new == "--" and old in ("-", "一-", "-一", "一"):
            new = "——"
        elif old == "一" and new == "-" and i == 0 and re.search(r"[·•]", first):
            new = "—"
        elif new == "·" and old == "":
            continue
        elif new and re.fullmatch("[" + HAN + "]{1,2}", new):
            if not old and confidence < 0.975 and new != "为":
                continue
            if old and not re.fullmatch("[" + HAN + "]{1,2}", old):
                continue
            if old and confidence < 0.964:
                continue
        elif new and all(WORD.fullmatch(x) for x in new + old):
            if confidence < 0.974 or not old or len(a) < 8:
                continue
        else:
            continue
        start = indices[i]
        end = indices[j - 1] + 1 if j > i else start
        if " " not in first[start:end]:
            changes.append((start, end, new))
    for start, end, new in reversed(changes):
        first = first[:start] + new + first[end:]
    return fix_breaks(first, second)


def correct(rows, pairs):
    if len(rows) != len(pairs):
        return rows, 0
    lines = []
    n = 0
    for i, (row, (alt, conf)) in enumerate(zip(rows, pairs)):
        orig = row["text"]
        text = reconcile(orig, alt, conf)
        # One-letter premises have low OCR confidence. Only restore the full
        # stop if a second reading and both neighbouring formula lines agree.
        if (
            0 < i < len(rows) - 1
            and re.fullmatch(r"[PpQq]o", orig)
            and conf >= 0.7
            and alt == orig[0].lower() + "。"
            and re.search(r"(如果|或者)p[，,](则|或者)[q9]", rows[i - 1]["text"])
            and re.match(r"所以[，,]非?[pq]", rows[i + 1]["text"])
        ):
            text = alt
        if text != orig:
            n += 1
        lines.append(dict(row, text=text))
    return lines, n


def recognizer(weights):
    from mineru.model.ocr.pp_ocr_v6_onnx import TextRecognizerONNX

    return TextRecognizerONNX(
        str(weights / "ch_PP-OCRv6_small_rec_infer.onnx"),
        str(weights / "ch_PP-OCRv6_small_rec_inference.yml"),
        rec_batch_num=6,
        intra_op_num_threads=3,
    )


def read_image(model, image, rows):
    import numpy as np
    from PIL import Image

    rec = []
    with Image.open(image) as im:
        im = im.convert("RGB")
        for begin in range(0, len(rows), 36):
            inputs = []
            for r in rows[begin : begin + 36]:
                x, y, a, b = r["box"]
                padx = min(0.004, (b - y) * 0.3)
                pady = min(0.0025, (b - y) * 0.135)
                region = im.crop(
                    (
                        (x - padx) * im.width,
                        (y - pady) * im.height,
                        (a + padx) * im.width,
                        (b + pady) * im.height,
                    )
                )
                inputs.append(np.asarray(region))
            result, _ = model(inputs)
            rec.extend(result)
    return rec


def live(model, stream, output):
    # Length-prefixed pages. Both the caption boxes and the image stay in memory.
    while len(header := stream.read(4)) == 4:
        length = int.from_bytes(header, "big")
        if not 0 < length <= 40_000_000:
            return
        data = stream.read(length)
        if len(data) != length:
            return
        try:
            line, image = data.split(b"\n", 1)
            rows = json.loads(line)
            if not isinstance(rows, list) or not 1 <= len(rows) <= 12:
                raise ValueError("Invalid captions")
            pairs = read_image(model, io.BytesIO(image), rows)
            result = correct(rows, pairs)[0]
        except Exception:
            result = None
        print(json.dumps(result, ensure_ascii=False), file=output, flush=True)


def run(weights, work, nums):
    model = recognizer(weights)
    (work / "second").mkdir(exist_ok=True)
    for n in nums:
        dest = work / f"second/{n}.json"
        rows = json.loads((work / f"ocr/{n}.json").read_text())
        rec = read_image(model, work / f"scans/{n}.jpg", rows)
        tmp = dest.with_suffix(".tmp")
        tmp.write_text(json.dumps(rec, ensure_ascii=False))
        tmp.replace(dest)
        print(n, flush=True)


if __name__ == "__main__":
    if sys.argv[1] == "--live":
        live(recognizer(Path(sys.argv[2])), sys.stdin.buffer, sys.stdout)
    else:
        run(Path(sys.argv[1]), Path(sys.argv[2]), json.load(sys.stdin))
