import type { IntegrationState } from './data/integration-types';

export const MAX_BI_HISTORY_DISMISSALS = 4096;
const MAX_SIGNATURE_LENGTH = 768;
const MAX_STORAGE_LENGTH = MAX_BI_HISTORY_DISMISSALS * (MAX_SIGNATURE_LENGTH + 16);

/** A source snapshot's display identity; never a contract or document identity. */
export function biHistorySignature(source: IntegrationState): string {
  return JSON.stringify([source.id, source.fetchedAt || '', source.lastAttemptAt || '', source.status, source.count ?? null, Boolean(source.stale)]);
}

/** Malformed or oversized browser preferences cannot hide all future reads. */
export function readBiHistoryDismissals(serialized: string): string[] {
  if (!serialized || serialized.length > MAX_STORAGE_LENGTH) return [];
  try {
    const raw: unknown = JSON.parse(serialized);
    if (!Array.isArray(raw)) return [];
    return [...new Set(raw.filter((value): value is string => typeof value === 'string' && value.length > 0 && value.length <= MAX_SIGNATURE_LENGTH))].slice(-MAX_BI_HISTORY_DISMISSALS);
  } catch { return []; }
}

/** Retain only the exact states already presented when the user clears history. */
export function dismissBiHistory(sources: readonly IntegrationState[], previous: readonly string[]): string[] {
  const unique = new Set(previous);
  for (const source of sources) {
    const signature = biHistorySignature(source);
    if (signature.length > MAX_SIGNATURE_LENGTH) continue;
    unique.delete(signature);
    unique.add(signature);
  }
  return [...unique].slice(-MAX_BI_HISTORY_DISMISSALS);
}
