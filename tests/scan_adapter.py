import sys
from pathlib import Path
import unittest
import tempfile
from contextlib import chdir
from unittest.mock import patch
import zipfile
import json
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools/scan"))
import convert


class Adapter(unittest.TestCase):
    def test_english_options_and_no_implicit_translation(self):
        job = dict(
            source="1" * 64, title="Story", author="", language="en", paired=True
        )
        self.assertNotIn("target", convert.options(job))
        self.assertEqual(
            convert.options(dict(job, target="zh-Hans"))["target"], "zh-Hans"
        )
        for invalid in [
            dict(job, target="zh-Hant"),
            dict(job, language="zh", target="zh-Hans"),
            dict(job, target="auto"),
            dict(job, send=True),
            dict(job, target=None),
        ]:
            with self.assertRaises(ValueError):
                convert.options(invalid)

    def test_original_english_edition_is_local_and_searchable(self):
        import source, chinese

        with tempfile.TemporaryDirectory() as folder, chdir(folder):
            p = Path("source.pdf")
            w = Path("work")
            with convert.pdf.open() as doc:
                page = doc.new_page()
                page.insert_text((40, 90), "Measure the speed.")
                doc.save(p)
            source.init(p, w, "en")
            rows = [dict(text="Measure the speed.", box=[0.1, 0.2, 0.95, 0.26])]
            source.save(w / "ocr/1.json", rows)
            release = source.seal(w, {}, [], [])
            self.assertEqual(release["send"], [])
            blocks = [
                dict(type="text", bbox=rows[0]["box"], content="Measure the\nspeed.")
            ]
            with patch.object(
                chinese, "checked_pages", return_value=[dict(blocks=blocks)]
            ):
                chinese.make(w, "At the harbor", math_mode="block", prose=True)
            provenance = dict(
                source=source.filehash(p),
                language="en",
                profile="smart",
                paired=True,
                pages=1,
                variants=0,
                plates=0,
                review=[],
                alerts=[],
            )
            convert.write_edition(Path("."), True, provenance)
            with zipfile.ZipFile("reading.epub") as z:
                self.assertEqual(
                    json.loads(z.read("META-INF/yebian.json")),
                    {"schema": 1, "edition": provenance},
                )
                meta = ET.fromstring(z.read("EPUB/package.opf"))
                self.assertEqual(meta.findtext(".//{*}language"), "en")
                for n in z.namelist():
                    if n.endswith(".xhtml"):
                        self.assertEqual(ET.fromstring(z.read(n)).get("lang"), "en")
                self.assertIn("Measure the speed.", z.read("EPUB/c0001.xhtml").decode())
                self.assertIn("View original", z.read("EPUB/c0001.xhtml").decode())
                self.assertIn("Back to text", z.read("EPUB/ref0001.xhtml").decode())
            source.save(w / "release.json", dict(release, send=[1]))
            with self.assertRaises(ValueError):
                chinese.sealed(w)

    def test_translated_text_preserves_figure_positions_and_untrusted_literals(self):
        import translate

        draft = '# Northern Harbor\n\n@figure 20 10 90 80 34 120\n\nA walk at dawn.\n\n@legend At sea\n\n@original\n\n@literal "Watch the light."\n\nWalk 3.5 miles.\n'
        seen = []

        def model(lines):
            seen.extend(lines)
            return [
                "北方港口",
                "清晨散步。",
                "海上",
                "@figure 图 1\n@original",
                "步行 35 英里。",
            ]

        text, retained = translate.page(draft, model)
        self.assertEqual(
            seen,
            [
                "Northern Harbor",
                "A walk at dawn.",
                "At sea",
                "Watch the light.",
                "Walk 3.5 miles.",
            ],
        )
        self.assertIn("# 北方港口", text)
        self.assertIn("@legend 海上", text)
        self.assertIn("清晨散步", text)
        self.assertIn("Walk 3.5 miles.", text)
        self.assertIn("Watch the light.", text)
        self.assertEqual(retained, 2)
        self.assertEqual(text.count("@figure"), 1)
        self.assertEqual(text.count("@original"), 1)
        self.assertLess(text.index("@figure"), text.index("清晨"))
        with self.assertRaises(ValueError):
            translate.page("The sun rose.", lambda lines: [])

    def test_local_translation_includes_both_margin_styles_and_reports_bad_numbers(
        self,
    ):
        import translate

        draft = '@margin High tide at 4.\n\n@margin-json "Old map of \\"Dover\\""\n\n@margin Ship 12.\n\n@original\n'

        def model(lines):
            self.assertEqual(
                lines, ["High tide at 4.", 'Old map of "Dover"', "Ship 12."]
            )
            return ["4 点涨潮。", '旧地图上的"多佛"', "第 13 艘船。"]

        translated, retained = translate.page(draft, model)
        self.assertIn("@margin 4 点涨潮。", translated)
        self.assertIn('@margin-json "旧地图上的\\"多佛\\""', translated)
        self.assertTrue(translated.endswith("@margin Ship 12.\n\n@original\n"))
        self.assertEqual(retained, 1)

    def test_english_translation_rejects_numeric_drift_and_markup(self):
        import translate

        for src, dst in [
            ("Measure 3.0 m.", "测量 3 米。"),
            ("Distance 5 km.", "距离为 6 公里。"),
            ("Below -5 degrees.", "低于5度。"),
            ("An open door.", "@figure 门"),
            ("At sea.", "At sea."),
            ("One example.", ""),
            ("Paragraph.", "示例\n@original"),
        ]:
            self.assertEqual(translate.page(src, lambda _: [dst])[1], 1)
        self.assertEqual(
            translate.page("Measure 3.5 m.", lambda _: ["测量 3.5 米。"])[1], 0
        )
        self.assertEqual(
            translate.page("@original\n", lambda _: self.fail("no text")),
            ("@original\n", 0),
        )

    def test_offline_toc_translates_bookmarks_and_keeps_failed_labels(self):
        import translate

        meta = {
            "toc": "Finding ships",
            "outline": [[1, "Finding ships"], [2, "Harbor 5"], [2, "Already 海"]],
        }

        def model(labels):
            return [
                {
                    "Finding ships": "寻找船只",
                    "Harbor 5": "数值被修改的港口 6",
                    "Already 海": "已在海边",
                }[key]
                for key in labels
            ]

        missed = translate.translate_outline(meta, model)
        self.assertEqual(missed, 1)
        self.assertEqual(meta["toc"], "寻找船只")
        self.assertEqual(
            meta["outline"], [[1, "寻找船只"], [2, "Harbor 5"], [2, "已在海边"]]
        )

    def test_sentence_batches_preserve_units_numbers_and_long_inputs(self):
        import translate

        sample = "Dr. Kim used 2.50 m. The cart stopped. " + "The lab was sunny. " * 70
        parts = translate.sentences(sample)
        self.assertIn("Dr. Kim used 2.50 m.", parts)
        self.assertEqual(" ".join(parts), sample.strip())
        self.assertEqual(
            translate.sentences("Visit the U.S. Navy lab at 5.30 a.m. today."),
            ["Visit the U.S. Navy lab at 5.30 a.m. today."],
        )

    def test_lists_skip_number_and_keep_it_verbatim(self):
        import translate

        draft = "1. Record the number.\n\n(b) Adjust the light.\n\n3.5 meters.\n"

        def model(lines):
            self.assertEqual(
                lines, ["Record the number.", "Adjust the light.", "3.5 meters."]
            )
            return ["记录数字。", "调节灯光。", "3.5 米。"]

        self.assertEqual(
            translate.page(draft, model),
            ("1. 记录数字。\n\n(b) 调节灯光。\n\n3.5 米。\n", 0),
        )

    def test_no_token_marks_and_no_flattened_scientific_notation(self):
        import translate

        self.assertEqual(
            translate.detokenize(["▁一个", "▁钢球", "▁at", "▁3.5", "▁m", "."]),
            "一个钢球 at 3.5 m.",
        )
        self.assertEqual(translate.detokenize(["▁测量", "▁温度", "."]), "测量温度。")
        self.assertEqual(
            translate.detokenize(["▁记录", ",", "▁读数", "."]), "记录，读数。"
        )
        for src, dst in [
            ("height y₀ in m", "高度 y0，单位为米"),
            ("Area in m²", "面积单位 m2"),
            ("Value measured at ⊗", "已测量数值"),
            ("Measure 5 ± 2 mm", "测量 5 和 2 毫米"),
            ("See the value", "▁见数值"),
            ("Use the angle θ", "用这个角度"),
        ]:
            self.assertFalse(translate.acceptable(src, dst))
        self.assertTrue(translate.acceptable("Record y₀ and θ.", "记录 y₀ 和 θ。"))

    def test_alternate_translations_only_if_they_pass_the_same_checks(self):
        import translate

        self.assertEqual(
            translate.choose("Chapter 3", [["第三章"], ["▁第", "3", "章"]]), "第3章"
        )
        self.assertIsNone(translate.choose("Area in m²", [["面积", "m2"], ["面积"]]))
        self.assertIsNone(translate.choose("An old map.", [["<unk>", "地图"]]))

    def test_english_line_breaks_need_positive_evidence(self):
        from chinese import english_line

        self.assertEqual(
            english_line("An experi-\nment in the lab.", "An experiment in the lab."),
            "An experiment in the lab.",
        )
        self.assertEqual(
            english_line("Long-\nterm rates", "Long-term rates"), "Long-term rates"
        )
        self.assertEqual(
            english_line("The 2.5 m\ntrack", "The 2.5 m track"), "The 2.5 m track"
        )
        self.assertEqual(
            english_line("Follow the well-\nknown route.", "other words"),
            "Follow the well-known route.",
        )
        self.assertEqual(
            english_line("A low-cost cart.", "A lowcost cart."), "A low-cost cart."
        )

    def test_missing_zeroes_in_year_must_have_an_exact_second_reading(self):
        from chinese import restore_years

        for text, other, result in [
            (
                "文字约写于一九八至一九八二年之间",
                "文字约写于一九八〇至一九八二年之间",
                "文字约写于一九八〇至一九八二年之间",
            ),
            (
                "一九九到一九九二年之间记录",
                "一九九○到一九九二年之间记录",
                "一九九〇到一九九二年之间记录",
            ),
            (
                "字数在一九八至一九八二之间",
                "字数在一九八〇至一九八二之间",
                "字数在一九八至一九八二之间",
            ),
            (
                "年内共计一九八至一九九人",
                "年内共计一九八〇至一九九人",
                "年内共计一九八至一九九人",
            ),
            (
                "二六年的八月初我们出发。",
                "二〇〇六年的八月初我们出发。",
                "二〇〇六年的八月初我们出发。",
            ),
            ("才到第二年。", "已经到了二〇〇〇年。", "才到第二年。"),
            (
                "从二六年秋天开始到现在",
                "从二〇一六年秋天开始到现在",
                "从二六年秋天开始到现在",
            ),
            (
                "按照二六年的汇率折算起来",
                "按照二○○六年的汇率折算起来",
                "按照二〇〇六年的汇率折算起来",
            ),
            (
                "二六年我们第一次乘船出海",
                "二〇〇六年我们第一次乘船出海，二〇〇六年我们第一次乘船出海",
                "二六年我们第一次乘船出海",
            ),
            (
                "当时大家都记录了二六年大桥建造完成",
                "当时大家都记录了二〇〇六年工厂建造完成",
                "当时大家都记录了二六年大桥建造完成",
            ),
            ("二六年", "二〇〇六年", "二六年"),
            (
                "不是二六年，是一九八六年。",
                "不是二〇〇六年，是一九八六年。",
                "不是二〇〇六年，是一九八六年。",
            ),
        ]:
            self.assertEqual(restore_years(text, other), result)

    def test_use_bitonal_originals_only_for_paired_books(self):
        from unittest.mock import patch

        with patch.object(convert.epub, "build") as make:
            for paired in (True, False):
                convert.write_edition(Path("job"), paired)
                make.assert_called_with(
                    Path("job/work"),
                    Path("job/reading.epub"),
                    paired=paired,
                    provenance=None,
                    bilevel_pdf=Path("job/source.pdf") if paired else None,
                )

    def test_summary_positions_only(self):
        v = [
            {"reason": "text", "page": 2, "text": "private"},
            {"reason": "numeric", "page": 4},
        ]
        marks = [
            {"reason": "whole-page", "page": 3},
            {"reason": "privacy-review", "page": 2},
            {"reason": "weak-ocr", "page": 3},
        ]
        result = convert.summary(
            4, v, marks, {"1": [{"kind": "empty-ocr"}], "4": [{"kind": "email"}]}
        )
        self.assertEqual(
            result, dict(pages=4, variants=2, review=[4, 3, 2], alerts=[2, 4], plates=1)
        )

    def test_uncertain_paragraphs_stay_separate(self):
        first = "我们来到这座小镇的时候，天边正升起一轮明"
        second = "月，街角的灯也亮起来。"
        self.assertTrue(convert.joinable(first, second, first, second))
        for a, b, ocr_a, ocr_b in [
            ("# 标题", second, first, second),
            (first, second, first, "日，街角的灯也亮起来。"),
            (first, "@original", first, second),
            ("Art", "Deco", "Art", "Deco"),
            (first + "。", second, first + "。", second),
        ]:
            self.assertFalse(convert.joinable(a, b, ocr_a, ocr_b))

    def test_page_count_and_language(self):
        for opts in [
            dict(language="ja", paired=False),
            dict(language="zh", paired=1),
            dict(language="zh", paired=False, send=True),
        ]:
            with self.assertRaises(ValueError):
                convert.options(dict(source="a" * 64, title="一", author="", **opts))
        self.assertEqual(
            convert.options(
                dict(
                    language="zh-Hant",
                    source="a" * 64,
                    title="第一本書",
                    author="",
                    paired=True,
                )
            )["language"],
            "zh-Hant",
        )


if __name__ == "__main__":
    unittest.main()
