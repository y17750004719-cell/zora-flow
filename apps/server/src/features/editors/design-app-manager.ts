import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import {
  type DesignAppId,
  type DesignAppInfo,
  type GlobalOutboundProxyConfig,
  LOCAL_WORKSPACE_ID,
  type OpenPencilStatusResponse,
  designAppIdSchema,
} from "@zora/shared";
import { createSerialQueue } from "../../config/atomic-file-store.js";
import { PROJECT_ROOT } from "../../config/data-root.js";
import type { LocalClient } from "../../database/user.js";
import type { SystemFontService } from "../fonts/system-font-service.js";
import {
  loadEditorBundle,
  loadOpenPencilBundle,
  readBundleMetadata,
} from "./open-pencil-bundle.js";
import {
  startOpenPencilStaticServer,
  unavailableOpenPencil,
} from "./open-pencil-static-server.js";
import {
  photoCraftRequiredFiles,
  startPhotoCraftStaticServer,
} from "./photocraft-static-server.js";

const definitions = {
  "open-pencil": {
    env: "ZORA_OPEN_PENCIL",
    defaultPort: 3002,
    start: startOpenPencilStaticServer,
    load: loadOpenPencilBundle,
    capabilities: ["矢量设计", "Figma .fig 项目", "画布封面预览"],
    license: "OpenPencil MIT · Noto Sans SC SIL OFL 1.1",
  },
  photocraft: {
    env: "ZORA_PHOTOCRAFT",
    defaultPort: 3003,
    start: startPhotoCraftStaticServer,
    load: (root: string) => loadEditorBundle(root, photoCraftRequiredFiles),
    capabilities: ["分层图像精修", "选区生成式填充", "PhotoCraft .pcraft 项目"],
    license: "Atelier MIT · Apache 2.0 / MIT 依赖 · Noto Sans SC SIL OFL 1.1",
  },
} satisfies Record<DesignAppId, unknown>;

type StaticService = Awaited<ReturnType<typeof startOpenPencilStaticServer>>;
type Warn = (message: string, error?: unknown) => void;

export class DesignAppConflict extends Error {}

function runInstaller(
  script: string,
  proxy: GlobalOutboundProxyConfig,
  warn: Warn,
) {
  const env = { ...process.env };
  if (proxy.managed) {
    env.HTTPS_PROXY = proxy.enabled ? proxy.url : undefined;
    env.HTTP_PROXY = undefined;
    env.https_proxy = undefined;
    env.http_proxy = undefined;
  } else if (env.GLOBAL_AGENT_HTTP_PROXY) {
    env.HTTPS_PROXY = env.GLOBAL_AGENT_HTTP_PROXY;
  }
  return new Promise<void>((accept, reject) => {
    const child = spawn(process.execPath, [script, "--force"], {
      env,
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-2048);
    });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) accept();
      else {
        const details = proxy.url
          ? stderr.replaceAll(proxy.url, "[proxy]")
          : stderr;
        warn("Editor installer failed", {
          code,
          signal,
          details: details.trim(),
        });
        reject(new Error("安装运行包失败。请检查网络、代理和本地写入权限。"));
      }
    });
  });
}

