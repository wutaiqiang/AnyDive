"""Inspect publicly downloadable WeType metadata; never run vendor code.

The artifact contains integration metadata and matching resource/symbol names.
It deliberately excludes the downloaded application and its executable code.
"""
import hashlib
import json
from pathlib import Path
import plistlib
import re
import subprocess
import tempfile
import urllib.request
import zipfile

REPORT = Path('wetype-report')
REPORT.mkdir(exist_ok=True)
URL = 'https://download.weread.qq.com/app/wxkb/mac/3.0.4/WeType_3.0.4_702.zip'
EXPECTED = '1622d096fec66566c1c1c67bf81bda7c8ad3a64dbf90f7b5cdf75c3a322e4898'
MATCH = re.compile(r'voice|speech|dictat|record|transcri|hotkey|shortcut|fnkey|fn.?a\b|audio|asr|urlscheme|deeplink|录音|語音|语音|听写|聽寫|快捷|速记|轉寫|转写', re.I)


def command(*args):
    p = subprocess.run(args, capture_output=True, text=True, errors='replace', timeout=90)
    return p.stdout + p.stderr


def download(url, dest):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req, timeout=90) as res, dest.open('wb') as out:
        while chunk := res.read(1024 * 1024):
            out.write(chunk)


def integration_details(binary):
    """Limit disassembly to entry dispatch and transcript presentation methods."""
    raw_symbols = command('nm', '-j', '-arch', 'arm64', str(binary)).splitlines()
    symbols = [s for s in raw_symbols if s.startswith('_$s6WeType') and re.search(
        r'AppDelegate|InputController|VoiceRecorder(URLEntrance|TranscriptBuffer|TranscriptTextView|SessionStore|Window)|ShortcutKeyMonitor', s)]
    demangled = subprocess.run(
        ['xcrun', 'swift-demangle', '--compact'], input='\n'.join(symbols),
        capture_output=True, text=True, timeout=60).stdout.splitlines()
    pairs = list(zip(symbols, demangled))
    (REPORT / 'integration-symbols.json').write_text(json.dumps(pairs, ensure_ascii=False, indent=2))
    targets = []
    for symbol, desc in pairs:
        if re.search(r'thunk|closure|descriptor|offset|metadata|destroy|copy|witness|getter|setter|modify|deinit|subscript', desc):
            continue
        if re.search(r'VoiceRecorderURLEntrance.*init|AppDelegate\.(handle.*[Uu][Rr][Ll]|.*[Aa]rgument|application.*open:)|InputController\.openVoice|VoiceRecorderSessionStore\.(saveLocalSessionToDisk|directoryURL)|VoiceRecorderTranscriptBuffer\.(update|snapshot)|VoiceRecorderTranscriptTextView\.init', desc):
            targets.append((symbol, desc))
    excerpts = {}
    for symbol, desc in targets[:24]:
        print('Inspecting entry method:', desc, flush=True)
        proc = subprocess.Popen(['otool', '-arch', 'arm64', '-tvV', '-p', symbol, str(binary)],
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        lines, started = [], False
        try:
            for line in proc.stdout:
                if line.strip() == symbol + ':':
                    started = True
                elif started and line.rstrip().endswith(':') and not re.match(r'^[0-9a-f]{16}\s', line):
                    break
                if started:
                    lines.append(line.rstrip())
                    if len(lines) >= 1100:
                        break
        finally:
            proc.terminate()
            proc.wait(timeout=10)
        excerpts[desc] = lines
    (REPORT / 'entry-dispatch.json').write_text(json.dumps(excerpts, ensure_ascii=False, indent=2))


try:
    with tempfile.TemporaryDirectory(prefix='wetype-inspect-') as tmp:
        tmp = Path(tmp)
        package = tmp / 'WeType.zip'
        print('Downloading official WeType 3.0.4 (702) package', flush=True)
        download(URL, package)
        actual = hashlib.file_digest(package.open('rb'), 'sha256').hexdigest()
        (REPORT / 'provenance.json').write_text(json.dumps({
            'url': URL, 'sha256': actual, 'expected': EXPECTED,
            'bytes': package.stat().st_size, 'installed': False, 'launched': False,
        }, indent=2))
        if actual != EXPECTED:
            raise RuntimeError('Official package checksum differs from pinned Homebrew metadata')
        root = tmp / 'unpacked'
        with zipfile.ZipFile(package) as archive:
            for entry in archive.infolist():
                if not (root / entry.filename).resolve().is_relative_to(root.resolve()):
                    raise RuntimeError('Unsafe archive path')
            archive.extractall(root)
        files = sorted(p for p in root.rglob('*') if p.is_file())
        (REPORT / 'files.txt').write_text('\n'.join(str(p.relative_to(root)) for p in files))
        apps, resources, binaries = {}, {}, {}
        for p in files:
            name = str(p.relative_to(root))
            if p.name == 'Info.plist':
                try:
                    info = plistlib.loads(p.read_bytes())
                    apps[name] = info
                except Exception:
                    pass
            if p.suffix in ('.strings', '.stringsdict', '.plist', '.json', '.xml', '.sdef', '.js', '.html') and p.stat().st_size < 8_000_000:
                try:
                    data = plistlib.loads(p.read_bytes()) if p.suffix in ('.plist', '.strings', '.stringsdict') else None
                except Exception:
                    data = None
                if isinstance(data, dict):
                    selected = {k: v for k, v in data.items() if MATCH.search(k + ' ' + str(v))}
                    if selected:
                        resources[name] = selected
                else:
                    text = p.read_bytes().decode('utf-8', errors='ignore')
                    lines = [line[:1500] for line in text.splitlines() if MATCH.search(line)]
                    if lines:
                        resources[name] = lines[:500]
            with p.open('rb') as f:
                magic = f.read(4)
            if magic in (b'\xcf\xfa\xed\xfe', b'\xfe\xed\xfa\xcf', b'\xca\xfe\xba\xbe', b'\xca\xfe\xba\xbf'):
                print('Inspecting', name, flush=True)
                raw = p.read_bytes()
                strings = set()
                for match in re.finditer(rb'[\x20-\x7e\x80-\xff]{5,}', raw):
                    value = match.group().decode('utf-8', errors='ignore')
                    if len(value) < 2000 and MATCH.search(value):
                        strings.add(value)
                binaries[name] = {
                    'bytes': p.stat().st_size,
                    'libraries': command('otool', '-L', str(p)),
                    'entitlements': command('codesign', '-d', '--entitlements', ':-', str(p)),
                    'relevantStrings': sorted(strings),
                    'relevantSymbols': [line for line in command('nm', '-j', str(p)).splitlines() if MATCH.search(line)],
                }
                if name == 'WeType.app/Contents/MacOS/WeType':
                    integration_details(p)
                    all_strings = command('strings', '-a', str(p)).splitlines()
                    entries = [s for s in all_strings if not s.startswith(('_', '$', '/Volumes'))
                               and re.search(r'^--|^wetype|[Nn]otification|[Rr]ecorder|[Uu][Rr][Ll]|[Ff]n[ _+]', s)
                               and len(s) < 1000]
                    (REPORT / 'entry-strings.txt').write_text('\n'.join(sorted(set(entries))))
        (REPORT / 'bundles.json').write_text(json.dumps(apps, ensure_ascii=False, indent=2, default=str))
        (REPORT / 'resources.json').write_text(json.dumps(resources, ensure_ascii=False, indent=2, default=str))
        (REPORT / 'binaries.json').write_text(json.dumps(binaries, ensure_ascii=False, indent=2))
        try:
            download('https://z.weixin.qq.com/web/api/app_info', tmp / 'app-info.json')
            info = json.loads((tmp / 'app-info.json').read_text())
            (REPORT / 'official-mac-info.json').write_text(json.dumps(info.get('data', {}).get('mac', info), ensure_ascii=False, indent=2))
            (REPORT / 'official-platforms.json').write_text(json.dumps(info, ensure_ascii=False, indent=2))
        except Exception as error:
            (REPORT / 'website-error.txt').write_text(str(error))
        print('Static inspection complete; package is not included in the report artifact.', flush=True)
except Exception as error:
    (REPORT / 'error.txt').write_text(str(error))
    raise
