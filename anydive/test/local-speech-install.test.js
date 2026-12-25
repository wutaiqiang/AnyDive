const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const python = spawnSync("python3", ["--version"]);
test(
  "explicit speech installer rejects archive traversal/links and offline checksum mismatches",
  { skip: python.status !== 0 },
  () => {
    const script = path.join(__dirname, "../scripts/install-local-speech.py");
    const result = spawnSync(
      "python3",
      [
        "-c",
        `
import importlib.util, io, pathlib, tarfile, tempfile, hashlib
spec=importlib.util.spec_from_file_location('installer', ${JSON.stringify(script)})
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory() as root:
 r=pathlib.Path(root)
 for name, link in [('../escape',False),(m.KOKORO+'/link',True),('/tmp/escape',False)]:
  archive=r/'bad.tar.bz2'
  with tarfile.open(archive,'w:bz2') as t:
   item=tarfile.TarInfo(name)
   if link:item.type=tarfile.SYMTYPE;item.linkname='/tmp'
   t.addfile(item,io.BytesIO(b''))
  try:m.extract(archive,r/'out')
  except ValueError:pass
  else:raise AssertionError('unsafe archive accepted')
 bundle=r/'bundle';bundle.mkdir();(bundle/'fixture').write_bytes(b'VALID')
 cache=r/'cache';cache.mkdir()
 result=m.obtain('fixture','https://must-not-be-called',hashlib.sha256(b'VALID').hexdigest(),cache,bundle)
 assert result.read_bytes()==b'VALID'
 try:m.obtain('fixture','https://must-not-be-called','0'*64,cache,bundle)
 except ValueError:pass
 else:raise AssertionError('wrong checksum accepted')
 assert not (cache/'fixture.partial').exists()
print('safe offline install passed')
`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /passed/);
  },
);
