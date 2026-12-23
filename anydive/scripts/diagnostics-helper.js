const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");

// Official GitHub CLI release, pinned and verified before extraction. Only
// internal macOS builds with an explicit upload destination contain this tool.
const version = "2.108.0";
const hashes = {
  arm64: "1d64e18a3b08c9c22109179b4c7e71efee59851afdcf36a67f0dbedbb77dc509",
  x64: "6cbee34b495083414c5d24539741b1cd0628ac96f8ee1007ca205f1a4a3f50c4",
};

async function readArchive(arch) {
  const local = process.env.ANYDIVE_GH_ARCHIVE;
  if (local) {
    const data = fs.readFileSync(local);
    if (data.length > 20 * 1024 * 1024)
      throw Error("Unexpected GitHub CLI archive size.");
    return data;
  }
  const name = `gh_${version}_macOS_${arch === "x64" ? "amd64" : arch}`;
  const response = await fetch(
    `https://github.com/cli/cli/releases/download/v${version}/${name}.zip`,
    { signal: AbortSignal.timeout(600000) },
  );
  if (
    !response.ok ||
    Number(response.headers.get("content-length")) > 20 * 1024 * 1024
  )
    throw Error("Could not download the pinned GitHub CLI helper.");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 20 * 1024 * 1024)
      throw Error("Unexpected GitHub CLI archive size.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function installHelper(resources, arch) {
  if (process.platform !== "darwin" || !hashes[arch])
    throw Error("Unsupported diagnostic helper platform.");
  const name = `gh_${version}_macOS_${arch === "x64" ? "amd64" : arch}`;
  const archive = await readArchive(arch);
  if (createHash("sha256").update(archive).digest("hex") !== hashes[arch])
    throw Error("GitHub CLI checksum mismatch.");
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-gh-"));
  try {
    const zip = path.join(temp, "gh.zip");
    const extracted = path.join(temp, "extracted");
    fs.writeFileSync(zip, archive);
    execFileSync("/usr/bin/ditto", ["-x", "-k", zip, extracted]);
    const base = fs.existsSync(path.join(extracted, name))
      ? path.join(extracted, name)
      : extracted;
    const binary = path.join(base, "bin", "gh");
    const actual = execFileSync("/usr/bin/lipo", ["-archs", binary], {
      encoding: "utf8",
    }).trim();
    if (actual !== (arch === "x64" ? "x86_64" : "arm64"))
      throw Error("Unexpected GitHub CLI architecture.");
    fs.copyFileSync(binary, path.join(resources, "gh"));
    fs.chmodSync(path.join(resources, "gh"), 0o755);
    fs.copyFileSync(
      path.join(base, "LICENSE"),
      path.join(resources, "GitHub-CLI-LICENSE.txt"),
    );
    fs.writeFileSync(
      path.join(resources, "GitHub-CLI-NOTICE.txt"),
      `GitHub CLI ${version}\nhttps://github.com/cli/cli\nMIT License; see GitHub-CLI-LICENSE.txt.\nOfficial release archive SHA256: ${hashes[arch]}\nUsed for the user-authorized GitHub device login and private diagnostic uploads.\n`,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = { installHelper, version, hashes };
