import { expect, it } from "vitest";
import {
  classifyAcpFailure,
  isAntigravityQuotaNotice,
  isCopilotQuotaNotice,
  providerResetAt,
} from "../../../../apps/server/src/agent/runners/acp/dialects.js";

it("only treats recognized resetting provider failures as rate limits", () => {
  expect(classifyAcpFailure("gemini", { code: 429 })).toEqual({
    kind: "rate_limit",
  });
  expect(
    classifyAcpFailure("gemini", { code: 429, message: "payment required" }),
  ).toEqual({ kind: "billing" });
  expect(
    classifyAcpFailure(
      "opencode",
      { data: { errorName: "provider.quota", retryAfterMs: 3000 } },
      1000,
    ),
  ).toEqual({ kind: "rate_limit", resetsAt: 4000 });
  expect(
    classifyAcpFailure("opencode", {
      data: { errorName: "provider.quota", status: 402 },
    }),
  ).toEqual({ kind: "other" });
  expect(classifyAcpFailure("gemini", { code: 500 })).toEqual({
    kind: "other",
  });
});

it("recognizes only framed Antigravity quota notices", () => {
  const update = (text: string) => ({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });
  expect(
    isAntigravityQuotaNotice(
      "antigravity-acp",
      update("⚠ Individual quota reached. Resets in 2h."),
    ),
  ).toBe(true);
  expect(
    isAntigravityQuotaNotice(
      "antigravity-acp",
      update("The quota reached warning means..."),
    ),
  ).toBe(false);
  expect(
    isAntigravityQuotaNotice("gemini", update("⚠ Individual quota reached.")),
  ).toBe(false);
});

it("classifies documented Copilot and Antigravity limits without matching ordinary prose", () => {
  expect(
    classifyAcpFailure("copilot", {
      message: "You've reached your weekly rate limit. Please wait.",
    }),
  ).toEqual({ kind: "rate_limit" });
  expect(
    classifyAcpFailure("antigravity-acp", { message: "RESOURCE_EXHAUSTED" }),
  ).toEqual({ kind: "rate_limit" });
  const update = (text: string) => ({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });
  expect(
    isCopilotQuotaNotice(
      "github-copilot-cli",
      update("You've reached your weekly rate limit. Please wait."),
    ),
  ).toBe(true);
  expect(
    isCopilotQuotaNotice(
      "copilot",
      update("The phrase weekly rate limit appears here."),
    ),
  ).toBe(false);
});

it("parses bounded relative reset durations", () => {
  expect(providerResetAt("Resets in 2h30m0s.", 1000)).toBe(9001000);
  expect(providerResetAt("retry in 2 days and 5 minutes", 1000)).toBe(
    173101000,
  );
  expect(providerResetAt("reset in 999999999 days", 1000)).toBeUndefined();
});
