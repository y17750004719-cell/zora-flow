/** Browser storage compatibility for the pre-Zora localStorage namespace. */
export const LEGACY_STORAGE_PREFIX = "loomic:";

export function legacyStorageKey(newKey: string): string {
  return newKey.startsWith("zora:")
    ? `${LEGACY_STORAGE_PREFIX}${newKey.slice("zora:".length)}`
    : newKey;
}

export function readMigratedStorageItem(
  newKey: string,
  legacyKey: string,
): string | null {
  try {
    const current = localStorage.getItem(newKey);
    if (current !== null) return current;
    const legacy = localStorage.getItem(legacyKey);
    if (legacy === null) return null;
    try {
      localStorage.setItem(newKey, legacy);
      localStorage.removeItem(legacyKey);
    } catch {
      // Private browsing can deny writes; preserve the readable legacy value.
    }
    return legacy;
  } catch {
    return null;
  }
}

export function writeMigratedStorageItem(
  newKey: string,
  legacyKey: string,
  value: string,
): boolean {
  try {
    localStorage.setItem(newKey, value);
    localStorage.removeItem(legacyKey);
    return true;
  } catch {
    // Keep callers usable when browser storage is unavailable.
    return false;
  }
}

export function removeMigratedStorageItem(
  newKey: string,
  legacyKey: string,
): void {
  try {
    localStorage.removeItem(newKey);
    localStorage.removeItem(legacyKey);
  } catch {
    // Keep callers usable when browser storage is unavailable.
  }
}

export function readMigratedDynamicItem(
  newKey: string,
  legacyKey: string,
): string | null {
  return readMigratedStorageItem(newKey, legacyKey);
}
