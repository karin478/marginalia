"""One engine per process. Input and output are JSON lines over private pipes."""

import asyncio
import base64
import io
import json
import os
import sys
from pathlib import Path

os.environ.update(
    HF_HUB_OFFLINE="1",
    TRANSFORMERS_OFFLINE="1",
    HF_HUB_DISABLE_TELEMETRY="1",
    TOKENIZERS_PARALLELISM="false",
)


def encode(samples, sr):
    import numpy as np
    import soundfile as sf

    samples = np.asarray(samples, dtype=np.float32).reshape(-1)
    if len(samples) < 0.1 * sr or not np.isfinite(samples).all():
        raise ValueError("bad audio")
    active = np.flatnonzero(np.abs(samples) > 0.003)
    if not len(active):
        raise ValueError("silent audio")
    # Trim only the long head and tail. Keep the speaker's internal pauses.
    start = max(0, active[0] - int(0.09 * sr))
    end = active[-1] + int(0.19 * sr)
    samples = samples[start:end].copy()
    n = int(0.003 * sr)
    samples[:n] *= np.linspace(0, 1, n)
    samples[-n:] *= np.linspace(1, 0, n)
    rms = np.sqrt(np.mean(samples**2))
    samples *= min(0.07 / rms, 0.9 / np.abs(samples).max(), 6)
    mp3 = io.BytesIO()
    sf.write(
        mp3,
        np.pad(samples, (0, int(0.12 * sr))),
        sr,
        format="MP3",
        compression_level=0.2,
    )
    return mp3.getvalue()


def narration_prompt(engine, voice):
    # These are four studio samples made with the built-in CustomVoice presets.
    # The previous paragraph and user audio never become the next reference.
    if engine not in ("qwen06", "qwen17") or voice not in ("Serena", "Uncle_Fu"):
        raise ValueError("unknown preset")
    clip = Path(__file__).parent / "voices" / f"{engine}-{voice}.mp3"
    return {
        "ref_audio": str(clip),
        "ref_text": "海边的灯塔亮了起来。又一艘小船靠岸了。风停了，海面恢复了平静。",
        "temperature": 0.35 if voice == "Serena" else 0.55,
    }


def local_model(name):
    from huggingface_hub import snapshot_download

    return snapshot_download(
        name, local_files_only=True, allow_patterns=["*.json", "*.txt", "*.safetensors"]
    )


def qwen(engine):
    import mlx.core as mx
    import numpy as np
    from mlx_audio.tts.utils import load_model

    size = "0.6B" if engine == "qwen06" else "1.7B"
    model = load_model(local_model("Qwen/Qwen3-TTS-12Hz-" + size + "-Base"))

    def speak(text, voice):
        mx.random.seed(2026)
        parts = list(
            model.generate(
                text=text,
                language="chinese",
                max_tokens=600,
                **narration_prompt(engine, voice),
            )
        )
        if not parts or sum(p.token_count for p in parts) >= 600:
            raise ValueError("incomplete audio")
        return encode(
            np.concatenate([np.asarray(p.audio).reshape(-1) for p in parts]),
            parts[0].sample_rate,
        )

    return speak


def aligner():
    import math

    import soundfile as sf
    from mlx_audio.stt import load_model
    from scipy.signal import resample_poly

    model = load_model(local_model("mlx-community/Qwen3-ForcedAligner-0.6B-8bit"))

    def align(text, mp3):
        samples, sr = sf.read(io.BytesIO(mp3), dtype="float32", always_2d=True)
        divisor = math.gcd(sr, 16000)
        audio = resample_poly(samples.mean(axis=1), 16000 // divisor, sr // divisor)
        result = model.generate(audio, text=text, language="Chinese")
        # Chinese tokens omit punctuation. Map each one back into the unmodified
        # string, using UTF-16 units for DOM Range (e.g. emoji count twice).
        marks = []
        cursor = 0
        for item in result.items:
            i = text.find(item.text, cursor)
            if i < 0 or not item.text:
                raise ValueError("unaligned text")
            offset = len(text[:i].encode("utf-16-le")) // 2
            ms = round(item.start_time * 1000)
            if ms < 0 or ms >= len(audio) / 16 or (marks and ms < marks[-1]["ms"]):
                raise ValueError("unaligned time")
            marks.append({"offset": offset, "ms": ms})
            cursor = i + len(item.text)
        return marks

    return align


def kokoro():
    import numpy as np
    from kokoro import KPipeline

    pipe = KPipeline(lang_code="z", repo_id="hexgrad/Kokoro-82M", device="cpu")

    def chunks(text, voice):
        phonemes, _ = pipe.g2p(text)
        if not phonemes:
            return
        if len(phonemes) > 510:
            if len(text) <= 1:
                raise ValueError("phoneme limit")
            mid = len(text) // 2
            yield from chunks(text[:mid], voice)
            yield from chunks(text[mid:], voice)
            return
        for part in pipe.generate_from_tokens(phonemes, voice=voice, speed=0.96):
            yield part.audio.numpy()

    def speak(text, voice):
        return encode(np.concatenate(list(chunks(text, voice))), 24000)

    return speak


class VoiceUnavailable(Exception):
    """The service advertised this voice but did not return playable audio."""


def edge():
    import aiohttp
    import edge_tts

    async def synthesize(text, voice):
        data = bytearray()
        reader = edge_tts.Communicate(
            text, voice, connect_timeout=10, receive_timeout=30
        )
        async for chunk in reader.stream():
            if chunk["type"] == "audio":
                data.extend(chunk["data"])
                if len(data) > 4_000_000:
                    raise ValueError("audio limit")
        if not data:
            raise edge_tts.exceptions.NoAudioReceived("no audio")
        return data

    async def resilient(text, voice):
        # A dropped socket can yield partial bytes. Never append a retry
        # to those bytes, or retry with a different voice or provider.
        for attempt in range(3):
            try:
                return await asyncio.wait_for(synthesize(text, voice), timeout=12)
            except (
                OSError,
                TimeoutError,
                aiohttp.ClientError,
                edge_tts.exceptions.EdgeTTSException,
            ) as exc:
                if attempt == 2:
                    if isinstance(exc, edge_tts.exceptions.NoAudioReceived):
                        raise VoiceUnavailable from None
                    raise
                await asyncio.sleep(0.35 * (attempt + 1))

    return lambda text, voice: asyncio.run(resilient(text, voice))


def main(engine):
    # Libraries may write to stdout, even outside Python. Reserve a separate handle
    # for framed responses and discard diagnostics that may contain book text.
    output = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)
    try:
        speak = {
            "qwen06": lambda: qwen(engine),
            "qwen17": lambda: qwen(engine),
            "kokoro": kokoro,
            "edge": edge,
            "align": aligner,
        }[engine]()
    except Exception:  # noqa: BLE001 - do not echo model paths or diagnostics to the UI
        print('{"error":"load"}', file=output, flush=True)
        return
    for line in sys.stdin:
        try:
            data = json.loads(line)
            if engine == "align":
                mp3 = base64.b64decode(data["mp3"], validate=True)
                result = {"marks": speak(data["text"], mp3)}
            else:
                clip = speak(data["text"], data["voice"])
                result = {"mp3": base64.b64encode(clip).decode("ascii")}
        except VoiceUnavailable:
            result = {"error": "noaudio"}
        except Exception:  # noqa: BLE001 - library errors can contain private book text
            result = {"error": "synthesis"}
        print(json.dumps(result), file=output, flush=True)


if __name__ == "__main__":
    main(sys.argv[1])
