import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startOpenPencilStaticServer } from "../../../apps/server/src/features/editors/open-pencil-static-server.js";

const html =
  "<!doctype html><html><head><title>OpenPencil</title></head></html>";
const digest = (bytes: string | Buffer) => ({
  bytes: Buffer.byteLength(bytes),
  sha256: createHash("sha256").update(bytes).digest("hex"),
});
const embedRoute = "/_zora/themes/embed.css";
let root: string;
let close: (() => Promise<void>) | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "open-pencil-embed-"));
  const patch = await readFile(
    new URL(
      "../../../integrations/open-pencil/patches/noto-sans-sc-offline.patch",
      import.meta.url,
    ),
  );
  await mkdir(join(root, "dist"));
  await mkdir(join(root, "patches"));
  const files = {
    "index.html": html,
    "NotoSansSC-VF.ttf": "font",
    "NotoSansSC-OFL.txt": "license",
    LICENSE: "license",
  };
  await Promise.all(
    Object.entries(files).map(([name, content]) =>
      writeFile(join(root, "dist", name), content),
    ),
  );
  await writeFile(join(root, "patches/noto-sans-sc-offline.patch"), patch);
  await writeFile(
    join(root, "version.json"),
    JSON.stringify({
      tag: "v0.19.0",
      embedVersion: "0.19.0",
      commit: "67542b8ea4c1311acab0dc5c2ff3a8d8a0c34294",
      patch: digest(patch),
      files: Object.fromEntries(
        Object.entries(files).map(([name, content]) => [name, digest(content)]),
      ),
    }),
  );
});
afterEach(async () => {
  await close?.();
  close = undefined;
  await rm(root, { recursive: true, force: true });
});

async function start(
  embedThemePath?: string,
  systemFonts?: Parameters<
    typeof startOpenPencilStaticServer
  >[0]["systemFonts"],
) {
  const warn = vi.fn();
  const server = await startOpenPencilStaticServer({
    root,
    port: 0,
    coi: false,
    warn,
    ...(embedThemePath ? { embedThemePath } : {}),
    ...(systemFonts ? { systemFonts } : {}),
  });
  close = server.close;
  expect(server.status.available).toBe(true);
  return { origin: server.status.origin, warn };
}

it.each(["light", "dark"])(
  "serves embedded %s with theme set before assets",
  async (mode) => {
    const { origin } = await start();
    const url = `${origin}/?zoraTheme=1&zoraEmbed=1&zoraMode=${mode}`;
    const response = await fetch(url);
    const body = await response.text();
    expect(body).toContain(
      `<head><script>localStorage.setItem("open-pencil:theme","${mode}")</script><title>`,
    );
    expect(body).toContain("/_zora/themes/dark.css");
    expect(body).toContain(embedRoute);
    const head = await fetch(url, { method: "HEAD" });
    expect(head.headers.get("content-length")).toBe(
      String(Buffer.byteLength(body)),
    );
    expect(await head.text()).toBe("");
    const css = await fetch(`${origin}${embedRoute}`);
    expect(css.headers.get("content-type")).toContain("text/css");
    const style = await css.text();
    expect(
      [...style.matchAll(/data-test-id="([^"]+)"/g)].map((match) => match[1]),
    ).toEqual([
      "properties-tab-ai",
      "chat-panel",
      "chat-panel",
      "floating-chat",
      "editor-toggle-chat",
      "tabbar-agent",
      "mobile-ribbon-ai",
      "mobile-drawer-ai",
      "ai-setup-dialog",
      "settings-section-ai",
      "settings-ai-panel",
      "settings-run-ai-setup",
      "toolbar",
    ]);
    expect(style).toContain("translate: -50% 0 !important");
    expect(style).toContain("transform: none !important");
  },
);

