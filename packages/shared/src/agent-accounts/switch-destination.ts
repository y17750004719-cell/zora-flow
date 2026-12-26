// Adapted from stablyai/orca (src/shared/agent-accounts/switch-destination.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
export type SwitchDestinationAccount = { id: string };
export function switchDestinationBlock(
  account: SwitchDestinationAccount,
  paused: ReadonlySet<string>,
): "paused" | undefined {
  return paused.has(account.id) ? "paused" : undefined;
}
/** Whether any saved account other than the active one may take over. A paused active account
 *  can still be switched away from; it only stops being a destination. */
export function hasSwitchDestination(
  accounts: readonly SwitchDestinationAccount[],
  activeId: string | null | undefined,
  paused: ReadonlySet<string>,
): boolean {
  return accounts.some(
    (a) => a.id !== activeId && !switchDestinationBlock(a, paused),
  );
}
