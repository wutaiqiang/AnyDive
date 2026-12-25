#!/usr/bin/env python3
"""Private stdio worker. No microphone, speaker, network or task authority.

Pinned API: sherpa-onnx 2.0.4. Input is PCM16LE mono 24 kHz from the existing
renderer worklet; Paraformer resamples to its 16 kHz feature rate internally.
"""
import base64
import json
import math
import os
from pathlib import Path
import sys

# Keep native-library prints off the protocol, including C/C++ stdout writes.
OUTPUT = os.fdopen(os.dup(sys.stdout.fileno()), "w", buffering=1)
os.dup2(sys.stderr.fileno(), sys.stdout.fileno())


def emit(**value):
    OUTPUT.write(json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n")


def read():
    line = sys.stdin.buffer.readline(65537)
    if not line:
        return None
    if len(line) > 65536 or not line.endswith(b"\n"):
        raise ValueError("packet")
    value = json.loads(line)
    if not isinstance(value, dict):
        raise ValueError("packet")
    return value


def required(root, name):
    file = root / name
    if not file.is_file():
        raise ValueError("model")
    return str(file)


def main():
    try:
        import numpy as np
        import sherpa_onnx as sherpa
        if sherpa.__version__ != "2.0.4":
            raise ImportError("version")
    except Exception:
        emit(type="error", code="LOCAL_SPEECH_DEPENDENCY")
        return
    try:
        init = read()
        if not init or init.get("type") != "init":
            raise ValueError("init")
        root = Path(init["model"])
        mode = sys.argv[1]
        if mode == "asr":
            recognizer = sherpa.OnlineRecognizer.from_paraformer(
                tokens=required(root, "tokens.txt"),
                encoder=required(root, "encoder.int8.onnx"),
                decoder=required(root, "decoder.int8.onnx"),
                sample_rate=16000, feature_dim=80, num_threads=2,
                enable_endpoint_detection=False,
            )
            emit(type="ready", engine="paraformer", sampleRate=24000)
        elif mode == "tts":
            config = sherpa.OfflineTtsConfig(
                model=sherpa.OfflineTtsModelConfig(
                    kokoro=sherpa.OfflineTtsKokoroModelConfig(
                        model=required(root, "model.int8.onnx"),
                        voices=required(root, "voices.bin"),
                        tokens=required(root, "tokens.txt"),
                        lexicon=",".join(required(root, f) for f in ("lexicon-us-en.txt", "lexicon-zh.txt")),
                        dict_dir=str(root / "dict"),
                        data_dir=str(root / "espeak-ng-data"),
                    ), num_threads=2, provider="cpu",
                ),
                rule_fsts=",".join(required(root, f) for f in ("phone-zh.fst", "date-zh.fst", "number-zh.fst")),
                max_num_sentences=1,
            )
            if not config.validate():
                raise ValueError("model")
            tts = sherpa.OfflineTts(config)
            # Matches the pinned v1.1-zh exporter order, NOT v1.0 voice IDs.
            voices = json.loads(Path(__file__).with_name("kokoro-voices.json").read_text())
            if tts.num_speakers != len(voices):
                raise ValueError("model")
            emit(type="ready", engine="kokoro", voices=[
                {"name": name, "locale": "zh-CN" if name[0] == "z" else "en-GB" if name[0] == "b" else "en-US"}
                for name in voices
            ])
        else:
            raise ValueError("mode")
    except Exception:
        emit(type="error", code="LOCAL_SPEECH_MODEL")
        return
    stream, active, previous = None, None, ""
    try:
        while True:
            value = read()
            if value is None:
                break
            kind, ident = value.get("type"), value.get("id")
            if mode == "asr":
                if kind == "cancel":
                    stream, active, previous = None, None, ""
                    continue
                if kind == "begin" and isinstance(ident, int):
                    stream, active, previous = recognizer.create_stream(), ident, ""
                    continue
                if ident != active or stream is None:
                    continue
                if kind == "audio":
                    pcm = base64.b64decode(value["pcm"], validate=True)
                    if len(pcm) != 960:
                        raise ValueError("pcm")
                    stream.accept_waveform(24000, np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768)
                elif kind == "end":
                    # Paraformer right context needs one second of zero padding;
                    # this is synthetic input, NOT a one-second wall-clock wait.
                    stream.accept_waveform(24000, np.zeros(24000, dtype=np.float32))
                    stream.input_finished()
                else:
                    raise ValueError("packet")
                while recognizer.is_ready(stream):
                    recognizer.decode_stream(stream)
                text = recognizer.get_result(stream)
                if kind == "end":
                    emit(type="final", id=active, text=text)
                    stream, active, previous = None, None, ""
                elif text != previous:
                    previous = text
                    emit(type="partial", id=active, text=text)
            else:
                if kind != "synthesize" or not isinstance(ident, int):
                    raise ValueError("packet")
                text = value.get("text")
                if not isinstance(text, str) or not 0 < len(text) <= 400:
                    raise ValueError("text")
                if value.get("voice") not in voices:
                    emit(type="error", code="LOCAL_SPEECH_VOICE")
                    return
                speed = value.get("rate", 1)
                if not isinstance(speed, (int, float)) or not math.isfinite(speed) or not 0.75 <= speed <= 2:
                    raise ValueError("speed")
                gen = sherpa.GenerationConfig()
                gen.sid, gen.speed = voices.index(value["voice"]), speed
                audio = tts.generate(text, gen)
                samples = np.asarray(audio.samples, dtype="<f4")
                if not 0 < samples.size <= audio.sample_rate * 90 or not np.isfinite(samples).all():
                    raise ValueError("audio")
                emit(type="audio", id=ident, sampleRate=audio.sample_rate,
                     pcm=base64.b64encode(samples.tobytes()).decode("ascii"))
    except Exception:
        # Native stderr and exception strings can contain text/local paths.
        emit(type="error", code="LOCAL_SPEECH_FAILED")


if __name__ == "__main__":
    main()
