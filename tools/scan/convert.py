"""Offline OCR worker. Input and output names belong to a private job folder."""

import errno
import json
import os
from pathlib import Path
import re
import shutil
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # Use only the signed app's tools when started with -I.
import source as s
import chinese as zh
import epub
import flow
import pymupdf as pdf


def options(data):
    if (
        not isinstance(data, dict)
        or data.get("profile", "smart") not in ("smart", "proof", "detailed")
        or set(data) - {"target", "profile"}
        != {"language", "paired", "source", "title", "author"}
        or data["language"] not in ("zh", "zh-Hant", "en")
        or (
            "target" in data
            and (data["language"] != "en" or data["target"] != "zh-Hans")
        )
        or type(data["paired"]) is not bool
        or not re.fullmatch("[a-f0-9]{64}", data["source"])
        or not all(
            isinstance(data[k], str) and len(data[k]) <= 4096
            for k in ("title", "author")
        )
    ):
        raise ValueError("invalid job")
    return data


def summary(count, variants, marks, alerts):
    # Priority is useful on long books. An OCR disagreement is not a confirmed error.
    first = [
        a["page"]
        for a in variants
        if a["reason"] in ("possible-formula", "numeric", "alignment")
    ]
    important = [
        a["page"]
        for a in marks
        if a["reason"]
        in {
            "whole-page",
            "unrecognized-block",
            "math-unverified",
            "no-layout-block",
            "different-decimal",
            "replacement-character",
            "weak-ocr",
            "caption-review",
            "interior-margin",
        }
    ]
    rest = [a["page"] for a in variants] + [
        a["page"] for a in marks if a["reason"] == "different-text"
    ]
    private = {
        int(k) for k, v in alerts.items() if any(a["kind"] != "empty-ocr" for a in v)
    }
    private.update(a["page"] for a in marks if a["reason"] == "privacy-review")
    return dict(
        pages=count,
        variants=len(variants),
        plates=sum(a["reason"] == "whole-page" for a in marks),
        review=list(dict.fromkeys(first + important + rest)),
        alerts=sorted(private),
    )


def joinable(left, right, ocr_left, ocr_right):
    # Never join across headings, digits, markup or a disputed character.
    if not re.match(r"^[\u3400-\u9fff]", left) or not re.match(
        r"^[\u3400-\u9fff]", right
    ):
        return False
    if not re.search(r"[\u3400-\u9fff，、]$", left):
        return False
    a, b = zh.han(left)[-12:], zh.han(right)[:12]
    return (
        len(a) >= 8 and len(b) >= 4 and a in zh.han(ocr_left) and b in zh.han(ocr_right)
    )


def improve(work, book, qc):
    joins = []
    for n in qc["possible_joins"]:
        if book["pages"][str(n)].get("bookmark") == 1:
            continue
        a, b = [epub.content(work, j, book) for j in (n - 1, n)]
        if not len(a) or not len(b):
            continue
        count = epub.footnote_count(a) if book["epub"].get("link_footnotes") else 0
        if (
            book["epub"].get("link_footnotes")
            and not count
            and any(
                el.tag == "p" and (el.text or "").startswith(tuple(epub.CIRCLED))
                for el in a
            )
        ):
            # An ambiguous final block could be a continuation of a footnote.
            continue
        last = a[-1 - count]
        if any(el.tag != "p" or el.attrib or len(el) for el in (last, b[0])):
            continue
        text = [
            "".join(row["text"] for row in s.read(work / f"ocr/{k}.json"))
            for k in (n - 1, n)
        ]
        tail = last.text or ""
        if count:
            tail = tail.rstrip(epub.CIRCLED)
        if joinable(tail, b[0].text or "", *text):
            joins.append(n)
    book["epub"]["join_previous"] = joins
    if book["pages"]["1"]["kind"] == "plate":
        book["epub"]["use_first_scan"] = True
    s.save(work / "book.json", book)


def recognize(work, language, count, notify):
    # Both profiles use the same local Vision backend. Reuse its atomic
    # results and isolate failed pages on retries in detailed mode too.
    return flow.recognize(work, language, count, notify)


