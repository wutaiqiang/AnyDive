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
        (REPORT / 'bundles.json').write_text(json.dumps(apps, ensure_ascii=False, indent=2, default=str))
        (REPORT / 'resources.json').write_text(json.dumps(resources, ensure_ascii=False, indent=2, default=str))
        (REPORT / 'binaries.json').write_text(json.dumps(binaries, ensure_ascii=False, indent=2))
        try:
            download('https://z.weixin.qq.com/web/api/app_info', tmp / 'app-info.json')
            info = json.loads((tmp / 'app-info.json').read_text())
            (REPORT / 'official-mac-info.json').write_text(json.dumps(info.get('data', {}).get('mac', info), ensure_ascii=False, indent=2))
        except Exception as error:
            (REPORT / 'website-error.txt').write_text(str(error))
        print('Static inspection complete; package is not included in the report artifact.', flush=True)
except Exception as error:
    (REPORT / 'error.txt').write_text(str(error))
    raise
