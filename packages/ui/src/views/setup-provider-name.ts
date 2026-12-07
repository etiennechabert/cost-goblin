import { parseProviderName } from '@costgoblin/core/browser';

/** `base`, numbered past any provider that already has it (`gcp-main`,
 *  `gcp-main-2`, …). Compared case-insensitively, as the name check and the
 *  loader do. */
export function firstFreeProviderName(base: string, taken: readonly string[]): string {
  const used = new Set(taken.map(n => n.toLowerCase()));
  if (!used.has(base)) return base;
  let n = 2;
  while (used.has(`${base}-${String(n)}`)) n += 1;
  return `${base}-${String(n)}`;
}

/** Validation error for the provider-name field, or null when the name is
 *  usable. `takenNames` is checked case-insensitively only when adding —
 *  reconfiguring an existing provider legitimately reuses its name. */
export function providerNameError(name: string, checkTaken: boolean, takenNames: readonly string[]): string | null {
  try {
    parseProviderName(name);
  } catch (err: unknown) {
    return err instanceof Error ? err.message : String(err);
  }
  if (checkTaken && takenNames.some(n => n.toLowerCase() === name.toLowerCase())) {
    return `A provider named "${name}" already exists — pick a different name.`;
  }
  return null;
}
