import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  allowAcpPermission,
  answerPermission,
  pathWithinWorkspace,
} from "../../../../apps/server/src/agent/runners/acp/permissions.js";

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