export function createDesignAppManager(options: {
  client: Pick<LocalClient, "from">;
  getGlobalProxy: () => GlobalOutboundProxyConfig;
  warn: Warn;
  projectRoot?: string;
  environment?: NodeJS.ProcessEnv;
  systemFonts?: SystemFontService;
}) {
  const environment = options.environment ?? process.env;
  const root = options.projectRoot ?? PROJECT_ROOT;
  const serializeSettings = createSerialQueue();
  const entries = designAppIdSchema.options.map((id) => {
    const definition = definitions[id];
    const defaultRoot = join(root, "integrations", id);
    const directoryOverride =
      environment[`${definition.env}_DIR`]?.trim() || null;
    const portOverride = environment[`${definition.env}_PORT`]?.trim() || null;
    const parsed =
      portOverride && /^\d+$/.test(portOverride)
        ? Number(portOverride)
        : Number.NaN;
    const port =
      Number.isInteger(parsed) && parsed >= 0 && parsed <= 65535
        ? parsed
        : definition.defaultPort;
    if (portOverride && port !== parsed)
      options.warn(`${definition.env}_PORT 无效，使用 ${port}`);
    const bundleRoot = directoryOverride ?? defaultRoot;
    const info: DesignAppInfo = {
      id,
      enabled: true,
      state: "server_unavailable",
      port,
      url: null,
      version: null,
      releaseTag: null,
      upstreamCommit: null,
      shortCommit: null,
      fileCount: null,
      totalBytes: null,
      capabilities: definition.capabilities,
      license: definition.license,
      directoryOverride,
      portOverride,
      integrity: null,
      install: null,
    };
    return {
      info,
      bundleRoot,
      definition,
      port,
      queue: createSerialQueue(),
      active: undefined as StaticService | undefined,
      installTask: undefined as Promise<void> | undefined,
    };
  });
  type Entry = (typeof entries)[number];
  let closing = false;

  function find(id: DesignAppId) {
    const entry = entries.find(({ info }) => info.id === id);
    if (!entry) throw new Error(`Unknown design app: ${id}`);
    return entry;
  }

  async function readSettings() {
    const result = await options.client
      .from("workspace_settings")
      .select("design_apps")
      .eq("workspace_id", LOCAL_WORKSPACE_ID)
      .maybeSingle();
    if (result.error)
      throw new Error("无法读取设计应用设置。", { cause: result.error });
    const stored: unknown = result.data?.design_apps;
    return stored && typeof stored === "object" && !Array.isArray(stored)
      ? (stored as Record<string, unknown>)
      : {};
  }

  async function stop(entry: Entry) {
    await entry.active?.close();
    entry.active = undefined;
    entry.info.port = entry.port;
    entry.info.url = null;
  }

  async function verifyBundle(entry: Entry) {
    const { info, bundleRoot, definition } = entry;
    const metadata = await readBundleMetadata(bundleRoot, options.warn);
    Object.assign(info, metadata);
    info.shortCommit = info.upstreamCommit?.slice(0, 7) ?? null;
    info.fileCount = null;
    info.totalBytes = null;
    try {
      const bundle = await definition.load(bundleRoot);
      if (!bundle.root) {
        info.integrity = "missing";
        return;
      }
      const files = Object.values(bundle.manifest.files);
      info.fileCount = files.length;
      info.totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
      info.integrity = "passed";
    } catch (error) {
      info.integrity = "failed";
      options.warn(`Invalid ${info.id} bundle`, error);
    }
  }

  async function reconcile(entry: Entry, reload = false) {
    const { info, definition } = entry;
    if (reload || !info.enabled || info.integrity !== "passed")
      await stop(entry);
    if (!info.enabled) {
      info.state = "disabled";
    } else if (info.integrity !== "passed") {
      info.state =
        info.integrity === "missing" ? "missing_bundle" : "invalid_bundle";
    } else {
      if (!entry.active) {
        const service = await definition.start({
          root: entry.bundleRoot,
          port: entry.port,
          coi: environment[`${definition.env}_COI`] === "1",
          warn: options.warn,
          ...(info.id === "open-pencil" && options.systemFonts
            ? { systemFonts: options.systemFonts }
            : {}),
        });
        if (service.status.available) {
          entry.active = service;
          info.url = service.status.url;
          if (info.url) info.port = Number(new URL(info.url).port);
        } else if (service.status.reason === "invalid_manifest") {
          info.integrity = "failed";
        } else if (service.status.reason === "missing_bundle") {
          info.integrity = "missing";
        }
      }
      info.state = entry.active
        ? "running"
        : info.integrity === "failed"
          ? "invalid_bundle"
          : info.integrity === "missing"
            ? "missing_bundle"
            : "server_unavailable";
    }
  }

  function snapshot(entry: Entry): DesignAppInfo {
    return {
      ...entry.info,
      state: entry.installTask ? "installing" : entry.info.state,
    };
  }

  function ensureAvailable(entry: Entry) {
    if (closing || entry.installTask)
      throw new DesignAppConflict(
        closing ? "服务正在关闭。" : "运行包安装中，请稍候。",
      );
  }

  return {
    async initialize() {
      const stored = await readSettings();
      await Promise.all(
        entries.map((entry) =>
          entry.queue(async () => {
            entry.info.enabled = stored[entry.info.id] !== false;
            await verifyBundle(entry);
            await reconcile(entry);
          }),
        ),
      );
    },
    list: () => entries.map(snapshot),
    status(id: DesignAppId): OpenPencilStatusResponse {
      const { active, info } = find(id);
      if (!info.enabled) return unavailableOpenPencil("disabled");
      return (
        active?.status ??
        unavailableOpenPencil(
          info.state === "missing_bundle"
            ? "missing_bundle"
            : info.state === "invalid_bundle"
              ? "invalid_manifest"
              : "server_unavailable",
        )
      );
    },
    setEnabled(
      id: DesignAppId,
      enabled: boolean,
      ensureSettings: () => Promise<unknown>,
    ) {
      const entry = find(id);
      ensureAvailable(entry);
      return entry.queue(async () => {
        await serializeSettings(async () => {
          await ensureSettings();
          const stored = await readSettings();
          const result = await options.client
            .from("workspace_settings")
            .update({ design_apps: { ...stored, [id]: enabled } })
            .eq("workspace_id", LOCAL_WORKSPACE_ID)
            .single();
          if (result.error)
            throw new Error("无法保存设计应用设置。", { cause: result.error });
        });
        entry.info.enabled = enabled;
        if (enabled && !entry.active) await verifyBundle(entry);
        await reconcile(entry);
        return snapshot(entry);
      });
    },
    verify(id: DesignAppId) {
      const entry = find(id);
      ensureAvailable(entry);
      return entry.queue(async () => {
        await verifyBundle(entry);
        await reconcile(entry);
        return snapshot(entry);
      });
    },
    install(id: DesignAppId) {
      const entry = find(id);
      ensureAvailable(entry);
      if (entry.info.directoryOverride)
        throw new DesignAppConflict(
          "已配置自定义运行包目录，请在该目录内维护运行包。",
        );
      entry.info.install = {
        state: "installing",
        message: "正在下载并校验运行包…",
      };
      entry.installTask = entry.queue(async () => {
        try {
          await runInstaller(
            resolve(entry.bundleRoot, "scripts/install-bundle.mjs"),
            options.getGlobalProxy(),
            options.warn,
          );
          entry.info.install = {
            state: "verifying",
            message: "正在重验运行包并刷新服务…",
          };
          await verifyBundle(entry);
          await reconcile(entry, true);
          if (entry.info.integrity !== "passed")
            throw new Error("安装后的运行包校验未通过。");
          entry.info.install = {
            state: "succeeded",
            message:
              entry.info.state === "running"
                ? "运行包已安装，服务已就绪。"
                : entry.info.enabled
                  ? "运行包已安装，服务未能启动，请检查端口。"
                  : "运行包已安装，启用后即可使用。",
          };
        } catch (error) {
          options.warn(`Could not install ${id}`, error);
          entry.info.install = {
            state: "failed",
            message: "安装或热重载失败。请检查网络、运行包与端口后重试。",
          };
        } finally {
          entry.installTask = undefined;
        }
      });
      return snapshot(entry);
    },
    async close() {
      closing = true;
      await Promise.all(entries.map((entry) => entry.queue(() => stop(entry))));
    },
  };
}

export type DesignAppManager = ReturnType<typeof createDesignAppManager>;
