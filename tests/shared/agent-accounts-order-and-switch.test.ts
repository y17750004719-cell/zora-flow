import { expect, it } from "vitest";
import {
  accountsAfterInOrder,
  decodeAccountCooldownKey,
  encodeAccountCooldownKey,
  hasSwitchDestination,
  isCompleteProviderAccountOrder,
  normalizeProviderAccountOrder,
  switchDestinationBlock,
} from "../../packages/shared/src/index.js";

it("normalizes order and only automatically switches to unpaused alternatives", () => {
  const accounts = [{ id: "system" }, { id: "a" }, { id: "b" }];
  expect(
    normalizeProviderAccountOrder(accounts, ["b", "missing", "b"]).map(
      (a) => a.id,
    ),
  ).toEqual(["b", "system", "a"]);
  expect(isCompleteProviderAccountOrder(accounts, ["b", "system", "a"])).toBe(
    true,
  );
  expect(isCompleteProviderAccountOrder(accounts, ["b", "b", "a"])).toBe(false);
  expect(accountsAfterInOrder(accounts, "a").map((a) => a.id)).toEqual([
    "b",
    "system",
  ]);
  expect(switchDestinationBlock({ id: "a" }, new Set(["a"]))).toBe("paused");
  expect(hasSwitchDestination(accounts, "a", new Set(["a", "b"]))).toBe(true);
});
it("round trips window cooldowns for system and managed accounts", () => {
  for (const account of [
    { kind: "system" as const },
    { kind: "managed" as const, id: "acc_1" },
  ]) {
    const key = encodeAccountCooldownKey("codex", account, "x.w.300");
    expect(key).toBeDefined();
    expect(decodeAccountCooldownKey("codex", key ?? "")).toEqual({
      payer: account,
      bucket: "x.w.300",
      legacy: false,
    });
  }
  expect(
    encodeAccountCooldownKey("codex", { kind: "system" }, "x.w.0"),
  ).toBeUndefined();
});
