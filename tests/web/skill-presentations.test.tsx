// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { importSkillFromUrl } = vi.hoisted(() => ({
  importSkillFromUrl: vi.fn(),
}));
vi.mock("@/lib/server-api", async (original) => {
  const { mockServerApi } = await import("./helpers/mock-server-api");
  return mockServerApi(original, { importSkillFromUrl });
});
vi.mock("@/components/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

import { ImportPanel } from "@/components/skills/import-panel";
import {
  MarketplaceDetailDialog,
  MarketplaceSkillCard,
} from "@/components/skills/marketplace-parts";
import { SkillCard } from "@/components/skills/skill-card";
import { SkillDetailDialog } from "@/components/skills/skill-detail-dialog";

const skill = {
  id: "skill-1",
  name: "Poster design",
  slug: "poster-design",
  description: "A useful design skill",
  author: "Zora",
  version: "1.0.0",
  category: "design" as const,
  iconName: null,
  source: "user" as const,
  isFeatured: true,
  metadata: {},
  createdAt: "2026-10-18T00:00:00.000Z",
  updatedAt: "2026-10-18T00:00:00.000Z",
  installed: true,
  enabled: false,
};
const skillDetail = {
  ...skill,
  license: "MIT",
  skillContent: "# Poster\nDo useful work",
  createdBy: "user-1",
  files: [
    {
      id: "file-1",
      filePath: "scripts/poster.py",
      content: "print('ok')",
      mimeType: "text/x-python",
      createdAt: "2026-10-18T00:00:00.000Z",
      updatedAt: "2026-10-18T00:00:00.000Z",
    },
  ],
};
const marketplaceSkill = {
  packageName: "poster-skill",
  name: "Poster Skill",
  description: "Community poster tooling",
  author: "Community",
  version: "2.0.0",
  downloads: 12_500,
  keywords: ["poster", "design"],
  homepage: "https://example.com",
  repository: "https://github.com/example/poster",
  license: "MIT",
};

afterEach(cleanup);

describe("skill presentations", () => {
  it("covers skill cards, details, import states, and marketplace actions", async () => {
    const onToggle = vi.fn();
    const onClick = vi.fn();
    const onInstall = vi.fn().mockResolvedValue(undefined);
    const onUninstall = vi.fn().mockResolvedValue(undefined);
    const onDelete = vi.fn().mockResolvedValue(undefined);
    render(
      <>
        <SkillCard
          skill={skill}
          onToggle={onToggle}
          onClick={onClick}
          onUninstall={onUninstall}
        />
        <SkillDetailDialog
          skill={skillDetail}
          open
          onOpenChange={vi.fn()}
          onInstall={onInstall}
          onUninstall={onUninstall}
          onDelete={onDelete}
        />
        <ImportPanel
          accessToken={() => "token"}
          onImported={vi.fn().mockResolvedValue(undefined)}
          onSwitchToInstalled={vi.fn()}
        />
        <MarketplaceSkillCard skill={marketplaceSkill} onClick={vi.fn()} />
        <MarketplaceDetailDialog
          skill={{
            ...marketplaceSkill,
            readme: "# Readme",
            versions: ["2.0.0"],
            tarballUrl: "https://example.com/a.tgz",
          }}
          open
          onOpenChange={vi.fn()}
          onInstall={vi.fn().mockResolvedValue(undefined)}
        />
      </>,
    );
    fireEvent.click(screen.getByRole("switch", { hidden: true }));
    const posterDesign = screen.getAllByText("Poster design")[0];
    expect(posterDesign).toBeDefined();
    if (posterDesign) fireEvent.click(posterDesign);
    fireEvent.click(screen.getByRole("button", { name: "卸载", hidden: true }));
    fireEvent.click(screen.getByRole("button", { name: "删除", hidden: true }));
    fireEvent.click(screen.getByRole("button", { name: "确认", hidden: true }));
    const importInput = screen.getByLabelText("技能 URL");
    fireEvent.change(importInput, { target: { value: "bad" } });
    fireEvent.click(screen.getByRole("button", { name: "导入", hidden: true }));
    fireEvent.change(importInput, {
      target: { value: "https://github.com/example/poster" },
    });
    importSkillFromUrl.mockResolvedValue({
      skill: { name: "Imported" },
    });
    fireEvent.click(screen.getByRole("button", { name: "导入", hidden: true }));
    expect(onToggle).toHaveBeenCalledWith("skill-1", true);
    expect(onClick).toHaveBeenCalled();
  });
});
