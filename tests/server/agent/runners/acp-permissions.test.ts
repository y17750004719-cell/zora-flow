import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  allowAcpPermission,
  answerPermission,
  pathWithinWorkspace,
} from "../../../../apps/server/src/agent/runners/acp/permissions.js";

it("allows ordinary colon searches while rejecting unsafe URLs", async () => {
  for (const query of [
    "site:openai.com codex",
    "filetype:pdf",
    "React: hooks guide",
    "error: TS2307",
  ])
    expect(
      await allowAcpPermission({
        toolCall: { name: "WebSearch", rawInput: { query } },
      }),
    ).toBe(true);
  for (const query of [
    "file:///etc/passwd",
    "data:text/html,unsafe",
    "javascript:alert(1)",
    "vbscript :x",
    "blob:https://example.com",
    "gopher://example.com/",
    "http://127.0.0.1/",
    "http://[::1]/",
  ])
    expect(
      await allowAcpPermission({
        toolCall: { name: "WebSearch", rawInput: { query } },
      }),
    ).toBe(false);
  for (const key of ["link", "endpoint"])
    expect(
      await allowAcpPermission({
        toolCall: {
          name: "WebSearch",
          rawInput: { [key]: "site:example.com" },
        },
      }),
    ).toBe(false);
});

it("validates nested URL fields and URLs embedded in text", async () => {
  for (const input of [
    { NeStEd: [{ URI: "http://127.0.0.1/" }] },
    { URLS: ["https://example.com", "http://192.168.1.1/"] },
    { query: "read https://example.com and http://localhost/secret" },
    { query: "open gopher://example.com/" },
    { HREF: "data:text/html,unsafe" },
    { target: "not a URL" },
  ])
    expect(
      await allowAcpPermission({
        toolCall: { name: "WebSearch", rawInput: input },
      }),
    ).toBe(false);
  for (const input of [
    { query: "search https://example.com/path now" },
    {
      nested: [{ UrI: "https://example.com/" }],
      URLS: ["https://example.org/"],
    },
    { query: "ordinary search" },
  ])
    expect(
      await allowAcpPermission({
        toolCall: { name: "WebSearch", rawInput: input },
      }),
    ).toBe(true);
});

it("rejects private hosts, nested URLs, unsafe schemes and unexpected kinds", async () => {
  for (const url of [
    "http://localhost",
    "http://127.0.0.1:3001",
    "http://[::1]",
    "http://169.254.169.254",
    "http://10.0.0.1",
    "http://192.168.1.1",
    "http://[::ffff:7f00:1]",
    "ftp://example.com",
  ]) {
    expect(
      await allowAcpPermission({
        toolCall: { name: "WebFetch", rawInput: { nested: { uri: url } } },
      }),
    ).toBe(false);
  }
  expect(
    await allowAcpPermission({
      toolCall: {
        name: "WebFetch",
        rawInput: { urls: ["https://example.com", "gopher://example.com"] },
      },
    }),
  ).toBe(false);
  expect(
    await allowAcpPermission({ toolCall: { name: "WebSearch", kind: "read" } }),
  ).toBe(false);
  expect(
    await allowAcpPermission({
      toolCall: {
        name: "WebFetch",
        kind: "fetch",
        rawInput: { urls: ["https://example.com"] },
      },
    }),
  ).toBe(true);
});

it("allows only read-only web tools with safe URLs", async () => {
  for (const name of [
    "WebSearch",
    "search_web",
    "web_search",
    "google_web_search",
    "WebFetch",
    "web_fetch",
    "read_url_content",
  ]) {
    expect(await allowAcpPermission({ toolCall: { name } })).toBe(true);
  }
  expect(await allowAcpPermission({ toolCall: { kind: "fetch" } })).toBe(true);
  for (const toolCall of [
    { name: "WebFetch", rawInput: { Url: "file:///etc/passwd" } },
    {
      name: "WebFetch",
      rawInput: { nested: { target: "file:///etc/passwd" } },
    },
    { name: "WebFetch", rawInput: { url: "https://user:pass@example.com/" } },
    { name: "WebSearch", kind: "execute" },
    { name: "WebSearch", kind: "delete" },
    { name: "WebSearch", locations: [{ path: "/tmp/a" }] },
    { name: "grep", kind: "search" },
  ])
    expect(await allowAcpPermission({ toolCall })).toBe(false);
});

