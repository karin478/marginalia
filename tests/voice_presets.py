"""Offline checks of fixed Qwen narrator conditioning, without loading the full models."""

import importlib.util
import unittest
from pathlib import Path
from unittest.mock import patch

import soundfile as sf

script = Path(__file__).resolve().parents[1] / "tools/tts/speech.py"
spec = importlib.util.spec_from_file_location("speech", script)
speech = importlib.util.module_from_spec(spec)
spec.loader.exec_module(speech)


class VoiceTests(unittest.TestCase):
    def test_reuse_same_studio_sample_at_both_paragraphs(self):
        for engine in ["qwen06", "qwen17"]:
            paths = []
            for voice in ["Serena", "Uncle_Fu"]:
                one = speech.narration_prompt(engine, voice)
                two = speech.narration_prompt(engine, voice)
                self.assertEqual(one, two)
                self.assertIn("海边的灯塔", one["ref_text"])
                info = sf.info(one["ref_audio"])
                self.assertEqual((info.samplerate, info.channels), (24000, 1))
                self.assertLess(5, info.duration)
                self.assertLess(info.duration, 11)
                paths.append(one["ref_audio"])
            self.assertNotEqual(paths[0], paths[1])
        with self.assertRaises(ValueError):
            speech.narration_prompt("qwen06", "../../other")

    def test_new_engine_passes_fixed_prompt_and_only_requested_book_text(self):
        with (
            patch("mlx_audio.tts.utils.load_model") as load,
            patch("huggingface_hub.snapshot_download", return_value="test") as snapshot,
        ):
            for engine, size in [("qwen06", "0.6B"), ("qwen17", "1.7B")]:
                speak = speech.qwen(engine)
                self.assertEqual(
                    snapshot.call_args.args[0], "Qwen/Qwen3-TTS-12Hz-" + size + "-Base"
                )
                self.assertTrue(snapshot.call_args.kwargs["local_files_only"])
                for voice in ["Serena", "Uncle_Fu"]:
                    for text in ["天亮了。", "船靠岸了。"]:
                        with self.assertRaises(ValueError):
                            speak(text, voice)
                        kwargs = load.return_value.generate.call_args.kwargs
                        self.assertEqual(kwargs["text"], text)
                        self.assertEqual(
                            kwargs["ref_audio"], speech.narration_prompt(engine, voice)["ref_audio"]
                        )
                        self.assertLess(kwargs["temperature"], 0.68)


if __name__ == "__main__":
    unittest.main()
