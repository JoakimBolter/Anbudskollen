import { env } from 'cloudflare:workers';
import { requestMemo } from './request-cache';
import type { BiSourcePage } from './bi-api-types';

const VERSION = 'bi-contract-page-v1';
const MAX_BYTES = 1_800_000;
const MAX_MEMORY_BYTES = 12 * 1024 * 1024;
const TTL = 24 * 60 * 60_000;
const BACKOFF = 60_000;
type Entry = { data: BiSourcePage; expires: number; bytes: number };
// Settled plain data only: pending I/O is scoped by requestMemo, never shared.
const memory = new Map<string, Entry>();
const leases = new Map<string, { started: number; expires: number }>();
const attempts = new Map<string, { at: number; error: string }>();

function saveMemory(key: string, entry: Entry) {
  memory.delete(key); memory.set(key, entry);
  let bytes = [...memory.values()].reduce((sum, value) => sum + value.bytes, 0);
  while (memory.size > 40 || bytes > MAX_MEMORY_BYTES) {
    const first = memory.keys().next().value!; bytes -= memory.get(first)!.bytes; memory.delete(first);
  }
}
function validPage(value: unknown): value is BiSourcePage {
  const data = value as BiSourcePage;
  return Boolean(data && Array.isArray(data.contracts) && Array.isArray(data.sources) && Array.isArray(data.warnings)
    && typeof data.fetchedAt === 'string' && data.coverage && ['ted', 'avropa'].includes(data.coverage.source));
}
async function previous(key: string): Promise<Entry | null> {
  const local = memory.get(key);
  if (!env.DB) return local || null;
  try {
    const row = await env.DB.prepare('SELECT expires_at, payload FROM source_snapshots WHERE source_id = ?').bind(key)
      .first<{ expires_at: number; payload: string }>();
    if (!row || row.payload.length > MAX_BYTES) return local || null;
    const payload = JSON.parse(row.payload);
    if (payload.kind !== VERSION || payload.key !== key || !validPage(payload.data)) return local || null;
    const entry = { data: payload.data, expires: row.expires_at, bytes: new TextEncoder().encode(row.payload).byteLength };
    return local && local.data.fetchedAt >= entry.data.fetchedAt ? local : entry;
  } catch { return local || null; }
}
function stale(entry: Entry, message: string): BiSourcePage {
  return { ...entry.data,
    sources: entry.data.sources.map(source => ({ ...source, status: 'partial' as const, stale: true, lastAttemptAt: new Date().toISOString(), message })),
    warnings: [...new Set([...entry.data.warnings, message])],
  };
}

/** Durable, bounded public-source pages; no schema migration or private workbook data. */
export async function withBiSourceCache(sourceKey: string, loader: (previous?: BiSourcePage) => Promise<BiSourcePage>, refresh = false): Promise<BiSourcePage> {
  if (!/^ted:20\d{2}:\d{1,4}:20$/.test(sourceKey)) throw new Error('Ogiltig BI-källsida.');
  const key = `${VERSION}:${sourceKey}`;
  return requestMemo(key, async () => {
    const old = await previous(key);
    const attempted = attempts.get(key);
    const lastFetch = Date.parse(old?.data.fetchedAt || '') || 0;
    const recent = Date.now() - Math.max(lastFetch, attempted?.at || 0) < BACKOFF;
    if (old && (old.expires > Date.now() && !refresh || recent)) {
      return attempted?.error ? stale(old, attempted.error) : old.data;
    }
    if (attempted?.error && recent) throw new Error(attempted.error);
    const active = leases.get(key);
    if (active && active.expires > Date.now()) {
      const message = 'Avtalssidan hämtas redan i ett annat anrop. Försök igen om en stund.';
      if (old) return stale(old, message);
      throw new Error(message);
    }
    const lease = { started: Date.now(), expires: Date.now() + 90_000 };
    leases.set(key, lease);
    try {
      // Publication-number identifies one immutable TED original. The loader can
      // retain verified originals and use the limited upstream budget for gaps.
      const data = await loader(old?.data);
      if (!validPage(data)) throw new Error('Avtalskällan returnerade ett oväntat dataformat.');
      if (!data.sources.length || data.sources.every(source => source.status === 'error')) throw new Error(data.sources[0]?.message || 'Inget avtalsunderlag kunde hämtas.');
      const payload = JSON.stringify({ kind: VERSION, key, data });
      const bytes = new TextEncoder().encode(payload).byteLength;
      if (bytes > MAX_BYTES) throw new Error('Avtalssidan överskred storleksgränsen. Inga ofullständiga rader sparades.');
      if (leases.get(key) !== lease) return data;
      const partialRead = Boolean(data.coverage.failedNotices || data.coverage.unreadNotices);
      const expires = Date.now() + (partialRead ? 60 * 60_000 : TTL);
      saveMemory(key, { data, expires, bytes }); attempts.delete(key);
      if (env.DB) {
        try {
          await env.DB.prepare('INSERT INTO source_snapshots (source_id, fetched_at, expires_at, payload) VALUES (?, ?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET fetched_at = excluded.fetched_at, expires_at = excluded.expires_at, payload = excluded.payload')
            .bind(key, Date.now(), expires, payload).run();
        } catch { return { ...data, warnings: [...data.warnings, 'Avtalsunderlaget lästes men kunde inte sparas i den beständiga källcachen.'] }; }
      }
      return data;
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 500) : 'Avtalsunderlaget kunde inte hämtas.';
      if (leases.get(key) === lease) {
        attempts.set(key, { at: Date.now(), error: message });
        while (attempts.size > 100) attempts.delete(attempts.keys().next().value!);
      }
      if (old) return stale(old, `Uppdateringen misslyckades: ${message} Senast hämtade avtalsuppgifter visas med sitt ursprungliga hämtdatum.`);
      throw error;
    } finally { if (leases.get(key) === lease) leases.delete(key); }
  });
}
