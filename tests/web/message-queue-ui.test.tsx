import "@testing-library/jest-dom/vitest";
import { MessageQueueRecovery } from "@/components/message-queue-recovery";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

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
