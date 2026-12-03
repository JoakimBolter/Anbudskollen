import { cached } from './cache';
import type { IntegrationState } from './integration-types';

const API = 'https://api.gleif.org/api/v1/lei-records';
const SOURCE_URL = 'https://www.gleif.org/en/lei-data/gleif-api';
const MAX_RESPONSE_BYTES = 1024 * 1024;

export type OrganisationEvidenceRecord = {
  lei: string;
  name: string;
  organisationId: string;
  jurisdiction: string;
  city: string;
  entityStatus: string;
  registrationStatus: string;
  updatedAt: string;
  sourceUrl: string;
};
export type OrganisationEvidenceResult = {
  requestedId: string;
  records: OrganisationEvidenceRecord[];
  matchType: 'organisation' | 'none';
  source: IntegrationState;
  warnings: string[];
};

type GleifRecord = {
  id?: unknown;
  attributes?: {
    lei?: unknown;
    entity?: {
      legalName?: { name?: unknown };
      registeredAs?: unknown;
      jurisdiction?: unknown;
      legalAddress?: { country?: unknown; city?: unknown };
      status?: unknown;
    };
    registration?: { status?: unknown; lastUpdateDate?: unknown };
  };
};
type GleifResult = { data?: GleifRecord[]; meta?: { goldenCopy?: { publishDate?: unknown }; pagination?: { total?: unknown; lastPage?: unknown } } };

function text(value: unknown, length = 240) { return typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, length) : ''; }
function isoDate(value: unknown) { const result = text(value); return result && Number.isFinite(Date.parse(result)) ? new Date(result).toISOString() : ''; }

/** No names or arbitrary search expressions are sent to the external provider. */
export function normalizeSwedishOrganisationId(value: string): string {
  let compact = value.trim().replace(/[\s-]/g, '');
  if (/^SE\d{10}01$/i.test(compact)) compact = compact.slice(2, 12);
  // Legal Swedish organisation numbers use a third digit of at least two.
  // Personal identity numbers are deliberately excluded from this lookup.
  if (!/^\d{2}[2-9]\d{7}$/.test(compact)) throw new Error('Ange ett svenskt organisationsnummer med 10 siffror för att hämta företagsidentitet.');
  return compact;
}

/** Ignore upstream search claims; independently require exact ID and Sweden. */
export function normalizeGleifRecord(record: GleifRecord, requestedId: string): OrganisationEvidenceRecord | null {
  const attributes = record?.attributes;
  const entity = attributes?.entity;
  if (!attributes || !entity) return null;
  let registeredAs: string;
  try { registeredAs = normalizeSwedishOrganisationId(text(entity.registeredAs)); } catch { return null; }
  const jurisdiction = text(entity.jurisdiction).toUpperCase();
  const country = text(entity.legalAddress?.country).toUpperCase();
  if (registeredAs !== requestedId || country !== 'SE' || !/^SE(?:-[A-Z0-9]{1,3})?$/.test(jurisdiction)) return null;
  const lei = text(attributes.lei || record.id, 20).toUpperCase();
  const name = text(entity.legalName?.name);
  if (!/^[A-Z0-9]{18}\d{2}$/.test(lei) || !name) return null;
  return {
    lei, name, organisationId: registeredAs, jurisdiction,
    city: text(entity.legalAddress?.city), entityStatus: text(entity.status, 50),
    registrationStatus: text(attributes.registration?.status, 50),
    updatedAt: isoDate(attributes.registration?.lastUpdateDate),
    sourceUrl: `https://search.gleif.org/#/record/${lei}`,
  };
}

async function fetchGleif(identifier: string): Promise<GleifResult> {
  const url = new URL(API);
  url.searchParams.set('filter[entity.registeredAs]', identifier);
  url.searchParams.set('filter[entity.legalAddress.country]', 'SE');
  url.searchParams.set('page[size]', '10');
  const response = await fetch(url.toString(), {
    headers: { Accept: 'application/vnd.api+json' }, signal: AbortSignal.timeout(14000), redirect: 'manual',
  });
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    await response.body?.cancel();
    throw new Error('GLEIF omdirigerade förfrågan. Ingen omdirigering följdes och ingen identitet har verifierats.');
  }
  if (!response.ok) throw new Error(`GLEIF svarade HTTP ${response.status}. Företagsidentiteten kunde inte kontrolleras.`);
  const declaredLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) throw new Error('GLEIF-svaret var större än förväntat.');
  if (!response.body) throw new Error('GLEIF returnerade ett tomt svar.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('GLEIF-svaret var större än förväntat.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { combined.set(chunk, offset); offset += chunk.byteLength; }
  let json: GleifResult;
  try { json = JSON.parse(new TextDecoder().decode(combined)) as GleifResult; }
  catch { throw new Error('GLEIF returnerade ett oläsbart datasvar.'); }
  if (!json || !Array.isArray(json.data)) throw new Error('GLEIF-svaret saknar den förväntade postlistan.');
  return json;
}

export async function getOrganisationEvidence(value: string): Promise<OrganisationEvidenceResult> {
  const requestedId = normalizeSwedishOrganisationId(value);
  return cached(`gleif-identity:${requestedId}`, async () => {
    // Both formats are used by registration authorities. Each request remains
    // an exact ID lookup; names and fuzzy search are not used as a fallback.
    const identifiers = [requestedId, `${requestedId.slice(0, 6)}-${requestedId.slice(6)}`];
    const responses = await Promise.allSettled(identifiers.map(fetchGleif));
    const successful = responses.filter((response): response is PromiseFulfilledResult<GleifResult> => response.status === 'fulfilled');
    if (!successful.length) throw responses.find(response => response.status === 'rejected')!.reason;
    const records = [...new Map(successful.flatMap(response => response.value.data!)
      .map(record => normalizeGleifRecord(record, requestedId))
      .filter((record): record is OrganisationEvidenceRecord => record !== null)
      .map(record => [record.lei, record])).values()];
    const incomplete = successful.length !== responses.length || successful.some(response => Number(response.value.meta?.pagination?.lastPage) > 1);
    const fetchedAt = new Date().toISOString();
    const sourceDates = successful.map(response => isoDate(response.value.meta?.goldenCopy?.publishDate)).filter(Boolean).sort();
    return {
      requestedId, records, matchType: records.length ? 'organisation' : 'none',
      source: {
        id: 'gleif', label: 'GLEIF · företagsidentitet', status: incomplete ? 'partial' : 'ok',
        url: SOURCE_URL, fetchedAt, lastAttemptAt: fetchedAt,
        sourceUpdatedAt: sourceDates[0], count: records.length, license: 'CC0',
        cadence: 'Hämtas vid begäran; samma organisationsnummer kan återanvändas ur cache i en timme.',
        message: incomplete ? 'En del av identitetskontrollen kunde inte slutföras. Visade poster har exakt matchande svenskt organisationsnummer.'
          : records.length ? 'Exakt svenskt organisationsnummer matchat mot GLEIF:s LEI-register.' : 'Ingen LEI-post med exakt matchande svenskt organisationsnummer hittades.',
      },
      warnings: ['GLEIF omfattar organisationer med LEI, inte alla svenska företag. En utebliven träff är ingen bedömning av företagets verksamhet eller ekonomiska ställning.', 'LEI-registreringens status och organisationens status är separata uppgifter. Uppgifterna används inte som en automatisk riskpoäng.'],
    };
  }, 60 * 60 * 1000);
}
