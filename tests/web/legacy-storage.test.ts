// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import {
  legacyStorageKey,
  readMigratedStorageItem,
  removeMigratedStorageItem,
  writeMigratedStorageItem,
} from "@/lib/legacy-storage";

describe("legacy browser storage migration", () => {
  beforeEach(() => localStorage.clear());

  it("reads a legacy value once and migrates it to the Zora key", () => {
    localStorage.setItem("loomic:agent-model", "relay/model");
    expect(
      readMigratedStorageItem("zora:agent-model", "loomic:agent-model"),
    ).toBe("relay/model");
    expect(localStorage.getItem("zora:agent-model")).toBe("relay/model");
    expect(localStorage.getItem("loomic:agent-model")).toBeNull();
  });

  it("prefers a new value and never lets a legacy value override it", () => {
    localStorage.setItem("zora:agent-model", "new/model");
    localStorage.setItem("loomic:agent-model", "old/model");
    expect(
      readMigratedStorageItem("zora:agent-model", "loomic:agent-model"),
    ).toBe("new/model");
    expect(localStorage.getItem("loomic:agent-model")).toBe("old/model");
  });

  it("clears both keys so removed preferences cannot reappear", () => {
    writeMigratedStorageItem(
      "zora:pending-jobs:canvas-1",
      "loomic:pending-jobs:canvas-1",
      "[]",
    );
    localStorage.setItem("loomic:pending-jobs:canvas-1", "stale");
    removeMigratedStorageItem(
      "zora:pending-jobs:canvas-1",
      "loomic:pending-jobs:canvas-1",
    );
    expect(localStorage.getItem("zora:pending-jobs:canvas-1")).toBeNull();
    expect(localStorage.getItem("loomic:pending-jobs:canvas-1")).toBeNull();
  });

  it("derives the old namespace for dynamic keys", () => {
    expect(legacyStorageKey("zora:canvas-draft:p:c:id")).toBe(
      "loomic:canvas-draft:p:c:id",
    );
  });
});
