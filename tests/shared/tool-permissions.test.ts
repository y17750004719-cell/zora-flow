import { describe, expect, it } from "vitest";
import {
  TOOL_PERMISSIONS,
  filterProhibitedTools,
  getToolPermission,
  isToolProhibited,
  isToolReadonly,
  isToolRequiresApproval,
} from "../../packages/shared/src/index.js";

describe("agent tool permissions", () => {
  it("registers ask_user as safe and read-only", () => {
    expect(getToolPermission("ask_user")).toEqual({
      readonly: true,
      requiresApproval: false,
      capabilities: [],
      riskLevel: "safe",
    });
    expect(isToolReadonly("ask_user")).toBe(true);
    expect(isToolRequiresApproval("ask_user")).toBe(false);
    expect(isToolProhibited("ask_user")).toBe(false);
    const question = { name: "ask_user" };
    expect(filterProhibitedTools([question, { name: "execute" }])).toEqual([
      question,
    ]);
  });
  it.each(["safe", "medium", "high", "prohibited"] as const)(
    "keeps approval independent of %s risk",
    (riskLevel) => {
      const original = TOOL_PERMISSIONS.read_file;
      expect(original).toBeDefined();
      if (!original) throw new Error("Missing read_file permission");
      TOOL_PERMISSIONS.read_file = {
        ...original,
        riskLevel,
        requiresApproval: true,
      };
      try {
        expect(isToolProhibited("read_file")).toBe(
          riskLevel === "high" || riskLevel === "prohibited",
        );
        expect(isToolRequiresApproval("read_file")).toBe(true);
      } finally {
        TOOL_PERMISSIONS.read_file = original;
      }
    },
  );

  it.each(["read_file", "generate_image", "unknown", "toString", "__proto__"])(
    "does not require approval for %s without an explicit flag",
    (name) => {
      expect(isToolRequiresApproval(name)).toBe(false);
    },
  );

  it.each([
    "execute",
    "bash",
    "shell",
    "run_command",
    "install_package",
    "write_file",
    "edit_file",
    "delete_file",
    "manipulate_canvas",
    "insert_canvas_element",
    "edit_image",
    "persist_sandbox_file",
    "unknown",
    "toString",
    "__proto__",
  ])("denies %s by default", (name) => {
    expect(isToolProhibited(name)).toBe(true);
  });

  it.each([
    "ls",
    "read_file",
    "glob",
    "grep",
    "project_search",
    "web_search",
    "web_fetch",
    "image_search",
    "link_preview",
    "inspect_canvas",
    "list_images",
    "view_images",
  ])("allows and labels %s as read-only", (name) => {
    expect(isToolProhibited(name)).toBe(false);
    expect(isToolReadonly(name)).toBe(true);
  });

  it.each(["generate_image", "generate_video"])(
    "allows %s as a generation exception",
    (name) => {
      expect(isToolProhibited(name)).toBe(false);
      expect(isToolReadonly(name)).toBe(false);
      expect(getToolPermission(name)?.requiresApproval).toBe(false);
    },
  );

  it("filters nameless provider tools and preserves allowed tool objects", () => {
    const read = { name: "read_file" };
    const webSearch = { name: "web_search" };
    const webFetch = { name: "web_fetch" };
    expect(
      filterProhibitedTools([
        read,
        webSearch,
        webFetch,
        { name: "execute" },
        { type: "code_interpreter" },
      ]),
    ).toEqual([read, webSearch, webFetch]);
    expect(filterProhibitedTools([read])[0]).toBe(read);
  });

  it("permits canvas writes only through media generation", () => {
    for (const name of [
      "insert_canvas_element",
      "update_canvas_element",
      "delete_canvas_element",
      "manipulate_canvas",
    ]) {
      expect(isToolProhibited(name)).toBe(true);
    }
    for (const name of ["generate_image", "generate_video"]) {
      expect(getToolPermission(name)?.capabilities).toContain("canvas.write");
    }
  });
});
