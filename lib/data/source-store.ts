import { env } from 'cloudflare:workers';
import type { IntegrationBatch, IntegrationState } from './integration-types';
import { requestMemo } from './request-cache';

type SnapshotRow = { expires_at: number; payload: string };
type ActiveLoad = { startedAt: number; expiresAt: number };
// Only plain data may cross Worker requests. A reservation suppresses concurrent
// provider calls without making another request await the first request's I/O.
const activeLoads = new Map<string, ActiveLoad>();
const memorySnapshots = new Map<string, { batch: IntegrationBatch; expiresAt: number }>();
const memoryChecks = new Map<string, IntegrationState>();
const SNAPSHOT_MAX_BYTES = 1_800_000;
const SNAPSHOT_FORMAT_VERSION = 2;
const stateTime = (state: IntegrationState) => Math.max(Date.parse(state.lastAttemptAt || '') || 0, Date.parse(state.fetchedAt || '') || 0);
function latestCheck(databaseState: IntegrationState, memoryState?: IntegrationState): IntegrationState {
  return memoryState && stateTime(memoryState) >= stateTime(databaseState) ? memoryState : databaseState;
}

async function snapshot(id: string): Promise<{ batch: IntegrationBatch; expiresAt: number } | null> {
  if (!env.DB) return memorySnapshots.get(id) || null;
  try {
    const row = await env.DB.prepare('SELECT expires_at, payload FROM source_snapshots WHERE source_id = ?').bind(id).first<SnapshotRow>();
    if (!row) return memorySnapshots.get(id) || null;
    const batch = JSON.parse(row.payload) as IntegrationBatch & { cacheVersion?: number };
    if (batch.cacheVersion !== SNAPSHOT_FORMAT_VERSION || batch.source?.id !== id || !Array.isArray(batch.items)) return memorySnapshots.get(id) || null;
    const memory = memorySnapshots.get(id);
    return memory && stateTime(memory.batch.source) >= stateTime(batch.source) ? memory : { batch, expiresAt: row.expires_at };
  } catch { return memorySnapshots.get(id) || null; }
}

export async function readSourceChecks(): Promise<IntegrationState[]> {
  if (!env.DB) return [...memoryChecks.values()];
  try {
    const rows = await env.DB.prepare('SELECT payload FROM source_checks ORDER BY source_id').all<{ payload: string }>();
    const combined = new Map((rows.results || []).flatMap(row => {
      try { return [JSON.parse(row.payload) as IntegrationState]; } catch { return []; }
    }).map(state => [state.id, latestCheck(state, memoryChecks.get(state.id))]));
    memoryChecks.forEach((state, id) => { if (!combined.has(id)) combined.set(id, state); });
    return [...combined.values()];
  } catch { return [...memoryChecks.values()]; }
}

async function lastCheck(id: string): Promise<IntegrationState | null> {
  if (!env.DB) return memoryChecks.get(id) || null;
  try {
    const row = await env.DB.prepare('SELECT payload FROM source_checks WHERE source_id = ?').bind(id).first<{payload: string}>();
    return row ? latestCheck(JSON.parse(row.payload) as IntegrationState, memoryChecks.get(id)) : memoryChecks.get(id) || null;
  } catch { return memoryChecks.get(id) || null; }
}

export async function recordSourceChecks(states: IntegrationState[]): Promise<boolean> {
  states.forEach(state => memoryChecks.set(state.id, state));
  while (memoryChecks.size > 80) memoryChecks.delete(memoryChecks.keys().next().value!);
  if (!env.DB || !states.length) return false;
  try {
    await env.DB.batch(states.map(state => env.DB!.prepare(
      'INSERT INTO source_checks (source_id, checked_at, payload) VALUES (?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET checked_at = excluded.checked_at, payload = excluded.payload',
    ).bind(state.id, Date.now(), JSON.stringify(state))));
    return true;
  } catch { return false; }
}

