'use client';
import { useEffect, useRef, useState } from 'react';
import type { IntegrationBatch, IntegrationState, MarketRecord } from './data/integration-types';
import { uniqueMarketRecords } from './data/market-filter';
import { MUNICIPAL_INTEGRATION_IDS } from './data/municipal-registry';

export const INTEGRATION_IDS = [...new Set(['avropa-frameworks', 'avropa-plans', 'stockholm-plans', 'trafikverket-plans', 'adda-plans', 'licitera', 'pabliq', ...MUNICIPAL_INTEGRATION_IDS])];

export function useIntegrations(enabled: boolean, refresh: number) {
  const [batches, setBatches] = useState<Record<string, IntegrationBatch>>({});
  const [states, setStates] = useState<IntegrationState[]>([]);
  const [pending, setPending] = useState<string[]>([]);
  const [error, setError] = useState('');
  const started = useRef<number | null>(null);
  const run = useRef(0);
  useEffect(() => {
    if (!enabled || started.current === refresh) return;
    started.current = refresh;
    const token = ++run.current;
    setError(''); setPending([...INTEGRATION_IDS]);
    fetch('/api/sources').then(r => r.json() as Promise<{states?: IntegrationState[]}>).then(data => {
      if (token === run.current && Array.isArray(data.states)) setStates(old => {
        const next = new Map((data.states as IntegrationState[]).map(s => [s.id, s]));
        old.forEach(s => {
          const incoming = next.get(s.id);
          if (!incoming || Date.parse(s.lastAttemptAt || s.fetchedAt || '') > Date.parse(incoming.lastAttemptAt || incoming.fetchedAt || '')) next.set(s.id, s);
        }); return [...next.values()];
      });
    }).catch(() => {});
    const queue = [...INTEGRATION_IDS];
    const worker = async () => {
      while (queue.length && token === run.current) {
      const id = queue.shift()!;
      await fetch(`/api/integrations?source=${encodeURIComponent(id)}${refresh ? '&refresh=1' : ''}`)
        .then(async r => {
          const batch = await r.json() as IntegrationBatch & { error?: string };
          if (!batch.source || !Array.isArray(batch.items)) throw new Error(batch.error || 'Källans status kunde inte läsas.');
          if (token !== run.current) return;
          setBatches(old => ({ ...old, [id]: batch }));
          setStates(old => [...old.filter(s => s.id !== id), batch.source]);
        }).catch(e => {
          if (token !== run.current) return;
          const state: IntegrationState = { id, label: id, url: '', status: 'error', message: e instanceof Error ? e.message : 'Källan kunde inte hämtas.', lastAttemptAt: new Date().toISOString() };
          setStates(old => [...old.filter(s => s.id !== id), state]);
          // Retain already displayed successful records, but visibly mark their
          // source as failed. A network error must not look like zero findings.
          setError('Någon källa kunde inte kontrolleras. Se källstatus för detaljer.');
        }).finally(() => { if (token === run.current) setPending(old => old.filter(s => s !== id)); });
      }
    };
    void Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  }, [enabled, refresh]);
  const items: MarketRecord[] = uniqueMarketRecords(Object.values(batches).flatMap(batch => batch.items));
  return { items, states, pending, loading: pending.length > 0, error, warnings: [...new Set(Object.values(batches).flatMap(batch => batch.warnings))] };
}
