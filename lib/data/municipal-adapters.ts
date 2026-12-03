import { NORTH_MUNICIPAL_ADAPTERS } from './municipal-north';
import { SOUTH_MUNICIPAL_ADAPTERS } from './municipal-south';
import { CENTRAL_MUNICIPAL_ADAPTERS } from './municipal-central';
import { OPEN_MUNICIPAL_ADAPTERS } from './municipal-open-sources';
import { CLIRA_MUNICIPAL_ADAPTERS } from './municipal-clira';
import { MERCELL_MUNICIPAL_ADAPTERS } from './municipal-mercell';
import { BOTKYRKA_MUNICIPAL_ADAPTERS } from './municipal-botkyrka';
import { loadStockholmPlans } from './planning-sources';
import { stockholmOriginalLinks } from './stockholm-plan-links';
import type { MunicipalAdapter } from './municipal-core';

/** Server-only loaders. The client catalogue lives in municipal-registry.ts. */
export const MUNICIPAL_ADAPTERS: MunicipalAdapter[] = [
  ...NORTH_MUNICIPAL_ADAPTERS, ...SOUTH_MUNICIPAL_ADAPTERS,
  ...CENTRAL_MUNICIPAL_ADAPTERS, ...OPEN_MUNICIPAL_ADAPTERS, ...CLIRA_MUNICIPAL_ADAPTERS,
  ...MERCELL_MUNICIPAL_ADAPTERS, ...BOTKYRKA_MUNICIPAL_ADAPTERS,
  {
    id: 'stockholm-plans', municipalityId: 'stockholm', municipalityName: 'Stockholms stad',
    phase: 'planned', label: 'Stockholms stad · IT-plan',
    url: 'https://upphandling.stockholm/planerade-upphandlingar/',
    load: async () => {
      const batch = await loadStockholmPlans();
      return { ...batch, items: batch.items.map(item => ({ ...item, municipalityId: 'stockholm', municipalityName: 'Stockholms stad', discoveryUrl: 'https://upphandling.stockholm/planerade-upphandlingar/', originalLinks: stockholmOriginalLinks(item.documentUrl) })) };
    },
  },
];
