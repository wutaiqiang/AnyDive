const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const packs = [
  {
    name: "sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30",
    tag: "asr-models",
    size: 132634597,
    sha256: "5a2832047ea1f97dd0dc595b816c230c4bafad65cfc0341fa57517cadc50afd0",
    target: "asr",
    files: [
      "encoder.int8.onnx",
      "decoder.onnx",
      "joiner.int8.onnx",
      "tokens.txt",
      "test_wavs/0.wav",
      "README.md",
    ],
  },
  {
    name: "kokoro-int8-multi-lang-v1_1",
    tag: "tts-models",
    size: 147052523,
    sha256: "259c9c8bc906d6078e4e0570421885dabb68b539c2f970fcbb890a58eeaf3e9c",
    target: "tts",
    files: [
      "model.int8.onnx",
      "voices.bin",
      "tokens.txt",
      "lexicon-zh.txt",
      "lexicon-us-en.txt",
      "date-zh.fst",
      "number-zh.fst",
      "phone-zh.fst",
      "LICENSE",
      "README.md",
    ],
  },
];
async function digest(file) {
  const hash = createHash("sha256");
  for await (const chunk of require("node:fs").createReadStream(file))
    hash.update(chunk);
  return hash.digest("hex");
}
async function prepare(root = path.resolve(__dirname, "..")) {
  const destination = path.join(root, "assets/local-voice");
  const cache =
    process.env.ANYDIVE_VOICE_CACHE ||
    path.join(os.homedir(), ".cache/anydive-voice");
  await fs.mkdir(cache, { recursive: true });
  await fs.mkdir(destination, { recursive: true });
  for (const pack of packs) {
    const archive = path.join(cache, pack.name + ".tar.bz2");
    if ((await digest(archive).catch(() => "")) !== pack.sha256) {
      console.log("Downloading " + pack.name);
      const url = `https://github.com/k2-fsa/sherpa-onnx/releases/download/${pack.tag}/${pack.name}.tar.bz2`;
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15 * 60000),
      });
      if (!response.ok)
        throw Error("Voice pack download failed: " + response.status);
      const partial = archive + ".partial";
      let size = 0;
      const handle = await fs.open(partial, "w", 0o600);
      try {
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > pack.size) throw Error("Unexpected voice pack size.");
          await handle.write(chunk);
        }
      } finally {
        await handle.close();
      }
      if (size !== pack.size || (await digest(partial)) !== pack.sha256)
        throw Error("Voice pack checksum failed.");
      await fs.rename(partial, archive);
    }
    // Extract only fixed files from the verified upstream archive. No scripts,
    // executables, unused dictionaries or optional phonemizers are distributed.
    const temporary = await fs.mkdtemp(path.join(cache, "extract-"));
    try {
      const listing = execFileSync("tar", ["-tjf", archive], {
        encoding: "utf8",
        maxBuffer: 1024 * 1024,
      })
        .trim()
        .split("\n");
      const names = pack.files.map((file) => {
        const name = listing.find(
          (entry) => entry.replace(/^\.\//, "") === pack.name + "/" + file,
        );
        if (!name) throw Error("Missing voice model file: " + file);
        return name;
      });
      execFileSync("tar", ["-xjf", archive, "-C", temporary, ...names]);
      await fs.rm(path.join(destination, pack.target), {
        recursive: true,
        force: true,
      });
      for (const file of pack.files) {
        const source = path.join(temporary, pack.name, file);
        if (!(await fs.lstat(source)).isFile())
          throw Error("Invalid voice model file.");
        const target = path.join(destination, pack.target, file);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(source, target);
      }
    } finally {
      await fs.rm(temporary, { recursive: true, force: true });
    }
  }
  await fs.writeFile(
    path.join(destination, "manifest.json"),
    JSON.stringify({ runtime: "sherpa-onnx-node@2.0.4", packs }, null, 2) +
      "\n",
  );
  return destination;
}
if (require.main === module)
  prepare().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
module.exports = { prepare, packs, digest };
