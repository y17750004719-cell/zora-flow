// Adapted from stablyai/orca (src/main/providers/accounts/next-account-resolution.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import {
  type AgentAccountMeta,
  accountsAfterInOrder,
  switchDestinationBlock,
} from "@zora/shared";

export type AccountAvailability = {
  loggedIn: boolean;
  spentUntil?: number | null;
  coolingUntil?: number;
};
export function nextAvailableAccount(
  accounts: readonly AgentAccountMeta[],
  activeId: string,
  availability: Readonly<Record<string, AccountAvailability>>,
  now: number,
) {
  const paused = new Set(
    accounts.filter((account) => account.paused).map((account) => account.id),
  );
  return accountsAfterInOrder(accounts, activeId).find((account) => {
    const state = availability[account.id];
    return (
      !switchDestinationBlock(account, paused) &&
      state?.loggedIn === true &&
      state.spentUntil !== null &&
      !(state.spentUntil && state.spentUntil > now) &&
      !(state.coolingUntil && state.coolingUntil > now)
    );
  });
}
