#!/usr/bin/env python3
"""Explicit optional local speech installation. Never run by opening Settings.

Online: python3 install-local-speech.py --install
Offline: python3 install-local-speech.py --install --offline /path/to/bundle
A bundle contains wheels/, the three ASR files and the Kokoro archive below.
All model bytes are verified before use. Python 3.10–3.13; no sudo/Homebrew required.
"""
import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import venv

ASR = "sherpa-onnx-streaming-paraformer-bilingual-zh-en"
REVISION = "8e40c43232a1c5c66c82111efc5820d3accca11b"
ASR_FILES = {
    "encoder.int8.onnx": "81a70226a8934e6ed92aa1d4fc486b428b5398e2f2619ed4897b7294cab90e9a",
    "decoder.int8.onnx": "f3cca9f77bb9d93c8fcbfb63ae617b6b1ee96818df3aa3b151c40658fe38594f",
    "tokens.txt": "59aba8873a2ed1e122c25fee421e25f283b63290efbde85c1f01a853d83cb6e6",
}
KOKORO = "kokoro-int8-multi-lang-v1_1"
KOKORO_SHA = "259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c"
SENSEVOICE = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
SENSEVOICE_REVISION = "2365baeacb507f821a0c8120fcee3d484dba7a07"
SENSEVOICE_FILES = {
    "model.int8.onnx": "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
    "tokens.txt": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
}
MELO = "vits-melo-tts-zh_en"
MELO_REVISION = "a0d5c6a264c0ef92d70d8661d8cc502d79627cd6"
MELO_FILES = {
    "LICENSE": "88a50e5a02bbc2a5c2f084dc19da751aa97b1690f5fda76cd8005c8634d1ca70",
    "date.fst": "eb8aa079ae3cb81d8f4404992f39d61a0cb990947512b5b8d1e54d1f6980e718",
    "dict/hmm_model.utf8": "f17790586ac86dd048c8adffed052c4bd2b28ed0682972c1275e59040c0589a7",
    "dict/idf.utf8": "dbd1e03d72b2263cc8d84a4304ed77677eed9e7deaf43a1a5133bbba9733b535",
    "dict/jieba.dict.utf8": "3043b77068e09c9904f27cad82f12b6ebe9dbdb5aeff3b25e45ab7f9c1122b55",
    "dict/pos_dict/char_state_tab.utf8": "28b7be1dd7369766a51445af4d42e9a2ba4bf374c13be5bc1ca7721e27271dbb",
    "dict/pos_dict/prob_emit.utf8": "c33c4cb7edf3b3a5947df7209b6e9f267eae1f21335d9e2bd2521ea07105457a",
    "dict/pos_dict/prob_start.utf8": "13623ea0e9300bdb597cb2da28770b7b385d6c0098d66e516083fb01b6bd5d96",
    "dict/pos_dict/prob_trans.utf8": "f22363e2307408293d180c6f9f6b5cb75879d52f722f7764fa2d3d0ae2400236",
    "dict/stop_words.utf8": "b788b8a939d2e2fe079abd579ea98f12f9fb84370bfd0dddd81bb9381f7ab42c",
    "dict/user.dict.utf8": "495bbf49270408a1234690e1e6a97328f30a482a7a72aa769e8a12e8714b0c62",
    "lexicon.txt": "7236884b02435ac5d10cf69b4be40a61b45aa676b5300f0e412f185748fee528",
    "model.int8.onnx": "f085f5079e05f039b800aeb542f5253c26a303211b0c6465d0d9387977855a63",
    "new_heteronym.fst": "ca14b2127e27baa571664e4bb791e143e7425f56a6bc29db08d74f97e6aa4e29",
    "number.fst": "743f402181fcfebf76cc2f0546b71fa26476e626fbe4e460fb7b4c3a7a8bd5bd",
    "phone.fst": "1ac2b6fa56b1442320c4de7db08353bab8963a2b57f365eebcdd3a2d3562f8d7",
    "tokens.txt": "d18664a7e12bd7ea1022ddaf951e534e136815016c5a809d6b64156bffb4369d"
}


def digest(file):
    value = hashlib.sha256()
    with file.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def obtain(name, url, sha, cache, offline):
    target = cache / name
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.is_file() and digest(target) == sha:
        return target
    temp = cache / (name + ".partial")
    try:
        if offline:
            shutil.copyfile(offline / name, temp)
        else:
            print("Downloading", name, flush=True)
            started = time.monotonic()
            with urllib.request.urlopen(url, timeout=30) as response, temp.open("wb") as out:
                size = 0
                for chunk in iter(lambda: response.read(1024 * 1024), b""):
                    size += len(chunk)
                    if time.monotonic() - started > 900:
                        raise TimeoutError("Download exceeded 15 minutes: " + name)
                    if size > 1024 * 1024 * 1024:
                        raise ValueError("Download exceeds size limit")
                    out.write(chunk)
        if digest(temp) != sha:
            raise ValueError("Checksum mismatch: " + name)
        temp.replace(target)
        return target
    finally:
        temp.unlink(missing_ok=True)


