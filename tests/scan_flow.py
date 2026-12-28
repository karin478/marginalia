import io
import json
import sys
import tempfile
import unittest
import zipfile
from contextlib import chdir
from pathlib import Path
from unittest.mock import patch
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools/scan"))
import chinese
import convert
import epub
import source
from pymupdf import open as document


def row(x, y, end, text, h=0.018):
    return dict(text=text, box=[x, y, end, y + h], confidence=1.0)


class Flow(unittest.TestCase):
    def test_live_proof_uses_checked_frames_and_keeps_positions(self):
        import proof

        rows = [row(0.1, 0.2, 0.35, "港口灯塔")]
        blob = json.dumps(rows).encode() + b"\nPNG"
        request = len(blob).to_bytes(4, "big") + blob
        output = io.StringIO()
        # A malformed frame should not eat the next page.
        with patch.object(proof, "read_image", return_value=[("港口的灯塔", 0.999)]) as read:
            proof.live(object(), io.BytesIO(b"\x00\x00\x00\x01!" + request), output)
        first, second = map(json.loads, output.getvalue().splitlines())
        self.assertIsNone(first)
        self.assertEqual(second, [dict(rows[0], text="港口的灯塔")])
        self.assertEqual(read.call_count, 1)
        self.assertEqual(read.call_args.args[1].getvalue(), b"PNG")

    def test_sparse_scans_are_selectively_checked_without_a_second_pass_on_prose(self):
        import flow

        uncertain = dict(row(0.1, 0.1, 0.5, "港口灯塔"), confidence=0.5)
        clear = dict(uncertain, confidence=1.0)
        rows = [[clear], [uncertain], [uncertain] * 24, [], [uncertain]]
        with tempfile.TemporaryDirectory() as directory:
            work = Path(directory)
            (work / "second").mkdir()
            (work / "second/5.json").write_text("[]")
            with patch.object(flow, "second_read") as second:
                flow.verify_captions(work, rows, "en")
                second.assert_not_called()
                flow.verify_captions(work, rows, "zh")
                self.assertEqual(second.call_count, 1)
                self.assertEqual(second.call_args.kwargs["only"], [2])
            with patch.object(flow, "second_read", side_effect=RuntimeError):
                flow.verify_captions(work, rows, "zh")
                self.assertEqual(rows[1][0]["text"], "港口灯塔")

    def run_job(self, paired=False, profile="smart"):
        job = dict(
            source=source.filehash(Path("source.pdf")),
            title="Field Guide",
            author="Editorial Board",
            language="en",
            profile=profile,
            paired=paired,
        )
        with patch.object(convert.sys, "stdin", io.StringIO(json.dumps(job))):
            self.assertEqual(convert.convert(), 0)

    def test_footnotes_stay_out_of_a_sentence_crossing_the_page_and_both_links_resolve(
        self,
    ):
        import flow

        left = "我们沿着河岸①往北走时，听到远处传来一阵悠扬的"
        right = "钟声。河面上漂着一叶小舟。"
        note = "① 这里说的是旧堤 & 灯塔。"
        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            with document() as doc:
                for n in range(2):
                    pg = doc.new_page()
                    pg.insert_text((32, 56), "A new page")
                doc.save("source.pdf")
            pages = [
                [row(0.12, 0.2, 0.91, left), row(0.12, 0.92, 0.78, note)],
                [row(0.12, 0.12, 0.87, right)],
            ]
            job = dict(
                source=source.filehash(Path("source.pdf")),
                title="河岸",
                author="作者",
                language="zh",
                profile="smart",
                paired=False,
            )
            with (
                patch.object(flow, "native", side_effect=pages),
                patch.object(convert.sys, "stdin", io.StringIO(json.dumps(job))),
            ):
                self.assertEqual(convert.convert(), 0)
            self.assertEqual(epub.check(Path("reading.epub"))["pages"], 2)
            with zipfile.ZipFile("reading.epub") as z:
                tree = ET.fromstring(z.read("EPUB/c0001.xhtml"))
            reference = tree.find(".//{*}a[@role='doc-noteref']")
            self.assertIsNotNone(reference)
            foot = tree.find(".//{*}aside[@role='doc-footnote']")
            self.assertIsNotNone(foot)
            self.assertEqual(reference.get("href"), "#" + foot.get("id"))
            self.assertEqual(
                foot.find(".//{*}a").get("href"), "#" + reference.get("id")
            )
            self.assertEqual("".join(foot.itertext()), note)
            self.assertTrue(
                any(
                    "".join(p.itertext()) == left + right
                    for p in tree.findall(".//{*}p")
                )
            )
            self.assertIsNotNone(tree.find(".//{*}p/{*}span[@id='p0002']"))

    def test_unambiguous_circled_footnotes_only(self):
        multi = epub.tree(
            "<h2>标题①</h2><p>下文②。</p><p>① 译者的第一条解释。</p><p>② 第二条注解。</p>"
        )
        self.assertEqual(epub.footnote_count(multi), 2)
        entries = epub.detach_notes(multi, 13)
        self.assertEqual(len(entries), 2)
        self.assertEqual(len(multi), 2)
        self.assertEqual("".join(multi.itertext()), "标题①下文②。")
        self.assertEqual(len(set(n.get("id") for n in entries)), 2)
        for markup in [
            "<p>清单</p><p>① 第一件事。</p><p>② 第二件事。</p>",
            "<p>没有脚注时①</p><p>正文照常。</p>",
            "<p>不一致①</p><p>② 只有第二条。</p>",
            "<p>多次出现①又一次①</p><p>① 一条说明。</p>",
            "<p>字①与题②</p><p>① 多条混在一起。② 无法辨认。</p>",
            "<p>正文①</p><p>①</p>",
            "<p>正文①</p><aside>① 这是边注。</aside>",
            "<p>正文①</p><p>① 正常段落中间。</p><p>下一段</p>",
            "<p><a href='#example'>原有链接①</a></p><p>① 需要人工检查。</p>",
        ]:
            page = epub.tree(markup)
            self.assertEqual(epub.footnote_count(page), 0, markup)
            before = epub.raw(page)
            self.assertEqual(epub.detach_notes(page, 3), [])
            self.assertEqual(epub.raw(page), before)

    def test_circled_reference_in_bullets_or_margin_preserves_surrounding_markup(self):
        for markup, tag in [
            ('<p class="q"><b>•</b>这是第一条正文①吗？</p>', "b"),
            ('<aside class="sidenote"><p>边栏的补充内容①</p></aside>', "aside"),
        ]:
            page = epub.tree(markup + "<p>① 译者的脚注。</p>")
            text = "".join(page.itertext())
            notes = epub.detach_notes(page, 3)
            self.assertEqual(len(notes), 1)
            page.extend(notes)
            self.assertIsNotNone(page.find(".//" + tag))
            self.assertIsNotNone(page.find(".//a[@role='doc-noteref']"))
            self.assertEqual("".join(page.itertext()), text)

    def test_margin_reaches_beyond_main_column_but_not_to_footer(self):
        import flow

        for rail, main in [((0.8, 0.955), (0.05, 0.78)), ((0.05, 0.20), (0.22, 0.96))]:
            lines = [
                row(main[0], 0.72 + i * 0.022, main[1], "图书正文一行", 0.016)
                for i in range(5)
            ]
            lines += [
                row(
                    rail[0],
                    0.765 + i * 0.021,
                    rail[1],
                    "完整边栏第" + str(i) + "行",
                    0.015,
                )
                for i in range(6)
            ]
            lines += [row(rail[0], 0.95, rail[1], "页脚", 0.017)]
            notes = [
                r["text"] for lines, side in flow.columns(lines) if side for r in lines
            ]
            self.assertIn("完整边栏第5行", notes)
            self.assertNotIn("页脚", notes)

    def test_two_columns_with_a_single_mildly_taller_merged_scan_row(self):
        import flow

        lines = []
        for i in range(9):
            y = 0.2 + i * 0.022
            if i == 4:
                lines.append(
                    row(0.105, y, 0.85, "测试正文第一列尾巴。第二列开头", 0.022)
                )
            else:
                lines += [
                    row(0.1, y, 0.493, "第一列多行正文" + str(i), 0.015),
                    row(0.523, y, 0.92, "第二列" + str(i), 0.015),
                ]
        self.assertEqual([i for i, x in flow.crossings(lines)], [8])
        lines[8] = row(0.12, 0.29, 0.86, "真正跨栏的大标题文字", 0.033)
        self.assertEqual(flow.crossings(lines), [])

    def test_normal_layout_keeps_circled_footnotes_separate_and_hanging_lines_together(
        self,
    ):
        import flow

        lines = [
            row(0.11, 0.12, 0.92, "这里介绍海龙①和船舶②的特点"),
            row(0.11, 0.81, 0.92, "① 这条脚注一直延伸至整行末尾"),
            row(0.15, 0.834, 0.92, "并在这里形成悬挂缩进的第二行。"),
            row(0.11, 0.858, 0.92, "② 第二条脚注与上条在同一页。"),
        ]
        text = [v for _, v in flow.paragraphs(lines, False, [], False)]
        self.assertEqual(len(text), 3, text)
        self.assertEqual(
            text[1], "① 这条脚注一直延伸至整行末尾并在这里形成悬挂缩进的第二行。"
        )
        self.assertTrue(text[2].startswith("②"))
        self.assertEqual(
            epub.footnote_count(epub.tree("".join(f"<p>{t}</p>" for t in text))), 2
        )

    def test_hanging_note_must_not_join_next_page_but_final_body_reference_can(self):
        left = "看守人手里的满是划痕的提灯"
        right = "发出了浅蓝色的光。"
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "edit").mkdir()
            (root / "ocr").mkdir()
            book = {
                "pages": {"1": {"kind": "reading"}, "2": {"kind": "reading"}},
                "epub": {"link_footnotes": True},
            }
            for i, text in [(1, left), (2, right)]:
                (root / f"ocr/{i}.json").write_text(json.dumps([{"text": text}]))
                (root / f"edit/{i}.md").write_text(text)
            for original, want in [
                (left + "①\n\n① 指的是渡口的航灯。", [2]),
                ("别的内容①\n\n① 航灯指的是\n\n" + left, []),
            ]:
                (root / "edit/1.md").write_text(original)
                convert.improve(root, book, {"possible_joins": [2]})
                self.assertEqual(book["epub"]["join_previous"], want)

    def test_short_indented_signature_is_still_on_the_same_margin(self):
        import flow

        rows = [row(0.05, 0.70 + i * 0.022, 0.76, "正文章节", 0.017) for i in range(5)]
        rows += [
            row(0.8, 0.765 + i * 0.022, 0.96, "注释完整内容", 0.016) for i in range(3)
        ]
        rows += [
            row(0.837, 0.831, 0.96, "缩进的这行", 0.015),
            row(0.89, 0.853, 0.96, "——作者", 0.015),
            row(0.80, 0.957, 0.92, "页脚", 0.017),
        ]
        notes = [
            r["text"] for values, side in flow.columns(rows) if side for r in values
        ]
        self.assertIn("缩进的这行", notes)
        self.assertIn("——作者", notes)
        self.assertNotIn("页脚", notes)

    def test_cross_column_break_uses_original_offsets_after_normalization(self):
        import flow

        # A single Devanagari QA expands into two codepoints under NFC.
        text = "注क़释正文。右栏"
        pieces = flow.divide(row(0.10, 0.12, 0.94, text), 0.51, "注क़释正文。", "右栏")
        self.assertEqual([v["text"] for v in pieces], ["注क़释正文。", "右栏"])
        self.assertIsNone(flow.divide(row(0.10, 0.12, 0.94, "क़字"), 0.51, "क", "़字"))
        self.assertEqual(
            flow.divide(row(0.1, 0.12, 0.94, "标题…正文"), 0.5, "标题…", "正文")[1][
                "text"
            ],
            "正文",
        )

    def test_expanding_code_points_never_move_an_ocr_replacement_to_other_characters(
        self,
    ):
        import proof

        # The alternate reading changes a Chinese character, not the dot at the end.
        original = "क़小船划过了旧大侨。"
        result = proof.reconcile(original, "क़小船划过了旧大桥。", 0.999)
        self.assertIn(result, [original, original.replace("侨", "桥")])
        self.assertEqual(
            proof.reconcile("क़क़一处古老的桥", "क़क़一处古老的侨", 0.999), "क़क़一处古老的桥"
        )

    def test_scanned_bilevel_pixels_match_smart_paired(self):
        import flow

        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            with document() as doc:
                pg = doc.new_page(width=320, height=480)
                png = epub.one_bit(
                    640, 960, (b"\xff" * 210 + b"\x00" * 120 + b"\xff" * 310) * 960
                )
                x = pg.insert_image(pg.rect, stream=png)
                # Re-encode the single-channel sample as a true one-bit device-gray stream.
                doc.update_stream(x, (b"\xff" * 20 + b"\x00" * 40 + b"\xff" * 20) * 960)
                doc.xref_set_key(x, "BitsPerComponent", "1")
                doc.xref_set_key(x, "ColorSpace", "/DeviceGray")
                doc.save("source.pdf")
            with document("source.pdf") as doc:
                self.assertEqual(
                    doc[0].get_images(full=True)[0][4:6], (1, "DeviceGray")
                )

            def local(work, *args):
                source.save(work / "ocr/1.json", [row(0.1, 0.2, 0.8, "Sail away.")])

            with (
                patch.object(flow, "recognize", side_effect=local),
                patch.object(flow, "detect"),
            ):
                self.run_job(paired=True)
            self.assertEqual(epub.check(Path("reading.epub"))["originals"], 1)
            with zipfile.ZipFile("reading.epub") as z:
                self.assertIn("EPUB/images/src0001.png", z.namelist())

    def test_multicolumn_above_and_below_spanning_paragraphs(self):
        import flow

        rows = [
            row(0.1, y, 0.91, t)
            for y, t in (
                (0.09, "First title."),
                (0.13, "First preface."),
                (0.16, "First chapter."),
                (0.52, "Full width aside."),
                (0.89, "End."),
            )
        ]
        expected = ["First title.", "First preface.", "First chapter."]
        for top, p in [(0.23, "A"), (0.58, "B")]:
            for x, label in [(0.54, "east"), (0.1, "west")]:
                rows.extend(
                    row(x, top + i * 0.04, x + 0.36, p + label + str(i))
                    for i in range(4)
                )
            expected.extend(
                p + label + str(i) for label in ["west", "east"] for i in range(4)
            )
            expected.append("Full width aside." if p == "A" else "End.")
        text = flow.reflow(rows, [], [], set(), True)[0]
        self.assertEqual(
            [text.index(w) for w in expected],
            sorted(text.index(w) for w in expected),
            text,
        )

    def test_noisy_gutter_and_heading_beside_following_body(self):
        import flow

        lines = (
            [row(0.35, 0.07, 0.63, "Biographical note")]
            + [
                v
                for i in range(10)
                for v in (
                    row(
                        0.09,
                        0.13 + 0.022 * i,
                        0.514 if i % 2 else 0.482,
                        "Left" + str(i),
                    ),
                    row(
                        0.502 if i == 3 else 0.53,
                        0.132 + 0.022 * i,
                        0.92,
                        "Right" + str(i),
                    ),
                )
            ]
            + [
                row(0.04, 0.44, 0.28, "Next heading"),
                row(0.04, 0.47, 0.77, "More of the text."),
                row(0.04, 0.5, 0.75, "Follow the lines."),
                row(0.04, 0.53, 0.74, "Last line."),
            ]
        )
        text = flow.reflow(lines, [], [], set(), True)[0]
        self.assertLess(text.index("Left9"), text.index("Right0"), text)
        self.assertLess(text.index("Right9"), text.index("Next heading"), text)

    def test_margin_and_two_columns_on_same_page(self):
        import flow

        rows = [row(0.06, 0.08 + 0.025 * i, 0.77, "Body" + str(i)) for i in range(3)]
        rows += [
            row(0.81, 0.08, 0.96, "Side note"),
            row(0.3, 0.23, 0.7, "An inset caption"),
        ]
        for x, t in ((0.1, "Left"), (0.53, "Right")):
            rows += [row(x, 0.3 + 0.03 * i, x + 0.38, t + str(i)) for i in range(3)]
        text = flow.reflow(rows, [], [], set(), True)[0]
        self.assertIn("@margin Side note", text)
        self.assertLess(text.index("Left2"), text.index("Right0"), text)

    def test_recheck_only_local_rows_which_cross_a_sustained_gutter(self):
        import flow

        lines = [row(0.1, 0.05, 0.91, "A full chapter heading.")]
        for i in range(8):
            y = 0.15 + 0.024 * i
            if i == 4:
                lines.append(row(0.1, y, 0.74, "海上的灯塔照亮夜色。船靠岸。"))
                continue
            lines.extend(
                [row(0.1, y, 0.5, "左边" + str(i)), row(0.53, y, 0.92, "右边" + str(i))]
            )
        hits = flow.crossings(lines)
        self.assertEqual(len(hits), 1)
        i, x = hits[0]
        self.assertAlmostEqual(x, 0.515, places=2)
        pieces = flow.divide(lines[i], x, "海上的灯塔照亮夜色。", "船靠岸。")
        self.assertEqual(pieces[1]["text"], "船靠岸。")
        self.assertEqual("".join(p["text"] for p in pieces), lines[i]["text"])
        self.assertIsNone(flow.divide(lines[i], x, "完全不相符", "结束"))
        text = flow.reflow(lines[:i] + pieces + lines[i + 1 :], [], [], set(), False)[0]
        self.assertLess(text.index("左边7"), text.index("右边0"), text)
        self.assertLess(text.index("右边3"), text.index("船靠岸"), text)
        self.assertLess(text.index("船靠岸"), text.index("右边5"), text)

    def test_short_final_line_belongs_to_second_column_not_margin_or_heading(self):
        import flow

        page = [row(0.25, 0.05, 0.64, "A title")]
        for i in range(10):
            y = 0.13 + 0.021 * i
            page.extend(
                [
                    row(0.08, y, 0.492, "Left" + str(i)),
                    row(0.50, y, 0.56 if i == 4 else 0.92, "Right" + str(i)),
                ]
            )
        page.extend(
            row(0.21, 0.45 + i * 0.022, 0.96, "After" + str(i)) for i in range(4)
        )
        text = flow.reflow(page, [], [], set(), True)[0]
        self.assertLess(text.index("Left9"), text.index("Right0"), text)
        self.assertLess(text.index("Right4"), text.index("Right5"), text)

    def test_carry_a_split_word_into_the_second_column_not_the_next_heading(self):
        import flow

        lines = [
            row(0.11, 0.12, 0.485, "那天下午，他将自"),
            row(0.11, 0.143, 0.48, "己写在纸上的名字拿给朋"),
            row(0.52, 0.12, 0.92, "友看。"),
            row(0.56, 0.143, 0.92, "另一件事。"),
            row(0.11, 0.24, 0.89, "新的段落。"),
        ]
        text = flow.reflow(lines, [], [], set(), False)[0]
        self.assertIn("他将自己写在纸上的名字拿给朋友看。", text)
        self.assertIn("\n\n新的段落", text)

    def test_numbers_and_chapter_names_inside_paragraphs(self):
        import flow

        for line in [
            "第三章中的故事加以说明，读者会发现更多故事",
            "2.5亿人参与到类似的讨论之后，这才开始受到",
        ]:
            lines = [
                row(0.1, 0.12, 0.88, "这里是上一行关于"),
                row(0.1, 0.145, 0.88, line),
                row(0.1, 0.17, 0.88, "更多关注。"),
            ]
            text = flow.reflow(lines, [], [], set(), False)[0]
            self.assertEqual(text, "这里是上一行关于" + line + "更多关注。")
        self.assertIn(
            "## 第三章海边",
            flow.reflow([row(0.25, 0.2, 0.4, "第三章 海边")], [], [], set(), False)[0],
        )

    def test_check_literal_and_hyphen_using_whole_book(self):
        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            with document() as doc:
                pg = doc.new_page()
                pg.insert_text((30, 55), "This experi-\nment is well-\nknown.")
                pg = doc.new_page()
                pg.insert_text(
                    (30, 55), "Read about the experiment and the well-known examples."
                )
                doc.save("source.pdf")
            self.run_job()
            s = Path("work/edit/1.md").read_text()
            self.assertIn("experiment", s)
            self.assertIn("well-known", s)

    def test_readable_literal_side_note_survives_epub_validation(self):
        import flow

        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            with document() as doc:
                page = doc.new_page()
                page.insert_text((32, 56), "A paragraph about the harbour.")
                doc.save("source.pdf")
            special = "Use <think> and " + chr(96) * 3
            rows = [
                row(
                    0.06,
                    0.1 + 0.026 * i,
                    0.77,
                    "Read the paragraph number " + str(i) + ".",
                )
                for i in range(6)
            ] + [row(0.81, 0.12, 0.96, special)]
            with patch.object(flow, "native", return_value=rows):
                self.run_job()
            self.assertIn("@margin-json ", Path("work/edit/1.md").read_text())
            with zipfile.ZipFile("reading.epub") as z:
                html = z.read("EPUB/c0001.xhtml").decode()
                self.assertIn("&lt;think&gt;", html)
                self.assertIn(chr(96) * 3, html)

    def test_literal_think_tags_are_escaped_in_the_source(self):
        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            with document() as doc:
                pg = doc.new_page()
                pg.insert_text((30, 55), "Write <think> and close </think>.")
                doc.save("source.pdf")
            self.run_job()
            with zipfile.ZipFile("reading.epub") as z:
                self.assertIn("&lt;think&gt;", z.read("EPUB/c0001.xhtml").decode())

    def test_detailed_rebuild_reuses_checked_work_without_overwriting_other_files(self):
        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            with document() as doc:
                pg = doc.new_page()
                pg.insert_text((30, 55), "Read the tide.")
                doc.save("source.pdf")
            w = Path("work")
            source.init(Path("source.pdf"), w, "en")
            source.save(w / "ocr/1.json", [row(0.1, 0.2, 0.88, "Read the tide.")])
            source.save(w / "edit/1.md", "stale")
            source.save(w / "book.json", {})
            source.save(w / "edit/extra.txt", "unrelated")
            source.save(w / "qc/variants.json", dict(regions=[]))
            blocks = [
                dict(
                    type="text", bbox=[0.1, 0.2, 0.88, 0.218], content="Read the tide."
                )
            ]
            with (
                patch("flow.subprocess.run", side_effect=AssertionError),
                patch.object(chinese, "layout"),
                patch.object(chinese, "collate"),
                patch.object(
                    chinese, "checked_pages", return_value=[dict(blocks=blocks)]
                ),
            ):
                self.run_job(profile="detailed")
            self.assertIn("Read the tide.", (w / "edit/1.md").read_text())
            self.assertEqual((w / "edit/extra.txt").read_text(), "unrelated")

    def test_scanner_matches_the_reader_archive_ceiling(self):
        def entry(name, n):
            info = zipfile.ZipInfo(name)
            info.file_size = n
            return info

        self.assertTrue(
            epub.readable_size(
                [entry("EPUB/a.xhtml", 300000), entry("EPUB/s.jpeg", 53000000)]
            )
        )
        self.assertFalse(epub.readable_size([entry("EPUB/a.xhtml", 33000000)]))
        self.assertFalse(epub.readable_size([entry("EPUB/p.jpeg", 66000000)]))
        self.assertFalse(epub.readable_size([entry("EPUB/p.jpeg", 50000001)] * 40))
        self.assertFalse(epub.readable_size([entry("x", 5)] * 50001))

    def test_two_recognizers_patch_local_disagreements_not_cropped_rows_or_unverified_numbers(
        self,
    ):
        import proof

        examples = [
            (
                "想知道字宙中有什么。",
                "想知道宇宙中有什么。",
                0.996,
                "想知道宇宙中有什么。",
            ),
            (
                "他们都认机器可以思考。",
                "他们都认为机器可以思考。",
                0.99,
                "他们都认为机器可以思考。",
            ),
            ("左右两侧都是空的。", "左侧。", 1.0, "左右两侧都是空的。"),
            ("约有130个人。", "约有150个人。", 0.999, "约有130个人。"),
            (
                "这个行沩称得上正当吗？",
                "这个行为称得上正当吗?",
                0.99,
                "这个行为称得上正当吗？",
            ),
            (
                "这个行沩称得上正当吗？",
                "这个行为称得上正当吗?",
                0.6,
                "这个行沩称得上正当吗？",
            ),
            ("所以，非po", "所以,非p。", 0.99, "所以，非p。"),
            ("或者p，或者9。", "或者p,或者q。", 0.98, "或者p，或者q。"),
            (
                "真（strong argument）假",
                "真(strongargument)假",
                0.99,
                "真（strong argument）假",
            ),
            (
                "真（cogent argiment）假",
                "真(cogent argument)假",
                0.99,
                "真（cogent argument）假",
            ),
            (
                "真（The Astonis hing Hypothesis）假",
                "真(TheAstonishingHypothesis)假",
                0.99,
                "真（The Astonishing Hypothesis）假",
            ),
        ]
        for a, b, confidence, want in examples:
            self.assertEqual(proof.reconcile(a, b, confidence), want, (a, b))

    def test_dont_turn_full_width_prose_into_a_heading_or_break_continuations(self):
        import flow

        lines = [
            row(0.1, 0.1, 0.76, "这里是第一段普通的文字。"),
            row(
                0.12,
                0.133,
                0.82,
                "如果我们说，“有一个人在海上”，这是一个说法的开",
                0.026,
            ),
            row(0.1, 0.165, 0.78, "始，不能乱分行。"),
            row(0.1, 0.2, 0.77, "新的故事。"),
        ]
        text = flow.reflow(lines, [], [], set(), False)[0]
        self.assertNotIn("## 如果", text)
        self.assertIn("开始", text)

    def test_broken_all_ocr_is_an_error_not_an_invisible_success(self):
        import flow

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "ocr").mkdir()
            (root / "scans").mkdir()
            with patch("flow.subprocess.run") as child:
                child.return_value.returncode = 2
                with self.assertRaises(RuntimeError):
                    flow.recognize(root, "zh", 3, lambda n: None)

    def test_supplement_needs_every_entry_and_a_scanner_header(self):
        import flow

        entries = {i: [[1, "Line " + str(i)]] for i in range(1, 11)}
        page = [
            row(0.1, 0.12, 0.6, "[General Information]"),
            row(0.1, 0.14, 0.4, "SS=1"),
        ]
        labels = [row(0.1, 0.02 * i, 0.3, "Line " + str(i)) for i in range(1, 11)]
        pages = [[]] * 10 + [page, labels]
        entries[6] = [[1, "Harbour & lights"]]
        labels[5]["text"] = "Harbour &amp; lights"
        self.assertEqual(flow.supplements(pages, entries), {11, 12})
        self.assertFalse(flow.supplements(pages[:-1] + [labels[:-1]], entries))
        self.assertFalse(flow.supplements(pages[:10] + [[], labels], entries))
        self.assertEqual(
            epub.chapters(
                {"pages": {"3": {"auxiliary": True}, "4": {"auxiliary": True}}}, 4
            ),
            [[1, 2], [3, 4]],
        )

    def test_match_chapter_art_and_preserve_numbered_prose(self):
        import flow

        pages = [
            [row(0.1, 0.1, 0.4, "第1章"), row(0.1, 0.2, 0.6, "海上的风")],
            [row(0.1, 0.15, 0.6, "第一节 船")],
        ]
        toc = {2: [[1, "第1章 海上的风"], [2, "第一节 船"]]}
        flow.align_openers(pages, toc)
        self.assertEqual(toc, {1: [[1, "第1章 海上的风"]], 2: [[2, "第一节 船"]]})
        self.assertIn(
            "# 第1章 海上的风", flow.reflow(pages[0], [], toc[1], set(), False)[0]
        )
        self.assertEqual(flow.heading_level("总结一—", [[3, "总结"]]), 3)
        self.assertEqual(flow.heading_level("总论一", []), 0)
        self.assertEqual(flow.clean("（ argument ）"), "（argument）")

    def test_logical_variable_needs_both_local_context_and_corroborating_read(self):
        import proof

        rows = [row(0.1, 0.1, 0.6, t) for t in ("如果p，则q。", "Po", "所以，q。")]
        b = [("如果p，则q。", 0.99), ("p。", 0.71), ("所以，q。", 0.99)]
        self.assertEqual(proof.correct(rows, b)[0][1]["text"], "p。")
        self.assertEqual(proof.correct(rows[1:], b[1:])[0][0]["text"], "Po")
        b[1] = ("P0", 0.99)
        self.assertEqual(proof.correct(rows, b)[0][1]["text"], "Po")

    def test_margin_separates_terms_and_author_credits_without_touching_body(self):
        import flow

        lines = [
            row(0.81, 0.08, 0.91, "可靠的结论"),
            row(0.81, 0.10, 0.96, "一个经过检验的"),
            row(0.81, 0.12, 0.96, "有根据的观点。"),
            row(0.81, 0.30, 0.96, "海与风不同。"),
            row(0.81, 0.32, 0.94, "一艾达•格林"),
            row(0.81, 0.34, 0.95, "（ Ada Green）"),
        ]
        results = [value for y, value in flow.paragraphs(lines, True, [], False)]
        self.assertEqual(
            results,
            [
                "@margin 可靠的结论：一个经过检验的有根据的观点。",
                "@margin 海与风不同。——艾达·格林（Ada Green）",
            ],
        )
        plain = [
            row(0.1, 0.1, 0.79, "又到了这个季节。"),
            row(0.1, 0.12, 0.79, "一个晴朗的清晨，船出海了。"),
        ]
        self.assertNotIn("——", flow.reflow(plain, [], [], set(), False)[0])

    def test_currency_is_not_a_formula(self):
        for text, figure in [
            ("It cost $5 million.", False),
            ("It was $20.90 to $35.", False),
            ("Formula $x^2$.", True),
        ]:
            box = [0.1, 0.2, 0.9, 0.25]
            result, *_ = chinese.one_page(
                1,
                [dict(type="text", bbox=box, content=text)],
                [row(0.1, 0.2, 0.9, text, 0.05)],
                [],
                set(),
                False,
                ([], None),
                english=True,
            )
            self.assertEqual("@figure" in result, figure, result)

    def test_two_sides_and_inline_linebreaks(self):
        import flow

        for start, side in [(0.20, 0.022), (0.06, 0.823)]:
            ls = [
                row(side, 0.171, side + 0.149, "侧边的说明"),
                row(start, 0.10, start + 0.732, "有一只船驶往"),
                row(start, 0.124, start + 0.732, "远方。The old"),
                row(start, 0.148, start + 0.732, "man and the sea"),
                row(start, 0.172, start + 0.44, "故事的结尾。"),
                row(start + 0.04, 0.198, start + 0.732, "另起一段。"),
            ]
            text = flow.reflow(ls, [], [], set(), False)[0]
            self.assertIn("有一只船驶往远方。The old man and the sea", text)
            self.assertEqual(text.count("侧边的说明"), 1)
            self.assertIn("@margin 侧边的说明", text)
            self.assertIn("\n\n另起一段。", text)

    def test_multicolumn_and_untrusted_markers(self):
        import flow

        ls = [
            row(0.55, 0.20, 0.91, "Right one"),
            row(0.10, 0.20, 0.46, "Left one"),
            row(0.55, 0.23, 0.90, "right two."),
            row(0.10, 0.23, 0.46, "left two."),
        ]
        text = flow.reflow(ls, [], [], set(), True)[0]
        self.assertIn("Left one left two.", text)
        self.assertTrue(text.index("Left one") < text.index("Right one"))
        text = flow.reflow([row(0.1, 0.2, 0.9, "@original")], [], [], set(), True)[0]
        self.assertTrue(text.startswith("@literal"))

    def test_digital_pdf_skips_models_and_uses_nested_real_bookmarks(self):
        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            p = Path("source.pdf")
            with document() as doc:
                for i in [1, 2]:
                    pg = doc.new_page()
                    pg.insert_text((40, 90), "The Harbor " + str(i))
                    pg.insert_text((40, 120), "Finding ships")
                    pg.insert_text(
                        (40, 155), "A sailor paid $20 for the red sail. He went home."
                    )
                doc.set_toc(
                    [
                        [1, "The Harbor", 1],
                        [2, "Finding ships", 1],
                        [3, "Price &amp; tax", 1],
                        [1, "Home", 2],
                    ]
                )
                doc.save(p)
            import io
            import json

            job = dict(
                source=source.filehash(p),
                title="Harbor",
                author="Author",
                language="en",
                paired=False,
            )
            with (
                patch.object(convert.sys, "stdin", io.StringIO(json.dumps(job))),
                patch.object(chinese, "layout", side_effect=AssertionError),
                patch.object(convert, "recognize", side_effect=AssertionError),
            ):
                self.assertEqual(convert.convert(), 0)
            report = epub.check(Path("reading.epub"))
            self.assertEqual(report["pages"], 2)
            with zipfile.ZipFile("reading.epub") as z:
                nav = ET.fromstring(z.read("EPUB/nav.xhtml")).find(
                    ".//{*}nav[@id='toc']"
                )
                links = nav.findall(".//{*}a")
                self.assertEqual(
                    [x.text for x in links],
                    ["The Harbor", "Finding ships", "Price & tax", "Home"],
                )
                self.assertEqual(len(set(x.get("href") for x in links)), 4)
                self.assertIsNotNone(nav.find(".//{*}ol/{*}li/{*}ol/{*}li/{*}ol"))
                self.assertIn("A sailor paid $20", z.read("EPUB/c0001.xhtml").decode())

    def test_mixed_missing_and_corrupt_native_text(self):
        import flow

        with document() as doc:
            p = doc.new_page()
            self.assertIsNone(flow.native(p))
            p.insert_text((30, 80), "This is ordinary, selectable digital text.")
            self.assertEqual(len(flow.native(p)), 1)


if __name__ == "__main__":
    unittest.main()
