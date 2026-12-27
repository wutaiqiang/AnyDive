"""Explicit installer only. Inference never imports or launches this module."""
import os
import sys
from pathlib import Path


def main():
    if len(sys.argv) != 4 or sys.argv[1] not in ("download", "verify") or sys.argv[2] not in ("asr", "tts"):
        raise ValueError("Invalid installer operation")
    phase, mode, directory = sys.argv[1:]
    root = Path(directory)
    if not root.is_absolute() or not root.is_dir():
        raise ValueError("Invalid install directory")
    model = root / "model"
    if phase == "download":
        from modelscope import snapshot_download
        repository = ("iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online"
                      if mode == "asr" else "FunAudioLLM/Fun-CosyVoice3-0.5B-2512")
        snapshot_download(repository, revision="master", local_dir=str(model))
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
