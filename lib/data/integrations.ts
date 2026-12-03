import type { IntegrationBatch } from './integration-types';
import { loadAvropaFrameworks, loadAvropaPlans, loadAddaPlans, loadStockholmPlans, loadTrafikverketPlans } from './planning-sources';
import { loadLicitera, loadPabliq, loadOpenTender } from './secondary-sources';
import { withSourceCache } from './source-store';
import { MUNICIPAL_ADAPTERS } from './municipal-adapters';
import { stockholmOriginalLinks } from './stockholm-plan-links';

const HOUR = 60 * 60 * 1000;
const LOADERS: Record<string, { load: () => Promise<IntegrationBatch>; ttl: number }> = {
  'avropa-frameworks': { load: loadAvropaFrameworks, ttl: 24 * HOUR },
  'avropa-plans': { load: loadAvropaPlans, ttl: 6 * HOUR },
  'adda-plans': { load: loadAddaPlans, ttl: 6 * HOUR },
  'stockholm-plans': { load: loadStockholmPlans, ttl: 12 * HOUR },
  'trafikverket-plans': { load: loadTrafikverketPlans, ttl: 12 * HOUR },
  licitera: { load: loadLicitera, ttl: 12 * HOUR },
  pabliq: { load: loadPabliq, ttl: HOUR },
  opentender: { load: loadOpenTender, ttl: 24 * HOUR },
  ...Object.fromEntries(MUNICIPAL_ADAPTERS.map(adapter => [adapter.id, { load: adapter.load, ttl: adapter.phase === 'open' ? HOUR / 2 : 6 * HOUR }])),
};

export function availableIntegration(id: string): boolean { return Object.hasOwn(LOADERS, id); }
export async function loadIntegration(id: string, refresh = false): Promise<IntegrationBatch> {
  const adapter = LOADERS[id];
  if (!adapter) throw new Error('Välj en registrerad datakälla.');
  const batch = await withSourceCache(id, adapter.load, adapter.ttl, refresh);
  const municipal = MUNICIPAL_ADAPTERS.find(source => source.id === id);
  if (!municipal) return batch;
  // Existing Stockholm snapshots also receive municipal provenance on read.
  return { ...batch, items: batch.items.map(item => ({ ...item, municipalityId: municipal.municipalityId, municipalityName: item.municipalityName || municipal.municipalityName, discoveryUrl: item.discoveryUrl || municipal.url,
    ...(id === 'stockholm-plans' ? { originalLinks: stockholmOriginalLinks(item.documentUrl) } : {}),
  })) };
}
