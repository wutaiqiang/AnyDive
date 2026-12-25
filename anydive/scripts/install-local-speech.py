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


def digest(file):
    value = hashlib.sha256()
    with file.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            value.update(block)
    return value.hexdigest()


def obtain(name, url, sha, cache, offline):
    target = cache / name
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


def extract(archive, destination):
    with tarfile.open(archive, "r:bz2") as tar:
        members, total = [], 0
        for item in tar:
            parts = PurePosixPath(item.name).parts
            if (not parts or parts[0] != KOKORO or ".." in parts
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
    asr = models / ASR
    asr.mkdir(exist_ok=True)
    for name, sha in ASR_FILES.items():
        url = f"https://huggingface.co/csukuangfj/{ASR}/resolve/{REVISION}/{name}"
        source = obtain(name, url, sha, cache, args.offline)
        temp = asr / (name + ".partial")
        shutil.copyfile(source, temp)
        temp.replace(asr / name)
    archive = obtain(KOKORO + ".tar.bz2", f"https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/{KOKORO}.tar.bz2", KOKORO_SHA, cache, args.offline)
    with tempfile.TemporaryDirectory(dir=models) as tmp:
        staging = Path(tmp)
        extract(archive, staging)
        target = models / KOKORO
        if target.exists():
            # Only replace the managed, exact folder; never an arbitrary path.
            if target.is_symlink():
                raise ValueError("Refusing to replace a symlink")
            shutil.rmtree(target)
        (staging / KOKORO).replace(target)
    print("Installed. Settings → local Paraformer / Kokoro; then check availability and preview.")
    print("Python:", python)
    print("ASR:", asr)
    print("TTS:", models / KOKORO)
    print("Existing engines remain selectable. No audio is uploaded by these engines.")


if __name__ == "__main__":
    main()