it("keeps unmodified routes byte-identical and rejects missing theme paths", async () => {
  const { origin } = await start();
  const rootResponse = await fetch(`${origin}/`);
  expect(Buffer.from(await rootResponse.arrayBuffer())).toEqual(
    Buffer.from(html),
  );
  expect((await fetch(`${origin}/_zora/themes/..`)).status).toBe(404);
  expect(await (await fetch(`${origin}/?zoraMode=dark`)).text()).toBe(html);
  const embed = await (
    await fetch(`${origin}/?zoraEmbed=1&zoraMode=invalid`)
  ).text();
  expect(embed).toContain(embedRoute);
  expect(embed).not.toContain("<script>");
});

it("injects a same-origin local font bridge only for the embedded entry", async () => {
  const systemFonts = {
    listFamilies: vi.fn().mockResolvedValue({
      families: [
        {
          family: "Songti SC",
          faces: [
            {
              id: "0123456789abcdef0123",
              family: "Songti SC",
              style: "Regular",
              postscriptName: null,
            },
          ],
        },
      ],
    }),
    formatById: vi.fn().mockResolvedValue("ttf"),
    loadFaceBytesById: vi
      .fn()
      .mockResolvedValue(new Uint8Array([0, 1, 0, 0, ...new Array(8).fill(0)])),
  } as unknown as Parameters<
    typeof startOpenPencilStaticServer
  >[0]["systemFonts"];
  const { origin } = await start(undefined, systemFonts);
  const embedded = await (await fetch(`${origin}/?zoraEmbed=1`)).text();
  expect(embedded).toContain(
    '<script src="/_zora/local-fonts-bridge.js"></script>',
  );
  expect(await (await fetch(`${origin}/`)).text()).toBe(html);
  const script = await fetch(`${origin}/_zora/local-fonts-bridge.js`);
  expect(script.status).toBe(200);
  const bridge = await script.text();
  expect(
    bridge.indexOf("postscriptName:f.postscriptName||f.family"),
  ).toBeLessThan(
    bridge.indexOf("data.filter(f=>!names||names.includes(f.postscriptName))"),
  );
  expect(script.headers.get("cross-origin-resource-policy")).toBe(
    "same-origin",
  );
  const bridgeWindow = { queryLocalFonts: undefined as unknown };
  runInNewContext(bridge, {
    window: bridgeWindow,
    fetch: (url: string | URL) => fetch(new URL(String(url), String(origin))),
  });
  await expect(
    (bridgeWindow.queryLocalFonts as (options: object) => Promise<unknown[]>)({
      postscriptNames: ["Songti SC"],
    }),
  ).resolves.toMatchObject([{ postscriptName: "Songti SC" }]);
  expect(
    (await fetch(`${origin}/_zora/fonts/file?id=0123456789abcdef0123`)).status,
  ).toBe(200);
  expect(
    (await fetch(`${origin}/_zora/fonts/catalog`, { method: "POST" })).status,
  ).toBe(405);
  expect(
    (
      await fetch(`${origin}/_zora/fonts/catalog`, {
        headers: { "sec-fetch-site": "cross-site" },
      })
    ).status,
  ).toBe(403);
});

it("serves the existing blank FIG template for the workspace draft bridge", async () => {
  const { origin } = await start();
  const response = await fetch(`${origin}/_zora/templates/blank.fig`);
  const template = await readFile(
    new URL(
      "../../../integrations/open-pencil/templates/blank-v0.19.0.fig",
      import.meta.url,
    ),
  );
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(template);
});

it("warns about missing embed CSS and still serves working legacy CSS", async () => {
  const { origin, warn } = await start(join(root, "missing.css"));
  const response = await fetch(`${origin}/?zoraEmbed=1&zoraMode=light`);
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).toContain("/_zora/themes/dark.css");
  expect(body).not.toContain(embedRoute);
  expect((await fetch(`${origin}${embedRoute}`)).status).toBe(404);
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining("zora-embed.css"),
    expect.objectContaining({ code: "ENOENT" }),
  );
});