def write_edition(root, paired, provenance=None):
    return epub.build(
        root / "work",
        root / "reading.epub",
        paired=paired,
        provenance=provenance,
        bilevel_pdf=root / "source.pdf" if paired else None,
    )


def convert():
    root = Path.cwd()
    work = root / "work"
    src = root / "source.pdf"
    code = 10
    try:
        opts = options(json.load(sys.stdin))
        with pdf.open(src) as doc:
            count = doc.page_count
            if not doc.is_pdf or doc.needs_pass or not 1 <= count <= 10000:
                return code

        def send(phase, n=0):
            print(json.dumps(dict(phase=phase, total=count, done=n)), flush=True)

        send("prepare")

        def rendered(n):
            if n == count or n % 4 == 0:
                send("prepare", n)
                if shutil.disk_usage(root).free < 256 * 1024 * 1024:
                    raise OSError(errno.ENOSPC, "disk space")

        smart = opts.get("profile", "smart") != "detailed"
        if smart:
            mf = flow.prepare(src, work, opts["language"], opts["paired"], rendered)
        else:
            mf = s.init(src, work, opts["language"], progress=rendered)
        if mf["sha256"] != opts["source"]:
            return code
        code = 11
        send("vision")
        (flow.recognize if smart else recognize)(
            work, mf["language"], count, lambda n: send("vision", n)
        )
        release = s.seal(work, {}, [], [])
        if release["send"] != []:
            raise ValueError("not local")
        code = 12
        send("layout")
        if smart:
            flow.detect(work, count, lambda n: send("layout", n))
        else:
            zh.layout(work, batch_size=48, progress=lambda n: send("layout", n))
        if opts.get("profile") == "proof":
            code = 18
            send("proof")
            flow.second_read(work, count, lambda n: send("proof", n))
        code = 13
        send("compare")
        if not smart:
            zh.collate(work)
        title = zh.clean_line(opts["title"]) or "扫描书"
        if opts.get("target"):
            title += " · 中译稿"
        if opts["language"] == "en" and not opts.get("target"):
            if not opts["paired"]:
                title += " · English"
        elif not opts["paired"]:
            title += " · 校读版" if opts.get("profile") == "proof" else " · 通读版"
        if smart:
            flow.make(
                work,
                src,
                title,
                zh.clean_line(opts["author"]),
                lambda n: send("compare", n),
            )
        else:
            # Only these page files in the private job folder are generated
            # by our worker. Keep the validated layout, images and OCR layers.
            (work / "book.json").unlink(missing_ok=True)
            for i in range(1, count + 1):
                (work / f"edit/{i}.md").unlink(missing_ok=True)
            zh.make(
                work,
                title,
                zh.clean_line(opts["author"]),
                math_mode="block",
                prose=True,
            )
            flow.attach_outline(work, src)
        qc = s.read(work / "qc/reread.json")
        book = s.read(work / "book.json")
        improve(work, book, qc)
        report = summary(
            count,
            s.read(work / "qc/variants.json")["regions"],
            qc["regions"],
            s.read(work / "alerts.json"),
        )
        if opts.get("target"):
            code = 16
            from translate import translate_book

            send("translate")
            translated, retained = translate_book(
                work, book, count, lambda n: send("translate", n)
            )
            if not translated:
                return 17
            report["retained"] = sum(retained.values())
            report["review"] = list(dict.fromkeys([*retained, *report["review"]]))
            s.save(work / "book.json", book)
        send("epub")
        code = 14
        # No title, path, text or notes in the portable association record.
        edition = {k: v for k, v in opts.items() if k not in ("title", "author")}
        edition.setdefault("profile", "smart")
        status = write_edition(root, opts["paired"], {**edition, **report})
        if status["pages"] != count or status["originals"] != (
            count if opts["paired"] else 0
        ):
            return code
        s.save(root / "summary.json", report)
        send("epub", count)
        return 0
    except OSError as exc:
        return 15 if exc.errno == errno.ENOSPC else code
    except Exception:
        # Raw OCR and filenames must not be included in diagnostics.
        return code


if __name__ == "__main__":
    os.umask(0o077)
    sys.exit(convert())
