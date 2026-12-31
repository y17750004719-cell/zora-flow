import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { Agent, request as httpsRequest } from "node:https";
import { basename, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { connect as connectTls } from "node:tls";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, parseEnv } from "node:util";
import {
  copyManifest,
  extractZip,
  integrationDir,
  readJson,
  verifyBundle,
} from "./zip-utils.mjs";

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const assetHosts = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
const idleTimeout = 10_000;

export function trustedAssetUrl(location, previous) {
  const url = new URL(location, previous);
  if (
    url.protocol !== "https:" ||
    !assetHosts.has(url.hostname) ||
    url.username ||
    url.password ||
    url.port
  ) {
    throw new Error("Untrusted GitHub Release download URL");
  }
  return url;
}

function hasReleaseDigest(release) {
  return (
    typeof release?.archiveSha256 === "string" &&
    /^[a-f0-9]{64}$/.test(release.archiveSha256) &&
    !/^([a-f0-9])\1{63}$/.test(release.archiveSha256)
  );
}

async function launcherSettings(target, delivery) {
  // A --target fixture has its own .env.local and cannot read the live workspace's.
  const envPath = join(
    target === delivery.integrationDir ? repoRoot : target,
    ".env.local",
  );
  let local;
  try {
    local = parseEnv(await readFile(envPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    local = {};
  }
  return {
    override: Boolean(
      process.env[delivery.overrideEnv] || local[delivery.overrideEnv],
    ),
    skip:
      process.env[delivery.skipEnv] === "1" || local[delivery.skipEnv] === "1",
  };
}

async function autoSkipReason(target, delivery) {
  const settings = await launcherSettings(target, delivery);
  if (settings.override) return `${delivery.overrideEnv} is set`;
  if (settings.skip) return `${delivery.skipEnv}=1`;
  try {
    await stat(join(target, "dist", "index.html"));
    return "the local bundle already exists";
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  try {
    if (hasReleaseDigest(await readJson(join(target, "release.json"))))
      return null;
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  return "release metadata has no usable archive SHA-256";
}

function releaseUrl(release, manifest, delivery) {
  const files = Object.values(manifest.files);
  if (
    release?.schemaVersion !== 1 ||
    release.upstreamTag !== manifest.tag ||
    release.upstreamCommit !== manifest.commit ||
    release.fileCount !== files.length ||
    release.unpackedBytes !==
      files.reduce((sum, file) => sum + file.bytes, 0) ||
    !Number.isSafeInteger(release.archiveBytes) ||
    release.archiveBytes <= 0 ||
    release.archiveBytes > 0xffffffff ||
    !hasReleaseDigest(release) ||
    typeof release.releaseTag !== "string" ||
    !/^(?!\.)[\w.-]+$/.test(release.releaseTag) ||
    (delivery.releaseTag && release.releaseTag !== delivery.releaseTag) ||
    release.asset !== `${release.releaseTag}.zip` ||
    typeof release.repo !== "string" ||
    !/^[\w-]+\/[\w.-]+$/.test(release.repo) ||
    /\/\.{1,2}$/.test(release.repo)
  ) {
    throw new Error(
      "release.json contains invalid or stale metadata for version.json",
    );
  }
  return trustedAssetUrl(
    `https://github.com/${release.repo}/releases/download/${release.releaseTag}/${release.asset}`,
  );
}

function proxyFor(url) {
  const bypass = process.env.NO_PROXY ?? process.env.no_proxy ?? "";
  const excluded = bypass.split(/[,\s]+/).some((entry) => {
    const [host, port] = entry.toLowerCase().split(":");
    if (port && port !== "443") return false;
    if (host === "*") return true;
    if (host?.startsWith("."))
      return url.hostname.endsWith(host) || url.hostname === host.slice(1);
    if (host?.startsWith("*.")) return url.hostname.endsWith(host.slice(1));
    return host === url.hostname;
  });
  if (excluded) return null;
  const configured =
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy;
  if (!configured) return null;
  const proxy = new URL(configured);
  if (!["http:", "https:"].includes(proxy.protocol)) {
    throw new Error("Proxy URL must use http:// or https://");
  }
  return proxy;
}

function requestOptions(url, signal) {
  const proxy = proxyFor(url);
  if (!proxy) return { signal, agent: false };
  const agent = new Agent();
  agent.createConnection = (_options, callback) => {
    const authority = `${url.hostname}:443`;
    const headers = { Host: authority };
    if (proxy.username || proxy.password) {
      const credentials = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`;
      headers["Proxy-Authorization"] =
        `Basic ${Buffer.from(credentials).toString("base64")}`;
    }
    const request = proxy.protocol === "https:" ? httpsRequest : httpRequest;
    const connect = request(proxy, {
      method: "CONNECT",
      path: authority,
      headers,
      signal,
      agent: false,
    });
    connect.once("error", callback);
    connect.setTimeout(idleTimeout, () =>
      connect.destroy(new Error("Proxy CONNECT timed out")),
    );
    connect.once("connect", (response, socket, head) => {
      connect.removeListener("error", callback);
      if (response.statusCode !== 200 || head.length) {
        socket.destroy();
        callback(
          new Error(`Proxy CONNECT failed (HTTP ${response.statusCode})`),
        );
        return;
      }
      callback(null, connectTls({ socket, servername: url.hostname }));
    });
    connect.end();
  };
  return { signal, agent };
}

async function saveArchive(stream, part, expected, signal) {
  let count = 0;
  const hash = createHash("sha256");
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      count += chunk.length;
      if (count > expected.archiveBytes) {
        callback(new Error("Archive byte count exceeds release.json"));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(stream, meter, createWriteStream(part, { flags: "wx" }), {
    signal,
  });
  if (count !== expected.archiveBytes)
    throw new Error("Archive byte count differs from release.json");
  if (hash.digest("hex") !== expected.archiveSha256)
    throw new Error("Archive SHA-256 differs from release.json");
}

async function downloadArchive(initialUrl, part, release) {
  let url = initialUrl;
  const signal = AbortSignal.timeout(60_000);
  for (let redirects = 0; redirects <= 5; redirects++) {
    const options = requestOptions(url, signal);
    try {
      const response = await new Promise((resolveResponse, reject) => {
        const request = httpsRequest(url, options, resolveResponse);
        request.once("error", reject);
        request.setTimeout(idleTimeout, () =>
          request.destroy(new Error("GitHub download timed out")),
        );
        request.end();
      });
      const { statusCode, headers } = response;
      if ([301, 302, 303, 307, 308].includes(statusCode)) {
        response.destroy();
        if (!headers.location || redirects === 5)
          throw new Error("Invalid GitHub download redirect");
        url = trustedAssetUrl(headers.location, url);
        continue;
      }
      if (statusCode !== 200) {
        response.destroy();
        const hint = [401, 403, 404].includes(statusCode)
          ? ` If you have access, run gh release download ${release.releaseTag} --repo ${release.repo} --pattern ${release.asset}, then install with --file.`
          : "";
        throw new Error(`GitHub download failed (HTTP ${statusCode}).${hint}`);
      }
      await saveArchive(response, part, release, signal);
      return;
    } finally {
      options.agent?.destroy?.();
    }
  }
}

async function replaceBundle(target, stage) {
  const lock = join(target, ".open-pencil-swap");
  const dist = join(target, "dist");
  const backup = join(target, `dist.prev-${basename(stage)}`);
  await mkdir(lock);
  try {
    let backedUp = false;
    try {
      await rename(dist, backup);
      backedUp = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    try {
      await rename(join(stage, "dist"), dist);
    } catch (error) {
      if (backedUp) {
        try {
          await rename(backup, dist);
        } catch (rollbackError) {
          throw new Error(
            `Swap failed: ${error.message}. Rollback failed: ${rollbackError.message}. Original bundle is at ${backup}; on Windows stop Zora with stop.bat before restoring it.`,
          );
        }
      }
      throw error;
    }
    if (backedUp) await rm(backup, { recursive: true });
  } catch (error) {
    if (["EBUSY", "EPERM", "EACCES"].includes(error.code)) {
      throw new Error(
        `${error.message}. Stop Zora with stop.bat on Windows, then retry.`,
      );
    }
    throw error;
  } finally {
    await rm(lock, { recursive: true });
  }
}

function alreadyInstalled(target, delivery) {
  try {
    console.log(delivery.verifyBundle(target));
    console.log(`${delivery.name} bundle is already installed.`);
    return true;
  } catch (error) {
    if (error.status !== 1) throw error;
    return false;
  }
}

export async function installBundle(delivery) {
  const args = process.argv.slice(2);
  // pnpm forwards an explicit separator to the script.
  if (args[0] === "--") args.shift();
  const { values } = parseArgs({
    args,
    options: {
      auto: { type: "boolean" },
      "check-auto": { type: "boolean" },
      file: { type: "string" },
      force: { type: "boolean" },
      target: { type: "string", default: delivery.integrationDir },
    },
  });
  const target = resolve(values.target);
  if (values.auto || values["check-auto"]) {
    const reason = await autoSkipReason(target, delivery);
    if (values["check-auto"]) {
      if (reason) process.exitCode = 1;
      return;
    }
    if (reason) {
      console.log(`${delivery.name} auto-install skipped: ${reason}.`);
      return;
    }
  }

  const manifest = await readJson(join(target, "version.json"));
  const release = await readJson(join(target, "release.json"));
  const url = releaseUrl(release, manifest, delivery);
  if (!values.file && !values.force && alreadyInstalled(target, delivery))
    return;

  const stage = await mkdtemp(
    join(target, `.${basename(resolve(delivery.integrationDir))}-install-`),
  );
  try {
    const part = join(stage, `${release.asset}.part`);
    if (values.file) {
      await saveArchive(createReadStream(values.file), part, release);
      if (!values.force && alreadyInstalled(target, delivery)) return;
    } else {
      await downloadArchive(url, part, release);
    }
    await delivery.copyManifest(target, stage);
    await extractZip(await readFile(part), stage, manifest.files);
    console.log(delivery.verifyBundle(stage));
    await replaceBundle(target, stage);
    console.log(`${delivery.name} bundle installed.`);
    if (!values.auto && (await launcherSettings(target, delivery)).override) {
      console.log(
        `${delivery.overrideEnv} still overrides the default bundle. Remove the override and restart Zora to use this installation.`,
      );
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  installBundle({
    integrationDir,
    verifyBundle,
    copyManifest,
    name: "OpenPencil",
    overrideEnv: "ZORA_OPEN_PENCIL_DIR",
    skipEnv: "ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL",
  }).catch((error) => {
    console.error(
      "OpenPencil installation failed:",
      error.stderr?.trim() || error.message,
    );
    console.error("Retry manually with: pnpm open-pencil:install");
    process.exitCode = 1;
  });
}
