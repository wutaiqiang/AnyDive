"""Explicit installer only. Inference never imports or launches this module."""
import os
import hashlib
import json
import threading
import time
from contextlib import redirect_stdout
import sys
from pathlib import Path


# Official Qwen ModelScope checkpoint, pinned revision and SHA256. Only data
# files are downloaded; no repository Python is executed.
QWEN_REVISION = "3b885f72b1733a6a50dc17a597fb4135c3d656a0"
QWEN_FILES = {
    "chat_template.json": "75a8cfca24f00de72d796fbfed6858fc9614ef3dabd8696684cc3bc03a9c58ff",
    "config.json": "76d3ae4601ce939830b2517f4a6cadb86cc51316c3900af6b020b051c21a478c",
    "generation_config.json": "1da527824d81e07118facff437e03f2e24a23311e3bdeb2368973fe77e5f275c",
    "merges.txt": "8831e4f1a044471340f7c0a83d7bd71306a5b867e95fd870f74d0c5308a904d5",
    "model.safetensors": "79d6cbd4c98c7bbffe9db2edac07f56cd6637d0d5944b27f6c2b8353840323ea",
    "preprocessor_config.json": "45e120a4eda2c20c5d7f2ea9354e63536bf35e27aa573fb7cdf78017b378770d",
    "tokenizer_config.json": "4942d005604266809309cabc9f4e9cb89ce855d59b14681fdc0e1cc62ea26c4c",
    "vocab.json": "ca10d7e9fb3ed18575dd1e277a2579c16d108e32f27439684afa0e10b1440910"
}


def verify_qwen_files(model):
    for name, expected in QWEN_FILES.items():
        file = model / name
        if not file.is_file() or file.is_symlink():
            raise ValueError("Qwen model data is missing: " + name)
        digest = hashlib.sha256()
        with file.open("rb") as stream:
            for block in iter(lambda: stream.read(4 * 1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() != expected:
            # Allow the next explicit installation to re-download this file.
            file.unlink()
            raise ValueError("Qwen model checksum failed; retry installation: " + name)


def download_model(repository, model, revision="master", files=None):
    from modelscope import snapshot_download
    from modelscope.hub.callback import ProgressCallback

    # The hub instantiates one callback per file, potentially on parallel
    # threads. Show ONE active file's real bytes, never a made-up overall %.
    output = sys.stdout
    lock = threading.Lock()
    active = {}
    completed = 0
    last_report = 0.0

    def report(force=False, finished=None):
        nonlocal last_report
        now = time.monotonic()
        if not force and now - last_report < 0.3:
            return
        last_report = now
        current = max(active.values(), key=lambda row: row["total"], default=finished)
        value = {"filesDone": completed, "activeFiles": len(active),
                 "file": "", "bytes": 0, "total": 0}
        if current:
            value.update(current)
        print("ANYDIVE_INSTALL_PROGRESS " + json.dumps(value, ensure_ascii=False),
              file=output, flush=True)

    class InstallProgress(ProgressCallback):
        def __init__(self, filename, file_size):
            super().__init__(filename, file_size)
            with lock:
                active[id(self)] = {"file": Path(filename).name[:140], "bytes": 0,
                                    "total": max(0, int(file_size or 0))}
                report(force=True)

        def update(self, size):
            with lock:
                row = active.get(id(self))
                if row is None:
                    return
                row["bytes"] += max(0, int(size))
                if row["total"]:
                    row["bytes"] = min(row["bytes"], row["total"])
                report()

        def end(self):
            nonlocal completed
            with lock:
                row = active.pop(id(self), None)
                if row is not None:
                    completed += 1
                    report(force=True, finished=row)

    # Keep dependency prints off the structured progress pipe.
    with redirect_stdout(sys.stderr):
        kwargs = {"allow_file_pattern": list(files)} if files else {}
        snapshot_download(repository, revision=revision, local_dir=str(model),
                          progress_callbacks=[InstallProgress], **kwargs)


def main():
    if len(sys.argv) != 4 or sys.argv[1] not in ("download", "verify") or sys.argv[2] not in ("asr", "qwen3-asr", "tts"):
        raise ValueError("Invalid installer operation")
    phase, mode, directory = sys.argv[1:]
    root = Path(directory)
    if not root.is_absolute() or not root.is_dir():
        raise ValueError("Invalid install directory")
    model = root / "model"
    if phase == "download":
        if mode == "qwen3-asr":
            download_model("Qwen/Qwen3-ASR-0.6B", model, QWEN_REVISION, QWEN_FILES)
            verify_qwen_files(model)
            return
        repository = ("iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online"
                      if mode == "asr" else "FunAudioLLM/Fun-CosyVoice3-0.5B-2512")
        download_model(repository, model)
        return
    os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", CUDA_VISIBLE_DEVICES="")
    import socket
    connect, connect_ex = socket.socket.connect, socket.socket.connect_ex

    def offline(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6):
            raise OSError("Model verification does not download missing files")
        return connect(self, address)

    socket.socket.connect = offline

    def offline_ex(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6):
            raise OSError("Model verification does not download missing files")
        return connect_ex(self, address)

    socket.socket.connect_ex = offline_ex
    if mode == "qwen3-asr":
        verify_qwen_files(model)
        import numpy as np
        from mlx_qwen3_asr import Session
        engine = Session(model=str(model))
        state = engine.init_streaming(language=None, sample_rate=16000,
                                      chunk_size_sec=0.8, max_context_sec=15.0,
                                      max_new_tokens=512, reuse_window_prefix=True)
        engine.feed_audio(np.zeros(12800, dtype=np.float32), state)
        engine.finish_streaming(state)
        if not isinstance(state.text, str):
            raise ValueError("Qwen streaming API did not return text")
    else:
        import torch
        torch.set_num_threads(2)
    if mode == "asr":
        import numpy as np
        from funasr import AutoModel
        engine = AutoModel(model=str(model), device="cpu", ncpu=2,
                           disable_update=True, disable_pbar=True, local_files_only=True,
                           trust_remote_code=False)
        engine.generate(input=np.zeros(9600, dtype=np.float32), cache={}, is_final=True,
                        chunk_size=[0, 10, 5], encoder_chunk_look_back=4,
                        decoder_chunk_look_back=1)
    elif mode == "tts":
        sys.path.insert(0, str(root / "CosyVoice"))
        sys.path.insert(0, str(root / "CosyVoice" / "third_party" / "Matcha-TTS"))
        from cosyvoice.cli.cosyvoice import AutoModel
        AutoModel(model_dir=str(model), load_trt=False, load_vllm=False, fp16=False)
    print("Local model loading check passed. No microphone or voice recording was used.")


if __name__ == "__main__":
    main()
