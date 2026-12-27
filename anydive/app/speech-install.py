"""Explicit installer only. Inference never imports or launches this module."""
import os
import json
import threading
import time
from contextlib import redirect_stdout
import sys
from pathlib import Path


def download_model(repository, model):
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
        snapshot_download(repository, revision="master", local_dir=str(model),
                          progress_callbacks=[InstallProgress])


def main():
    if len(sys.argv) != 4 or sys.argv[1] not in ("download", "verify") or sys.argv[2] not in ("asr", "tts"):
        raise ValueError("Invalid installer operation")
    phase, mode, directory = sys.argv[1:]
    root = Path(directory)
    if not root.is_absolute() or not root.is_dir():
        raise ValueError("Invalid install directory")
    model = root / "model"
    if phase == "download":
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
    else:
        sys.path.insert(0, str(root / "CosyVoice"))
        sys.path.insert(0, str(root / "CosyVoice" / "third_party" / "Matcha-TTS"))
        from cosyvoice.cli.cosyvoice import AutoModel
        AutoModel(model_dir=str(model), load_trt=False, load_vllm=False, fp16=False)
    print("Local model loading check passed. No microphone or voice recording was used.")


if __name__ == "__main__":
    main()