/** Durable snapshots preserve the source fetch date; a cache hit is never a new fetch. */
export async function withSourceCache(id: string, load: () => Promise<IntegrationBatch>, ttl: number, force = false): Promise<IntegrationBatch> {
  return requestMemo(`source:${id}`, async (): Promise<IntegrationBatch> => {
    const [previous, check] = await Promise.all([snapshot(id), lastCheck(id)]);
    const lastAttempt = Date.parse(check?.lastAttemptAt || previous?.batch.source.lastAttemptAt || previous?.batch.source.fetchedAt || '') || 0;
    const minimumInterval = id === 'pabliq' ? 15 * 60_000 : 60_000;
    const recent = Date.now() - lastAttempt < minimumInterval;
    // Include failed attempts in backoff. Pabliq has a documented 20 requests/h
    // limit, so four-page snapshots may run at most once per 15 minutes.
    if (previous && (previous.expiresAt > Date.now() && !force || recent)) {
      return check?.stale ? { ...previous.batch, source: check, warnings: [...previous.batch.warnings, 'Senaste uppdateringsförsöket misslyckades. Sparat underlag visas.'] } : previous.batch;
    }
    if (!previous && check && recent && ['error', 'requires-access'].includes(check.status)) {
      return { items: [], source: check, warnings: check.status === 'error' ? ['Källan kunde inte nås vid senaste försöket. Ny hämtning kan göras efter källans väntetid.'] : [] };
    }
    if (!previous && check && recent) {
      return { items: [], source: { ...check, status: 'partial', count: undefined, message: 'Ett hämtförsök har nyligen gjorts, men det sparade underlaget kan inte läsas. Vänta till nästa tillåtna hämtning.' }, warnings: ['Källans väntetid gäller även när ett sparat underlag tillfälligt inte går att läsa.'] };
    }
    const active = activeLoads.get(id);
    if (active && active.expiresAt > Date.now()) {
      const lastAttemptAt = new Date(active.startedAt).toISOString();
      if (previous) return {
        ...previous.batch,
        source: { ...previous.batch.source, status: 'partial', stale: Boolean(check?.stale || previous.expiresAt <= Date.now()), lastAttemptAt,
          message: 'En uppdatering av källan pågår redan. Det senast hämtade underlaget visas tills uppdateringen är klar.' },
        warnings: [...previous.batch.warnings, 'En uppdatering pågår i ett annat anrop. Visat underlag behåller sitt ursprungliga hämtdatum.'],
      };
      return { items: [], source: { id, label: check?.label || id, url: check?.url || '', status: 'partial', lastAttemptAt,
        message: 'En hämtning av källan pågår redan. Något färdigt underlag finns ännu inte att visa. Försök igen om en stund.' },
      warnings: ['Pågående hämtning innebär inte att källan saknar upphandlingar. Inget verifierat resultatantal anges ännu.'] };
    }
    const reservation = { startedAt: Date.now(), expiresAt: Date.now() + minimumInterval };
    activeLoads.set(id, reservation);
    try {
      let result: IntegrationBatch;
      try { result = await load(); }
      catch (error) {
        result = { items: [], warnings: [], source: { id, label: id, url: '', status: 'error', message: error instanceof Error ? error.message.slice(0, 300) : 'Källan kunde inte hämtas.' } };
      }
      const attemptedAt = new Date().toISOString();
      result.source = { ...result.source, lastAttemptAt: attemptedAt };
      // An abandoned request's lease can expire. If a later request has taken over,
      // this older completion must not overwrite its snapshot, checks or reservation.
      if (activeLoads.get(id) !== reservation) return result;
      if (result.source.status === 'error' && previous) {
        const stale: IntegrationBatch = {
          ...previous.batch,
          source: { ...previous.batch.source, status: 'partial', stale: true, lastAttemptAt: attemptedAt,
            message: `Senaste hämtningen misslyckades: ${result.source.message} Visar det senast hämtade underlaget från ${previous.batch.source.fetchedAt?.slice(0, 10) || 'tidigare hämtning'}.` },
          warnings: [...previous.batch.warnings, 'Källan kunde inte uppdateras. Visat underlag är äldre; kontrollera originalkällans status och datum.'],
        };
        await recordSourceChecks([stale.source]);
        return stale;
      }
      if (result.source.status === 'ok' || result.source.status === 'partial') {
        // Adapters return bounded snapshots, not consumptive delta feeds. Replacing
        // the snapshot lets withdrawn/expired records disappear on the next import.
        const serialize = () => JSON.stringify({ ...result, cacheVersion: SNAPSHOT_FORMAT_VERSION });
        let payload = serialize();
        const byteSize = (value: string) => new TextEncoder().encode(value).byteLength;
        if (byteSize(payload) > SNAPSHOT_MAX_BYTES) {
          result.source.status = 'partial';
          result.warnings.push('Källunderlaget är större än lagringsgränsen. Ett begränsat urval visas och sparas; fler poster kan finnas hos källan.');
          do {
            result.items = result.items.slice(0, Math.max(1, Math.floor(result.items.length * 0.75)));
            result.source.count = result.items.length;
            payload = serialize();
          } while (byteSize(payload) > SNAPSHOT_MAX_BYTES && result.items.length > 1);
        }
        if (byteSize(payload) <= SNAPSHOT_MAX_BYTES) {
          memorySnapshots.set(id, { batch: result, expiresAt: Date.now() + ttl });
          while (memorySnapshots.size > 8) memorySnapshots.delete(memorySnapshots.keys().next().value!);
        }
        if (env.DB && byteSize(payload) <= SNAPSHOT_MAX_BYTES) {
          try {
            await env.DB.prepare('INSERT INTO source_snapshots (source_id, fetched_at, expires_at, payload) VALUES (?, ?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET fetched_at = excluded.fetched_at, expires_at = excluded.expires_at, payload = excluded.payload')
              .bind(id, Date.now(), Date.now() + ttl, payload).run();
          } catch { result.warnings.push('Underlaget hämtades, men kunde inte sparas i källcachen.'); }
        } else result.warnings.push('Underlaget visas från den aktuella hämtningen och har inte sparats i källcachen.');
      }
      await recordSourceChecks([result.source]);
      return result;
    } finally {
      if (activeLoads.get(id) === reservation) activeLoads.delete(id);
    }
  });
}