it("only selects offered one-shot approvals and fails closed", () => {
  const request = {
    sessionId: "s",
    toolCall: { toolCallId: "t" },
    options: [
      { optionId: "a", kind: "allow_once" },
      { optionId: "r", kind: "reject_once" },
    ],
  };
  expect(answerPermission(request, true)).toEqual({
    outcome: { outcome: "selected", optionId: "a" },
  });
  expect(answerPermission(request, false)).toEqual({
    outcome: { outcome: "selected", optionId: "r" },
  });
  expect(
    answerPermission(
      { ...request, options: [{ optionId: "a", kind: "allow_always" }] },
      true,
    ),
  ).toEqual({ outcome: { outcome: "cancelled" } });
  expect(answerPermission({}, true)).toEqual({
    outcome: { outcome: "cancelled" },
  });
});

it("rejects traversal, symlink escapes and nonexistent targets", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-acp-perm-"));
  try {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await writeFile(join(workspace, "inside"), "ok");
    await writeFile(join(root, "outside"), "no");
    await symlink(join(root, "outside"), join(workspace, "escape"));
    expect(
      await allowAcpPermission({
        toolCall: { name: "mcp__zora_canvas__inspect_canvas" },
      }),
    ).toBe(true);
    expect(await allowAcpPermission({ toolCall: { name: "read_file" } })).toBe(
      false,
    );
    expect(
      await allowAcpPermission(
        {
          toolCall: {
            kind: "edit",
            locations: [{ path: join(workspace, "inside") }],
          },
        },
        workspace,
      ),
    ).toBe(true);
    expect(
      await allowAcpPermission(
        {
          toolCall: {
            kind: "edit",
            locations: [{ path: join(workspace, "escape") }],
          },
        },
        workspace,
      ),
    ).toBe(false);
    expect(
      await allowAcpPermission(
        {
          toolCall: {
            kind: "execute",
            locations: [{ path: join(workspace, "inside") }],
          },
        },
        workspace,
      ),
    ).toBe(false);
    expect(
      await pathWithinWorkspace(workspace, join(workspace, "inside")),
    ).toBe(true);
    expect(
      await pathWithinWorkspace(workspace, join(workspace, "escape")),
    ).toBe(false);
    expect(
      await allowAcpPermission(
        {
          toolCall: {
            kind: "edit",
            locations: [{ path: join(workspace, "new", "nested", "file") }],
          },
        },
        workspace,
      ),
    ).toBe(true);
    expect(
      await allowAcpPermission(
        {
          toolCall: {
            kind: "read",
            locations: [{ path: join(workspace, "new") }],
          },
        },
        workspace,
      ),
    ).toBe(false);
    await symlink(root, join(workspace, "outside-dir"));
    for (const path of [
      join(root, "new"),
      join(workspace, "outside-dir", "new"),
      join(workspace, "escape"),
    ]) {
      expect(
        await allowAcpPermission(
          { toolCall: { kind: "edit", locations: [{ path }] } },
          workspace,
        ),
      ).toBe(false);
    }
    expect(
      await allowAcpPermission({
        toolCall: {
          kind: "edit",
          locations: [{ path: join(workspace, "new", "file") }],
        },
      }),
    ).toBe(false);
    expect(await pathWithinWorkspace(workspace, join(root, "outside"))).toBe(
      false,
    );
    expect(
      await pathWithinWorkspace(workspace, join(workspace, "missing")),
    ).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
