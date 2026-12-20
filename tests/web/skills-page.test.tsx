import "@testing-library/jest-dom/vitest";
import SkillsPage from "@/app/(workspace)/skills/page";
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { api, auth } = vi.hoisted(() => ({
  auth: {
    session: { access_token: "token" } as { access_token: string } | null,
  },
  api: {
    createSkill: vi.fn(),
    deleteSkill: vi.fn(),
    fetchSkillDetail: vi.fn(),
    fetchSkills: vi.fn(),
    fetchWorkspaceSkills: vi.fn(),
    installSkill: vi.fn(),
    toggleSkill: vi.fn(),
    uninstallSkill: vi.fn(),
    importSkillFromUrl: vi.fn(),
    searchMarketplace: vi.fn(),
    getMarketplaceDetail: vi.fn(),
    installMarketplaceSkill: vi.fn(),
  },
}));
vi.mock("@/lib/auth-context", () => ({ useAuth: () => auth }));
vi.mock("@/lib/server-api", async (original) => {
  const { mockServerApi } = await import("./helpers/mock-server-api");
  return mockServerApi(original, api);
});
vi.mock("@/components/toast", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));

const skill = {
  category: "design",
  description: "A useful design skill",
  enabled: true,
  id: "skill-1",
  installed: true,
  name: "Poster design",
  source: "system",
  updatedAt: "2026-10-18T00:00:00.000Z",
  version: "1.0.0",
  author: "Zora",
};
const marketSkill = {
  packageName: "poster-skill",
  name: "Poster market skill",
  description: "Community tool",
  author: "Zora",
  version: "1.0.0",
  downloads: 10,
  keywords: [],
  homepage: "https://example.test",
  repository: "https://example.test/repo",
  license: "MIT",
};

beforeEach(() => {
  vi.resetAllMocks();
  auth.session = { access_token: "token" };
  api.fetchSkills.mockResolvedValue({ skills: [skill] });
  api.fetchWorkspaceSkills.mockResolvedValue({ skills: [skill] });
  api.fetchSkillDetail.mockResolvedValue({
    skill: {
      ...skill,
      installed: false,
      source: "user",
      license: "MIT",
      skillContent: "Do it",
      files: [],
    },
  });
  api.searchMarketplace.mockResolvedValue({ skills: [marketSkill], total: 1 });
  api.getMarketplaceDetail.mockResolvedValue({
    ...marketSkill,
    readme: "# Poster",
    versions: ["1.0.0"],
    tarballUrl: "https://example.test/skill.tgz",
  });
  api.importSkillFromUrl.mockResolvedValue({
    skill: { name: "Imported poster" },
  });
});
afterEach(cleanup);

it("uses the actual installed, detail and creation controls", async () => {
  const user = userEvent.setup();
  render(<SkillsPage />);
  expect(await screen.findByText("Poster design")).toBeInTheDocument();
  await user.type(screen.getByLabelText("搜索技能"), "poster");
  await user.click(screen.getByRole("button", { name: "官方" }));
  await user.click(screen.getByRole("switch", { name: "Poster design 技能" }));
  expect(api.toggleSkill).toHaveBeenCalledWith("token", "skill-1", false);
  await user.click(
    screen.getByRole("button", { name: "Poster design 更多操作" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "卸载" }));
  expect(api.uninstallSkill).toHaveBeenCalledWith("token", "skill-1");
  await user.click(await screen.findByText("Poster design"));
  expect(api.fetchSkillDetail).toHaveBeenCalledWith("token", "skill-1");
  let detail = await screen.findByRole("dialog");
  await user.click(await within(detail).findByRole("button", { name: "安装" }));
  expect(api.installSkill).toHaveBeenCalledWith("token", "skill-1");
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  await user.click(screen.getByText("Poster design"));
  detail = await screen.findByRole("dialog");
  await user.click(await within(detail).findByRole("button", { name: "删除" }));
  await user.click(within(detail).getByRole("button", { name: "确认" }));
  expect(api.deleteSkill).toHaveBeenCalledWith("token", "skill-1");
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  await user.click(screen.getByRole("button", { name: "添加" }));
  const form = within(await screen.findByRole("dialog"));
  await user.type(form.getByLabelText("名称"), "Created skill");
  await user.type(form.getByLabelText("描述"), "Created");
  await user.type(form.getByLabelText("SKILL.md 内容"), "Do work");
  await user.click(form.getByRole("button", { name: "创建" }));
  expect(api.createSkill).toHaveBeenCalledWith(
    "token",
    expect.objectContaining({ name: "Created skill" }),
  );
});

it("installs a marketplace result, imports a URL and returns to the installed list", async () => {
  const user = userEvent.setup();
  render(<SkillsPage />);
  await user.click(await screen.findByRole("button", { name: "市场" }));
  await user.type(screen.getByLabelText("搜索市场技能"), "poster");
  await user.click(await screen.findByText("Poster market skill"));
  await user.click(
    await within(await screen.findByRole("dialog")).findByRole("button", {
      name: "安装",
    }),
  );
  expect(api.installMarketplaceSkill).toHaveBeenCalledWith(
    "token",
    "poster-skill",
  );
  await user.click(screen.getByRole("button", { name: "导入" }));
  const url = "https://github.com/example/poster";
  const input = screen.getByLabelText("技能 URL");
  await user.type(input, url);
  await user.keyboard("{Enter}");
  expect(api.importSkillFromUrl).toHaveBeenCalledWith("token", url);
  await user.click(await screen.findByRole("button", { name: "查看已安装" }));
  expect(await screen.findByText("Poster design")).toBeInTheDocument();
});

it("holds the catalog until a local session is available", async () => {
  auth.session = null;
  const view = render(<SkillsPage />);
  expect(
    screen.queryByRole("heading", { name: "Skills" }),
  ).not.toBeInTheDocument();
  expect(api.fetchSkills).not.toHaveBeenCalled();
  auth.session = { access_token: "token" };
  view.rerender(<SkillsPage />);
  expect(await screen.findByText("Poster design")).toBeInTheDocument();
});