def extract(archive, destination, model=KOKORO):
    with tarfile.open(archive, "r:bz2") as tar:
        members, total = [], 0
        for item in tar:
            parts = PurePosixPath(item.name).parts
            if (not parts or parts[0] != model or ".." in parts
                    or item.name.startswith("/") or not (item.isdir() or item.isfile())):
                raise ValueError("Unsafe model archive member")
            total += item.size
            if total > 2 * 1024**3 or len(members) >= 10000:
                raise ValueError("Model archive too large")
            members.append(item)
        # Extract manually: no links, traversal, ownership or permission restoration.
        for item in members:
            target = destination.joinpath(*PurePosixPath(item.name).parts)
            if item.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(item) as source, target.open("xb") as out:
                    shutil.copyfileobj(source, out)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--install", action="store_true", help="explicitly install runtime/models")
    parser.add_argument("--offline", type=Path, help="use only this bundle, never network")
    parser.add_argument("--root", type=Path, default=Path.home() / ".anydive/speech")
    parser.add_argument("--asr", choices=["paraformer", "sensevoice", "all", "none"], default="paraformer")
    parser.add_argument("--tts", choices=["kokoro", "melo", "all", "none"], default="kokoro")
    args = parser.parse_args()
    if not args.install:
        parser.print_help()
        return
    if not (3, 10) <= sys.version_info[:2] < (3, 14):
        raise SystemExit("Use Python 3.10–3.13 for these pinned runtime wheels.")
    os.umask(0o077)
    root = args.root.expanduser().resolve()
    cache, models = root / "downloads", root / "models"
    cache.mkdir(parents=True, exist_ok=True)
    models.mkdir(parents=True, exist_ok=True)
    environment = root / "venv"
    if not (environment / "bin/python3").is_file():
        venv.EnvBuilder(with_pip=True).create(environment)
    python = str(environment / "bin/python3")
    command = [python, "-m", "pip", "install", "--disable-pip-version-check", "--only-binary=:all:"]
    if args.offline:
        command += ["--no-index", "--find-links", str(args.offline / "wheels")]
    else:
        command += ["--index-url", "https://pypi.org/simple"]
    subprocess.run(command + ["sherpa-onnx==2.0.4", "numpy==2.2.6"], check=True)
    for choice, model, revision, files in [
        ("paraformer", ASR, REVISION, ASR_FILES),
        ("sensevoice", SENSEVOICE, SENSEVOICE_REVISION, SENSEVOICE_FILES),
    ]:
        if args.asr not in (choice, "all"):
            continue
        asr = models / model
        if asr.is_symlink():
            raise ValueError("Refusing to replace a symlink")
        asr.mkdir(exist_ok=True)
        # SenseVoice and Paraformer both have tokens.txt; never share a cache
        # or offline bundle path for different model vocabularies.
        model_cache = cache if choice == "paraformer" else cache / choice
        model_cache.mkdir(exist_ok=True)
        offline = args.offline if choice == "paraformer" or not args.offline else args.offline / choice
        for name, sha in files.items():
            url = f"https://huggingface.co/csukuangfj/{model}/resolve/{revision}/{name}"
            source = obtain(name, url, sha, model_cache, offline)
            temp = asr / (name + ".partial")
            shutil.copyfile(source, temp)
            temp.replace(asr / name)
        print("ASR:", asr)
    if args.tts in ("melo", "all"):
        target = models / MELO
        if target.is_symlink():
            raise ValueError("Refusing to replace a symlink")
        with tempfile.TemporaryDirectory(dir=models) as tmp:
            staging = Path(tmp) / MELO
            for name, sha in MELO_FILES.items():
                source = obtain(name, f"https://huggingface.co/csukuangfj/{MELO}/resolve/{MELO_REVISION}/{name}", sha, cache / "melo", args.offline / "melo" if args.offline else None)
                output = staging / name
                output.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, output)
            if target.exists():
                if target.is_symlink():
                    raise ValueError("Refusing to replace a symlink")
                shutil.rmtree(target)
            staging.replace(target)
        print("TTS:", target)
    for choice, model, sha in [("kokoro", KOKORO, KOKORO_SHA)]:
        if args.tts not in (choice, "all"):
            continue
        archive = obtain(model + ".tar.bz2", f"https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/{model}.tar.bz2", sha, cache, args.offline)
        with tempfile.TemporaryDirectory(dir=models) as tmp:
            staging = Path(tmp)
            extract(archive, staging, model)
            target = models / model
            if target.exists():
                # Only replace the managed, exact folder; never an arbitrary path.
                if target.is_symlink():
                    raise ValueError("Refusing to replace a symlink")
                shutil.rmtree(target)
            (staging / model).replace(target)
        print("TTS:", target)
    print("Installed. Select the same local engines in Settings; check availability and preview.")
    print("Python:", python)
    print("Existing engines remain selectable. No audio is uploaded by these engines.")


if __name__ == "__main__":
    main()
