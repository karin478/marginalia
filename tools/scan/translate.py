"""Opt-in en -> zh-Hans. Only the private interpreter loads the local model."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys
import unicodedata

NUMBER = re.compile(r"[-+]?\d+(?:[.,]\d+)*%?")
TEXT = re.compile(r"[A-Za-z]{2}")
HAN = re.compile(r"[\u3400-\u9fff]")
NOTATION = re.compile(r"[⁰¹²³\u2074-\u209f\u0370-\u03ff\u2200-\u22ff±×÷≠≤≥°µ]")
STYLE = re.compile(
    r"^(#{1,3} |@legend |@detail |@literal |@margin |@margin-json |(?:\d+[.)]|\([a-zA-Z0-9]+\)|[-•])\s+)"
)
ABBR = re.compile(
    r"(?i)(?:\b(?:dr|mrs?|ms|fig|eq|sec|no|prof|vs|etc|inc|st)|\b(?:[a-z]\.)+[a-z])\.$"
)


def sentences(text):
    result = []
    start = 0
    for marker in re.finditer(r"(?<=[.?!])\s+", text):
        unit = text[start : marker.start()]
        if ABBR.search(unit) or re.search(r"\b[A-Z]\.$", unit):
            continue
        result.append(unit)
        start = marker.end()
    if text[start:].strip():
        result.append(text[start:].strip())
    return result


def numbers(t):
    return NUMBER.findall(unicodedata.normalize("NFKC", t).replace("−", "-"))


def acceptable(src, dst):
    return (
        isinstance(dst, str)
        and bool(HAN.search(dst))
        and numbers(src) == numbers(dst)
        and NOTATION.findall(src) == NOTATION.findall(dst)
        and "▁" not in dst
        and not re.search(r"[\x00-\x1f$<>\x60\\]|^\s*[@#|]|\*\*|^图中[：:]|�", dst)
        and not re.search(r"(.{3,15})\1{3,}", dst)
        and len(dst) <= max(40, len(src) * 3)
        and len(dst) >= len(src) / 10
    )


def detokenize(pieces):
    # The bilingual target vocabulary is larger than the source SentencePiece model.
    # Decode the target pieces directly, preserving word spaces in names and units.
    text = "".join(pieces).replace("▁", " ").strip()
    text = re.sub(r"(?<=[\u3400-\u9fff]) +(?=[\u3400-\u9fff])", "", text)
    text = re.sub(r"(?<=[\u3400-\u9fff]) *, *(?=[\u3400-\u9fff])", "，", text)
    return re.sub(r"(?<=[\u3400-\u9fff]) *\.$", "。", text)


def choose(source, hypotheses):
    for pieces in hypotheses:
        if len(pieces) >= 320:
            continue
        text = detokenize(pieces)
        if acceptable(source, text):
            return text
    return None


def page(draft, model):
    """Preserve trusted layout instructions. An unsafe or changed number keeps its English block."""
    lines = draft.splitlines(keepends=True)
    chunks = []
    for i, line in enumerate(lines):
        body = line.strip()
        m = STYLE.match(body)
        prefix = m[1] if m else ""
        if not prefix and body.startswith(("@", "#")):
            continue
        src = body[len(prefix) :]
        if prefix in ("@literal ", "@margin-json "):
            src = json.loads(src)
        if not TEXT.search(src):
            continue
        chunks.append((i, prefix, src))
    if not chunks:
        return draft, 0
    answers = model([src for _, _, src in chunks])
    if not isinstance(answers, list) or len(answers) != len(chunks):
        raise ValueError("incomplete translation")
    retained = 0
    for (i, prefix, src), dst in zip(chunks, answers, strict=True):
        if not acceptable(src, dst):
            retained += 1
            continue
        text = dst.strip()
        if prefix in ("@literal ", "@margin-json "):
            text = json.dumps(text, ensure_ascii=False)
        lines[i] = prefix + text + ("\n" if lines[i].endswith("\n") else "")
    return "".join(lines), retained


def translate_outline(entry, model):
    outline = entry.get("outline", [])
    labels = list(dict.fromkeys(label for _, label in outline if TEXT.search(label)))
    if not labels:
        return 0
    answers = model(labels)
    if not isinstance(answers, list) or len(answers) != len(labels):
        raise ValueError("incomplete outline")
    translated = {
        k: v.strip() for k, v in zip(labels, answers, strict=True) if acceptable(k, v)
    }
    entry["outline"] = [[i, translated.get(label, label)] for i, label in outline]
    entry["toc"] = entry["outline"][0][1]
    return len(labels) - len(translated)


def translate_book(work, book, count, notify):
    base = Path(os.environ["SCAN_BOOK_HOME"]) / "en-zh"
    command = [
        str(base / ".venv/bin/python"),
        "-I",
        "-B",
        "-u",
        str(Path(__file__).resolve()),
    ]
    retained = {}
    translated = False
    with subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf8",
    ) as proc:

        def model(lines):
            proc.stdin.write(json.dumps(lines, ensure_ascii=False) + "\n")
            proc.stdin.flush()
            return json.loads(proc.stdout.readline())

        for n in range(1, count + 1):
            path = work / f"edit/{n}.md"
            original = path.read_text(encoding="utf8")
            result, missed = page(original, model)
            missed += translate_outline(book["pages"][str(n)], model)
            if missed:
                retained[n] = missed
            if result != original:
                translated = True
                path.write_text(result, encoding="utf8")
            entry = book["pages"][str(n)]
            title = re.search(r"^#{1,3} (.+)$", result, flags=re.M)
            entry["title"] = title[1] if title else f"第 {n} 页"
            notify(n)
        proc.stdin.close()
        if proc.wait() != 0:
            raise ValueError("translator stopped")
    book["epub"]["language"] = "zh-Hans"
    book["edition"] = "英译中 · 本机机翻稿 · 图表及未核实的段落保留原文"
    return translated, retained


def serve():
    import ctranslate2
    import sentencepiece

    pack = Path(os.environ["SCAN_BOOK_HOME"]) / "en-zh/translate-en_zh-1_9"
    tokenizer = sentencepiece.SentencePieceProcessor(
        model_file=str(pack / "sentencepiece.model")
    )
    engine = ctranslate2.Translator(
        str(pack / "model"), device="cpu", intra_threads=3, inter_threads=1
    )
    for record in sys.stdin:
        texts = json.loads(record)
        parts = []
        positions = []
        results = [""] * len(texts)
        rejected = set()
        for index, text in enumerate(texts):
            for part in sentences(text):
                tokens = tokenizer.encode(part, out_type=str)
                if len(tokens) > 200:
                    # Never let the backend silently truncate a long sentence.
                    rejected.add(index)
                    continue
                if not tokens:
                    continue
                parts.append(tokens)
                positions.append((index, part))
        if parts:
            responses = engine.translate_batch(
                parts,
                beam_size=4,
                num_hypotheses=4,
                max_batch_size=16,
                max_input_length=0,
                max_decoding_length=320,
                disable_unk=True,
            )
            for (index, src), r in zip(positions, responses, strict=True):
                target = choose(src, r.hypotheses)
                if target is None:
                    rejected.add(index)
                else:
                    results[index] += target
        print(
            json.dumps(
                [None if i in rejected else x for i, x in enumerate(results)],
                ensure_ascii=False,
            ),
            flush=True,
        )


if __name__ == "__main__":
    serve()
