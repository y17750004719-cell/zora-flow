import "@testing-library/jest-dom/vitest";
import { BotTidyUpReviewDialog } from "@/components/bot/bot-tidy-up-review-dialog";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TidyUpProposal } from "@zora/shared";
import { expect, it, vi } from "vitest";

it("keeps manual operations unchecked and applies only selected operations", async () => {
  const proposal: TidyUpProposal = {
    scope: "global",
    baseHash: "a".repeat(64),
    modelUsed: "test",
    summary: "整理",
    stats: {
      beforeCount: 2,
      afterCount: 1,
      merged: 0,
      retired: 1,
      demoted: 0,
      reclassified: 0,
    },
    diffs: { removed: [], modified: [], added: [], topicChanges: [] },
    skippedReasons: [],
    operations: [
      {
        op: "retire",
        id: "mem_12345678#aaaa",
        reason: "重复",
        touchesManual: true,
        selectedByDefault: true,
      },
      {
        op: "reclassify",
        id: "mem_12345679#bbbb",
        category: "fact",
        reason: "分类",
        touchesManual: false,
        selectedByDefault: true,
      },
      {
        op: "retire",
        id: "mem_12345670#cccc",
        reason: "需审阅",
        touchesManual: false,
        selectedByDefault: false,
      },
    ],
  };
  const apply = vi.fn(async () => {});
  const { rerender } = render(
    <BotTidyUpReviewDialog
      proposal={proposal}
      error="记忆已更改，请重新整理"
      onClose={() => {}}
      onApply={apply}
    />,
  );
  rerender(
    <BotTidyUpReviewDialog
      proposal={proposal}
      error="文本模型调用失败，原记忆未修改"
      onClose={() => {}}
      onApply={apply}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "文本模型调用失败，原记忆未修改",
  );
  rerender(
    <BotTidyUpReviewDialog
      proposal={proposal}
      error="记忆已更改，请重新整理"
      onClose={() => {}}
      onApply={apply}
    />,
  );
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes[0]).not.toBeChecked();
  expect(boxes[1]).toBeChecked();
  expect(boxes[2]).not.toBeChecked();
  expect(screen.getAllByText("涉及手工记忆，默认不选")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent("记忆已更改，请重新整理");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "取消" })).toHaveFocus(),
  );
  fireEvent.click(boxes[1] as HTMLElement);
  fireEvent.click(boxes[0] as HTMLElement);
  fireEvent.click(screen.getByRole("button", { name: "应用所选" }));
  await waitFor(() =>
    expect(apply).toHaveBeenCalledWith([proposal.operations[0]]),
  );
});
