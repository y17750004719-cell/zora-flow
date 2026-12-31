import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  copyManifest,
  extractZip,
  integrationDir,
  packZip,
  readJson,
  verifyBundle,
} from "./zip-utils.mjs";

export async function packRelease(delivery) {
  const { values } = parseArgs({
    options: {
      source: { type: "string", default: delivery.integrationDir },
      out: { type: "string" },
      "out-dir": { type: "string" },
      tag: { type: "string", default: delivery.releaseTag },
      repo: { type: "string", default: "y17750004719-cell/zora-flow" },
      "write-release-json": { type: "boolean" },
    },
  });
  if (
    (delivery.lockTag && values.tag !== delivery.releaseTag) ||
    !/^(?!\.)[\w.-]+$/.test(values.tag) ||
    !/^[\w-]+\/[\w.-]+$/.test(values.repo)
  ) {
    throw new Error("Invalid release tag or repository");
  }
  if (values.out && values["out-dir"])
    throw new Error("Use only one output directory option");

  const source = resolve(values.source);
  const output = resolve(values["out-dir"] ?? values.out ?? delivery.output);
  console.log(delivery.verifyBundle(source));
  const manifest = await readJson(join(source, "version.json"));
  const asset = `${values.tag}.zip`;
  const zip = await packZip(source, manifest.files);
  const staging = await mkdtemp(join(tmpdir(), "open-pencil-pack-"));
  try {
    const stagedArchive = join(staging, asset);
    await writeFile(stagedArchive, zip);
    const archive = await readFile(stagedArchive);
    await delivery.copyManifest(source, staging);
    await extractZip(archive, staging, manifest.files);
    console.log(delivery.verifyBundle(staging));

    const metadata = {
      schemaVersion: 1,
      upstreamTag: manifest.tag,
      upstreamCommit: manifest.commit,
      releaseTag: values.tag,
      asset,
      repo: values.repo,
      archiveBytes: archive.length,
      archiveSha256: createHash("sha256").update(archive).digest("hex"),
      fileCount: Object.keys(manifest.files).length,
      unpackedBytes: Object.values(manifest.files).reduce(
        (sum, file) => sum + file.bytes,
        0,
      ),
    };
    const json = `${JSON.stringify(metadata, null, 2)}\n`;
    await mkdir(output, { recursive: true });
    const publish = await mkdtemp(join(output, ".open-pencil-pack-"));
    try {
      await writeFile(join(publish, asset), archive);
      await writeFile(
        join(publish, `${asset}.sha256`),
        `${metadata.archiveSha256}  ${asset}\n`,
      );
      await rename(join(publish, asset), join(output, asset));
      await rename(
        join(publish, `${asset}.sha256`),
        join(output, `${asset}.sha256`),
      );
    } finally {
      await rm(publish, { recursive: true, force: true });
    }
    if (values["write-release-json"]) {
      const index = await mkdtemp(join(source, ".open-pencil-index-"));
      try {
        await writeFile(join(index, "release.json"), json);
        await rename(join(index, "release.json"), join(source, "release.json"));
      } finally {
        await rm(index, { recursive: true, force: true });
      }
    }
    console.log(json.trim());
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  packRelease({
    integrationDir,
    verifyBundle,
    copyManifest,
    releaseTag: "open-pencil-web-v0.19.0-zora-r1",
    output: "tmp/open-pencil-release",
  }).catch((error) => {
    console.error(
      "OpenPencil packaging failed:",
      error.stderr?.trim() || error.message,
    );
    process.exitCode = 1;
  });
}
