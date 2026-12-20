import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create as tar } from "tar";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  SkillImportError,
  detectImportSource,
  importFromGitHub,
  importFromTarballUrl,
  importSkillFromUrl,
  parseSkillManifest,
} from "../../../../apps/server/src/features/skills/skill-import-service.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("skill import service", () => {
  it("parses valid manifests and reports malformed frontmatter", () => {
    expect(
      parseSkillManifest(
        `\n---\nname: demo\ndescription: A demo\nversion: "1.0"\nmetadata:\n  team: core\n---\n# Demo`,
      ),
    ).toMatchObject({ name: "demo", description: "A demo", version: "1.0" });
    for (const source of ["", "---\nname: demo", "---\n---\nbody"]) {
      expect(() => parseSkillManifest(source)).toThrow(SkillImportError);
    }
    expect(() =>
      parseSkillManifest("---\nname: demo\ndescription: [\n---"),
    ).toThrow(/YAML parse error/);
    expect(() => parseSkillManifest("---\nname: demo\n---\nbody")).toThrow(
      /description/,
    );
  });

  it("detects supported URL sources and rejects unsupported URLs", async () => {
    expect(detectImportSource("https://github.com/acme/skill")).toBe("github");
    expect(
      detectImportSource("https://registry.npmjs.org/acme/-/acme-1.0.0.tgz"),
    ).toBe("npm-tarball");
    expect(detectImportSource("https://example.com/skill.zip")).toBe("zip");
    expect(detectImportSource("not a URL")).toBe("unknown");
    await expect(
      importSkillFromUrl("https://example.com/skill.zip"),
    ).rejects.toMatchObject({
      code: "unsupported_source",
    });
  });

  it("imports a GitHub skill and collects text assets recursively", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              name: "SKILL.md",
              path: "SKILL.md",
              type: "file",
              download_url: "https://raw/skill",
              size: 10,
            },
            {
              name: "scripts",
              path: "scripts",
              type: "dir",
              download_url: null,
              size: 0,
            },
            {
              name: "assets",
              path: "assets",
              type: "dir",
              download_url: null,
              size: 0,
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response("---\nname: demo\ndescription: Demo\n---\n# Demo", {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              name: "run.py",
              path: "scripts/run.py",
              type: "file",
              download_url: "https://raw/run",
              size: 2,
            },
            {
              name: "logo.png",
              path: "scripts/logo.png",
              type: "file",
              download_url: "https://raw/logo",
              size: 2,
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("print('ok')", { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            {
              name: "notes.md",
              path: "assets/notes.md",
              type: "file",
              download_url: "https://raw/notes",
              size: 2,
            },
          ]),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("notes", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await importFromGitHub(
      "https://github.com/acme/demo/tree/main",
    );
    expect(result.manifest.name).toBe("demo");
    expect(result.files).toEqual([
      {
        filePath: "scripts/run.py",
        content: "print('ok')",
        mimeType: "text/x-python",
      },
      {
        filePath: "assets/notes.md",
        content: "notes",
        mimeType: "text/markdown",
      },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("maps GitHub failures to import errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("", {
            status: 404,
            statusText: "Not Found",
          }),
      ),
    );
    await expect(
      importFromGitHub("https://github.com/acme/missing"),
    ).rejects.toMatchObject({
      code: "github_fetch_error",
    });
  });
});

const manifest = "---\nname: demo\ndescription: A demo\n---\n# Demo";
const archiveUrl = "https://registry.npmjs.org/demo/-/demo-1.0.0.tgz";

it("streams a regular npm tarball and applies the byte limit even to skipped files", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-skill-tar-"));
  try {
    await mkdir(join(root, "package/scripts"), { recursive: true });
    await writeFile(join(root, "package/SKILL.md"), manifest);
    await writeFile(join(root, "package/scripts/run.sh"), "echo demo");
    const entry = join(root, "package/unrelated.bin");
    const readArchive = async () =>
      new Uint8Array(
        await tar({ cwd: root, gzip: true }, ["package"]).concat(),
      );
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await writeFile(entry, Buffer.alloc(2 * 1024 * 1024));
    const file = await readArchive();
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < file.length; i += 67)
              controller.enqueue(file.subarray(i, i + 67));
            controller.close();
          },
        }),
      ),
    );
    await expect(importFromTarballUrl(archiveUrl)).resolves.toMatchObject({
      skillContent: manifest,
      files: [{ filePath: "scripts/run.sh", content: "echo demo" }],
    });
    await writeFile(entry, Buffer.alloc(2 * 1024 * 1024 + 1));
    fetchMock.mockResolvedValueOnce(new Response(await readArchive()));
    await expect(importFromTarballUrl(archiveUrl)).rejects.toMatchObject({
      code: "import_budget_exceeded",
    });
    fetchMock.mockResolvedValueOnce(
      new Response(file.subarray(0, Math.floor(file.length / 2))),
    );
    await expect(importFromTarballUrl(archiveUrl)).rejects.toMatchObject({
      code: "tarball_extract_error",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("shares the directory and file limits over the GitHub traversal", async () => {
  const item = (name: string, type = "dir", path = name) => ({
    name,
    type,
    path,
    size: 0,
    download_url: "https://raw.test/skill",
  });
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([
        item("SKILL.md", "file"),
        item("scripts"),
        item("assets"),
      ]),
    )
    .mockResolvedValueOnce(new Response(manifest))
    .mockResolvedValueOnce(
      Response.json(
        Array.from({ length: 127 }, (_, index) =>
          item(`sub-${index}`, "dir", `scripts/sub-${index}`),
        ),
      ),
    );
  vi.stubGlobal("fetch", fetchMock);
  await expect(
    importFromGitHub("https://github.com/acme/demo"),
  ).rejects.toMatchObject({ code: "import_budget_exceeded" });
  expect(fetchMock).toHaveBeenCalledTimes(3);

  fetchMock
    .mockReset()
    .mockResolvedValueOnce(
      Response.json([item("SKILL.md", "file"), item("assets")]),
    )
    .mockResolvedValueOnce(new Response(manifest))
    .mockResolvedValueOnce(
      Response.json(
        Array.from({ length: 500 }, (_, index) =>
          item(`asset-${index}.png`, "file", `assets/asset-${index}.png`),
        ),
      ),
    );
  await expect(
    importFromGitHub("https://github.com/acme/demo"),
  ).rejects.toMatchObject({ code: "import_budget_exceeded" });
});

it("applies one deadline to a stalled response body and cancels its upstream reader", async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  const fetchMock = vi
    .fn()
    .mockResolvedValue(new Response(new ReadableStream({ cancel })));
  vi.stubGlobal("fetch", fetchMock);
  const result = expect(importFromTarballUrl(archiveUrl)).rejects.toMatchObject(
    { code: "import_timeout" },
  );
  await vi.advanceTimersByTimeAsync(60_000);
  await result;
  expect(fetchMock.mock.calls[0]?.[1]?.signal.aborted).toBe(true);
  expect(cancel).toHaveBeenCalledOnce();
});

it("distinguishes an upstream interruption from archive validation", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error("connection closed"));
          },
        }),
      ),
    ),
  );
  await expect(importFromTarballUrl(archiveUrl)).rejects.toMatchObject({
    code: "import_interrupted",
  });
});
