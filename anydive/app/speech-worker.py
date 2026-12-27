"""Opt-in, CPU-only local speech worker. JSONL over inherited pipes; no network.

Model installation is a separate, explicit user operation. This worker never
writes recordings/transcripts or speaker embeddings to disk.
"""
import base64
import json
import os
import queue
import sys
import threading
import time

MAX_LINE = 128 * 1024


def run(mode):
    # Third-party progress prints must not corrupt the protocol or expose text.
    output = os.fdopen(os.dup(sys.stdout.fileno()), "w", buffering=1)
    os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
    sys.stdout = sys.stderr
    lock = threading.Lock()

    def emit(value):
        with lock:
            output.write(json.dumps(value, ensure_ascii=True) + "\n")
            output.flush()

    # Fail closed if a nested model dependency tries to download anything.
    import socket
    connect, connect_ex = socket.socket.connect, socket.socket.connect_ex

    def offline(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6):
            raise OSError("Network is disabled in the local speech worker")
        return connect(self, address)

    def offline_ex(self, address):
        if self.family in (socket.AF_INET, socket.AF_INET6):
            raise OSError("Network is disabled in the local speech worker")
        return connect_ex(self, address)

    socket.socket.connect, socket.socket.connect_ex = offline, offline_ex
    try:
        raw = sys.stdin.readline(MAX_LINE + 1)
        init = json.loads(raw)
        if len(raw) > MAX_LINE or init.get("op") != "init":
            raise ValueError()
        settings = init["settings"]
        model_dir = settings["asrModel" if mode == "asr" else "ttsModel"]
        if not os.path.isabs(model_dir) or not os.path.isdir(model_dir):
            raise ValueError()
        if mode == "tts" and (not settings.get("voiceConsent") or not settings.get("promptText")):
            raise ValueError()
    except Exception:
        emit({"type": "error", "code": "config"})
        return
    try:
        import numpy as np
        import torch
        torch.set_num_threads(2)
        if mode == "asr":
            from scipy.signal import resample_poly
            from funasr import AutoModel
        else:
            repo = settings["cosyRepo"]
            if not os.path.isabs(repo) or not os.path.isdir(repo):
                raise ValueError()
            sys.path.insert(0, repo)
            sys.path.insert(0, os.path.join(repo, "third_party", "Matcha-TTS"))
            from cosyvoice.cli.cosyvoice import AutoModel
    except Exception:
        emit({"type": "error", "code": "dependency"})
        return
    try:
        if mode == "asr":
            model = AutoModel(model=model_dir, device="cpu", ncpu=2,
                              disable_update=True, disable_pbar=True,
                              local_files_only=True, trust_remote_code=False)
            # Validate/prewarm the actual streaming checkpoint before listening.
            model.generate(input=np.zeros(9600, dtype=np.float32), cache={},
                           is_final=True, chunk_size=[0, 10, 5],
                           encoder_chunk_look_back=4, decoder_chunk_look_back=1)
            sample_rate = 16000
        else:
            model = AutoModel(model_dir=model_dir, load_trt=False, load_vllm=False, fp16=False)
            prompt = settings["promptText"]
            if os.path.isfile(os.path.join(model_dir, "cosyvoice3.yaml")) and "<|endofprompt|>" not in prompt:
                prompt = "You are a helpful assistant.<|endofprompt|>" + prompt
            if not model.add_zero_shot_spk(prompt, settings["promptWav"], "anydive-local"):
                raise ValueError()
            sample_rate = int(model.sample_rate)
            if sample_rate not in (16000, 22050, 24000, 44100, 48000):
                raise ValueError()
        emit({"type": "ready", "sampleRate": sample_rate})
    except Exception:
        emit({"type": "error", "code": "model"})
        return

    commands = queue.Queue(maxsize=64)
    condition = threading.Condition()
    state = {"active": None, "credits": 0, "closed": False}

    def reader():
        try:
            while True:
                raw = sys.stdin.readline(MAX_LINE + 1)
                if not raw:
                    break
                if len(raw) > MAX_LINE:
                    raise ValueError()
                item = json.loads(raw)
                op = item.get("op")
                with condition:
                    if op in ("begin", "speak"):
                        state["active"] = (item["id"], item.get("generation"))
                        state["credits"] = 4
                    elif op == "cancel":
                        active = state["active"]
                        if active and ((mode == "tts" and active[0] == item.get("id")) or
                                       (mode == "asr" and active[1] < item.get("generation", -1))):
                            state["active"] = None
                    elif op == "credit":
                        if state["active"] == (item.get("id"), None):
                            state["credits"] = min(4, state["credits"] + 1)
                        condition.notify_all()
                        continue
                    condition.notify_all()
                commands.put_nowait(item)
        except Exception:
            emit({"type": "error", "code": "protocol"})
        finally:
            with condition:
                state["closed"] = True
                state["active"] = None
                condition.notify_all()

    threading.Thread(target=reader, daemon=True).start()

    def current(key):
        return not state["closed"] and state["active"] == key

    cache, buffered, transcript = {}, bytearray(), ""

    def recognize(data, final, key):
        nonlocal transcript
        pcm = np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768.0
        # NativeDictation supplies 24 kHz PCM; the model requires 16 kHz.
        audio = resample_poly(pcm, 2, 3) if len(pcm) else np.zeros(320, np.float32)
        result = model.generate(input=audio, cache=cache, is_final=final,
                                chunk_size=[0, 10, 5], encoder_chunk_look_back=4,
                                decoder_chunk_look_back=1)
        if not current(key):
            return
        fragment = result[0].get("text", "") if result else ""
        if not isinstance(fragment, str):
            raise ValueError()
        transcript = (transcript + fragment)[:8000]
        emit({"type": "final" if final else "partial", "id": key[0],
              "generation": key[1], "text": transcript})

    while not state["closed"]:
        try:
            item = commands.get(timeout=0.2)
        except queue.Empty:
            continue
        key = (item.get("id"), item.get("generation"))
        if not current(key):
            continue
        try:
            if mode == "asr":
                if item["op"] == "begin":
                    cache, buffered, transcript = {}, bytearray(), ""
                elif item["op"] == "audio":
                    data = base64.b64decode(item["pcm"], validate=True)
                    if len(data) != 960:
                        raise ValueError()
                    buffered.extend(data)
                    emit({"type": "accepted", "id": key[0], "generation": key[1], "sequence": item["sequence"]})
                    while len(buffered) >= 28800 and current(key):
                        data = bytes(buffered[:28800])
                        del buffered[:28800]
                        recognize(data, False, key)
                elif item["op"] == "end":
                    recognize(bytes(buffered), True, key)
                    cache, buffered, transcript = {}, bytearray(), ""
            elif item["op"] == "speak":
                text = item["text"]
                if not isinstance(text, str) or len(text) > 12000:
                    raise ValueError()
                sequence = 0
                # Upstream streaming only supports natural speed. Do not turn
                # a saved system-voice rate into failed/unsupported synthesis.
                iterator = model.inference_zero_shot(text, "", "", zero_shot_spk_id="anydive-local", stream=True, speed=1.0)
                try:
                    for part in iterator:
                        if not current(key):
                            break
                        audio = part["tts_speech"].detach().cpu().numpy().reshape(-1)
                        if not np.isfinite(audio).all():
                            raise ValueError()
                        audio = np.clip(audio, -1, 1).astype("<f4")
                        size = (sample_rate + 9) // 10
                        for offset in range(0, len(audio), size):
                            deadline = time.monotonic() + 30
                            with condition:
                                while current(key) and state["credits"] == 0:
                                    remaining = deadline - time.monotonic()
                                    if remaining <= 0:
                                        raise TimeoutError()
                                    condition.wait(remaining)
                                if not current(key):
                                    break
                                state["credits"] -= 1
                            sequence += 1
                            emit({"type": "audio", "id": key[0], "sequence": sequence,
                                  "sampleRate": sample_rate,
                                  "pcm": base64.b64encode(audio[offset:offset + size].tobytes()).decode("ascii")})
                    if current(key):
                        emit({"type": "ended", "id": key[0]})
                finally:
                    iterator.close()
        except Exception:
            if current(key):
                emit({"type": "error", "code": "inference"})
                return


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("asr", "tts"):
        raise SystemExit(2)
    run(sys.argv[1])
