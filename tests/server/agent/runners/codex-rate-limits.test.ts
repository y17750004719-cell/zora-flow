import { expect, it } from "vitest";
import {
  CodexRateLimits,
  formatCodexRateLimitError,
} from "../../../../apps/server/src/agent/runners/codex/rate-limits.js";

it("merges sparse updates without losing the reset time or weekly window", () => {
  const limits = new CodexRateLimits();
  limits.update(
    {
      ordinaryUsageAllowed: true,
      planType: "plus",
      primary: {
        usedPercent: 40,
        windowDurationMins: 300,
        resetsAt: 1797951742,
      },
      secondary: { usedPercent: 12, windowDurationMins: 10080 },
    },
    true,
  );
  limits.update({
    primary: { usedPercent: 100, resetsAt: null },
    planType: null,
  });
  expect(limits.snapshot).toMatchObject({
    ordinaryUsageAllowed: true,
    planType: "plus",
    primary: { usedPercent: 100, resetsAt: 1797951742 },
    secondary: { usedPercent: 12 },
  });
  for (const error of [
    "usageLimitExceeded",
    "rateLimitExceeded",
    "sessionBudgetExceeded",
    "apiKeySpendLimitExceeded",
  ]) {
    expect(formatCodexRateLimitError(error, limits.snapshot)).toMatch(
      /100%.*预计于.*北京时间.*切回 Zora 内置/,
    );
  }
});
