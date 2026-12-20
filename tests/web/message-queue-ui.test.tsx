import "@testing-library/jest-dom/vitest";
import { MessageQueueIndicator } from "@/components/message-queue-indicator";
import { MessageQueuePanel } from "@/components/message-queue-panel";
import { MessageQueueRecovery } from "@/components/message-queue-recovery";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { QueuedMessage } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("hides an empty queue and opens a populated queue with the correct count", () => {
  const onViewQueue = vi.fn();
  const { rerender } = render(
    <MessageQueueIndicator queueLength={0} onViewQueue={onViewQueue} />,
  );
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
  for (const count of [1, 3]) {
    rerender(
      <MessageQueueIndicator queueLength={count} onViewQueue={onViewQueue} />,
    );
    expect(
      screen.getByText(`${count} message${count === 1 ? "" : "s"} queued`),
    ).toBeVisible();
  }
  fireEvent.click(screen.getByRole("button", { name: "View Queue" }));
  expect(onViewQueue).toHaveBeenCalledOnce();
});

it("previews metadata, edits/removes pending entries and protects a sending entry", async () => {
  const queue: QueuedMessage[] = [
    {
      id: "one",
      text: "A question",
      contentBlocks: [],
      attachments: [
        {
          assetId: "a",
          url: "https://example.test/a.png",
          mimeType: "image/png",
          source: "upload",
        },
      ],
      mentions: [
        { mentionType: "skill", id: "s", label: "Skill", slug: "skill" },
      ],
      status: "pending",
      queuedAt: new Date(),
    },
    {
      id: "two",
      text: "In flight",
      contentBlocks: [],
      attachments: [],
      mentions: [],
      status: "sending",
      queuedAt: new Date(),
    },
  ];
  const onEdit = vi.fn();
  const onRemove = vi.fn();
  const onClose = vi.fn();
  render(
    <MessageQueuePanel
      queue={queue}
      onEdit={onEdit}
      onRemove={onRemove}
      onClose={onClose}
    />,
  );
  await waitFor(() =>
    expect(screen.getByText("Queued Messages (2)")).toBeVisible(),
  );
  expect(screen.getByText("1 attachment")).toBeVisible();
  expect(screen.getByText("1 mention")).toBeVisible();
  fireEvent.click(
    screen.getByRole("button", { name: "Edit queued message 1" }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Remove queued message 1" }),
  );
  expect(onEdit).toHaveBeenCalledWith("one");
  expect(onRemove).toHaveBeenCalledWith("one");
  expect(
    screen.getByRole("button", { name: "Edit queued message 2" }),
  ).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Close queue" }));
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps recovery actions available after a failure and disables retry offline", () => {
  const recovery = {
    paused: true,
    retry: vi.fn(),
    skip: vi.fn(),
    clear: vi.fn(),
  };
  const { rerender } = render(
    <MessageQueueRecovery recovery={recovery} busy={false} />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Message failed. Queue paused.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear Queue" }));
  expect(recovery.retry).toHaveBeenCalledOnce();
  expect(recovery.skip).toHaveBeenCalledOnce();
  expect(recovery.clear).toHaveBeenCalledOnce();
  rerender(<MessageQueueRecovery recovery={recovery} busy />);
  expect(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
});
