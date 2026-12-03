import type { Opportunity, OpportunityFilters, OpportunityProvenance, SearchResult, SourceState } from '../types';
import type { IntegrationBatch, MarketRecord } from './integration-types';
import type { MunicipalAdapter } from './municipal-core';
import { municipalItEvidence } from './municipal-core';
import { foldSourceText, isoSourceDate } from './source-parsers';
import { matchesValueRange, valueRange, valueRangeWarning, type ValueRange } from './value-filter';
import { MUNICIPALITIES } from './municipal-registry';

const ELIGIBLE_PHASES = new Set(['open', 'planned', 'dialogue']);
const MUNICIPAL_SOURCE = { id: 'municipal', label: 'Kommunala källflöden', url: '' };

function verifiedDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return isoSourceDate(value);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && isoSourceDate(value) && Number.isFinite(Date.parse(value))) return value;
  return undefined;
}
function deadlinePassed(deadline: string, now: Date): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(deadline)
    ? deadline < now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' })
    : Date.parse(deadline) <= now.getTime();
}
function safeLinks(links: { label: string; url: string }[] | undefined) {
  return (links || []).filter(link => {
    try { const url = new URL(link.url); return url.protocol === 'https:' && !url.username && !url.password; }
    catch { return false; }
  });
}

/** Convert verified source metadata without promoting a register signal or DIS admission to an open tender. */
export function municipalRecordOpportunity(record: MarketRecord, now = new Date()): Opportunity | null {
  if (!ELIGIBLE_PHASES.has(record.kind)) return null;
  const cpv = [...new Set(record.cpv.filter(code => /^\d{8}$/.test(code)))];
  if (record.cpv.length && !cpv.some(code => code.startsWith('72'))) return null;
  const evidence = cpv.length ? municipalItEvidence('', cpv) : municipalItEvidence(`${record.title}. ${record.description}`);
  if (!evidence || !record.itEvidence?.text) return null;
  const phase = record.kind as 'open' | 'planned' | 'dialogue';
  const deadline = phase === 'planned' ? undefined : verifiedDate(record.deadline);
  if (phase !== 'planned' && record.deadline && !deadline) return null;
  if (deadline && deadlinePassed(deadline, now)) return null;
  const links = safeLinks(record.originalLinks);
  const original = safeLinks([{ label: 'Originalunderlag', url: record.sourceUrl }])[0];
  if (!original) return null;
  const fetchedAt = record.fetchedAt;
  return {
    id: `municipal:${record.id}`, source: 'municipal', sourceLabel: record.sourceLabel, sourceUrl: original.url,
    title: record.title, description: record.description, buyer: record.buyer, buyerId: record.buyerId,
    publishedAt: verifiedDate(record.publishedAt) || '', deadline: deadline || null, status: phase, phase,
    cpv, itEvidence: record.itEvidence, location: record.location || 'Leveransplats ej angiven', nuts: [],
    value: record.value, currency: record.currency,
    valueMin: record.valueMin, valueMax: record.valueMax, valueText: record.valueText, valueScope: record.valueScope,
    scopeNote: record.scopeNote, noticeId: record.noticeId, procedureId: record.procurementId,
    municipalityId: record.municipalityId, municipalityName: record.municipalityName,
    plannedAt: verifiedDate(record.plannedAt), plannedPeriod: record.plannedPeriod,
    sourcePeriod: record.sourcePeriod, sourceYears: record.sourceYears,
    dateNote: record.dateNote, details: record.details,
    discoveryUrl: record.discoveryUrl, documentUrl: record.documentUrl, originalLinks: links,
    provenance: [{
      sourceId: record.sourceId, sourceLabel: record.sourceLabel, sourceUrl: record.sourceUrl, recordId: record.id,
      municipalityId: record.municipalityId, municipalityName: record.municipalityName,
      discoveryUrl: record.discoveryUrl, originalLinks: links, fetchedAt,
    }],
  };
}

export function municipalOpportunityValueMatches(item: Opportunity, range: ValueRange): boolean {
  if (!range.active || item.value !== null) return matchesValueRange(item, range);
  const minimum = item.valueMin, maximum = item.valueMax;
  if (minimum === undefined && maximum === undefined) return range.includeUnknown;
  if (item.currency.toUpperCase() !== 'SEK'
    || minimum !== undefined && (!Number.isFinite(minimum) || minimum < 0)
    || maximum !== undefined && (!Number.isFinite(maximum) || maximum < 0)
    || minimum !== undefined && maximum !== undefined && minimum > maximum) return false;
  return (range.min === null || maximum === undefined || maximum >= range.min)
    && (range.max === null || minimum === undefined || minimum <= range.max);
}

/** Source CPV order is not promoted to a primary classification for municipal lists. */
export function isVerifiedItOpportunity(item: Opportunity): boolean {
  if (item.source !== 'municipal') return Boolean(item.cpv[0]?.startsWith('72'));
  if (!item.itEvidence?.text) return false;
  return item.cpv.length ? item.cpv.some(code => /^72\d{6}$/.test(code))
    : municipalItEvidence(`${item.title}. ${item.description}`) !== null;
}

function provenance(item: Opportunity): OpportunityProvenance[] {
  return item.provenance?.length ? item.provenance : [{
    sourceId: item.source, sourceLabel: item.sourceLabel, sourceUrl: item.sourceUrl, recordId: item.id,
    municipalityId: item.municipalityId, municipalityName: item.municipalityName,
    discoveryUrl: item.discoveryUrl, originalLinks: item.originalLinks,
  }];
}
function individualUrlKey(item: Opportunity): string | undefined {
  try {
    const url = new URL(item.sourceUrl);
    if (!['https:', 'http:'].includes(url.protocol)) return undefined;
    if (url.hostname === 'ted.europa.eu') {
      const notice = url.pathname.match(/\/notice\/-\/detail\/(\d+-\d{4})\/?$/)?.[1];
      if (notice) return `notice:ted:${notice.replace(/^0+(?=\d)/, '')}`;
    }
    if (url.hostname === 'app.mercell.com') {
      const notice = url.pathname.match(/^\/tender\/(-?\d+)(?:\/|$)/)?.[1];
      if (notice) return `url:mercell:${notice}`;
    }
    const clira = url.hostname === 'public.clira.io' && /^\/upphandlingAd\/[0-9a-f-]{36}\/?$/i.test(url.pathname);
    const eavrop = url.hostname === 'www.e-avrop.com' && /\/(?:visa\/(?:upphandling|rfi)|e-Upphandling\/(?:Announcement|Rfi))\.aspx$/i.test(url.pathname)
      && [...url.searchParams.keys()].some(key => key.toLowerCase() === 'id');
    const tendsign = /^(?:www\.)?tendsign\.com$/.test(url.hostname)
      && !/list_public_publications\.aspx$/i.test(url.pathname)
      && /(?:notice|publication|announcement|contract)/i.test(url.pathname)
      && Boolean(url.search);
    if (clira || eavrop || tendsign) { url.hash = ''; return `url:${url.href}`; }
  } catch { /* Not an individual public notice address. */ }
  return undefined;
}
function opportunityKeys(item: Opportunity): string[] {
  const sourceScope = item.source === 'municipal' ? item.provenance?.[0]?.sourceId || 'municipal' : item.source;
  const keys = [`id:${sourceScope}:${item.id}`];
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  if (item.noticeId) {
    if (item.source === 'ted' && /^\d+-\d{4}$/.test(item.noticeId)) keys.push(`notice:ted:${item.noticeId.replace(/^0+(?=\d)/, '')}`);
    else if (/^ted:\d+-\d{4}$/.test(item.noticeId)) keys.push(`notice:ted:${item.noticeId.slice(4).replace(/^0+(?=\d)/, '')}`);
    else if (uuid.test(item.noticeId)) keys.push(`notice:${item.noticeId.toLowerCase()}`);
    else if (/^e-avrop:(?:notice|rfi|plan):\d+$/.test(item.noticeId)) keys.push(`notice:${item.noticeId}`);
    else keys.push(`notice:${sourceScope}:${item.noticeId}`);
  }
  const url = individualUrlKey(item); if (url) keys.push(url);
  return keys;
}
function combineOpportunity(a: Opportunity, b: Opportunity): Opportunity {
  const rank = (item: Opportunity) => item.status === 'open' ? 3 : item.status === 'dialogue' ? 2 : item.status === 'planned' ? 1 : 0;
  const tedKeys = (item: Opportunity) => opportunityKeys(item).filter(key => key.startsWith('notice:ted:'));
  const sameTedPublication = tedKeys(a).some(key => tedKeys(b).includes(key));
  // The official notice has buyer parties and typed values that the index may omit.
  // Different publication-time precision must not make its search-index mirror win.
  const preferred = sameTedPublication && (a.source === 'ted' || b.source === 'ted')
    ? a.source === 'ted' ? a : b
    : rank(b) > rank(a) || rank(b) === rank(a) && (b.publishedAt > a.publishedAt
      || b.publishedAt === a.publishedAt && b.source === 'ted' && a.source !== 'ted') ? b : a;
  const entries = [...new Map([...provenance(a), ...provenance(b)].map(entry => [`${entry.sourceId}|${entry.recordId}|${entry.sourceUrl}`, entry])).values()];
  const links = [...new Map([
    ...safeLinks(a.originalLinks), ...safeLinks(b.originalLinks),
    ...entries.map(entry => ({ label: entry.sourceLabel, url: entry.sourceUrl })),
  ].map(link => [link.url, link])).values()];
  const municipalities = new Set(entries.map(entry => entry.municipalityId).filter(Boolean));
  const municipality = municipalities.size === 1 ? entries.find(entry => entry.municipalityId) : undefined;
  return {
    ...preferred, provenance: entries, originalLinks: links,
    municipalityId: preferred.municipalityId || municipality?.municipalityId,
    municipalityName: preferred.municipalityName || municipality?.municipalityName,
  };
}

/** Titles, shared list URLs and procedure IDs are not notice identities. */
export function mergeExactOpportunities(input: Opportunity[]): { items: Opportunity[]; duplicates: number } {
  type Group = { item: Opportunity; keys: Set<string> };
  const groups = new Set<Group>(), byKey = new Map<string, Group>();
  for (const item of input) {
    const keys = opportunityKeys(item);
    const matches = [...new Set(keys.map(key => byKey.get(key)).filter((group): group is Group => Boolean(group)))];
    const group = matches[0] || { item, keys: new Set<string>() };
    if (matches.length) group.item = combineOpportunity(group.item, item);
    for (const other of matches.slice(1)) {
      group.item = combineOpportunity(group.item, other.item);
      other.keys.forEach(key => group.keys.add(key)); groups.delete(other);
    }
    keys.forEach(key => group.keys.add(key)); group.keys.forEach(key => byKey.set(key, group)); groups.add(group);
  }
  return { items: [...groups].map(group => group.item), duplicates: input.length - groups.size };
}

type MunicipalSearchDependencies = {
  adapters?: MunicipalAdapter[];
  load?: (id: string) => Promise<IntegrationBatch>;
  now?: Date;
};
function stateFor(batch: IntegrationBatch): SourceState {
  return {
    id: batch.source.id, label: batch.source.label, url: batch.source.url,
    status: batch.source.status === 'ok' || batch.source.status === 'partial' || batch.source.status === 'error'
      ? batch.source.status : 'not-connected',
    message: batch.source.message, fetchedAt: batch.source.fetchedAt, count: batch.source.count,
  };
}

export async function searchMunicipal(filters: OpportunityFilters = {}, dependencies: MunicipalSearchDependencies = {}): Promise<SearchResult<Opportunity>> {
  const now = dependencies.now || new Date();
  const adapters = dependencies.adapters || (await import('./municipal-adapters')).MUNICIPAL_ADAPTERS;
  const load = dependencies.load || (await import('./integrations')).loadIntegration;
  const status = filters.status || 'open';
  const selected = adapters.filter(adapter => (!filters.municipality || adapter.municipalityId === filters.municipality)
    && (status === 'all' || (adapter.phases || [adapter.phase]).includes(status === 'planned' ? 'planned' : 'open')));
  const page = Math.max(1, Math.min(300, Math.floor(Number(filters.page) || 1)));
  const pageSize = Math.max(1, Math.min(50, Math.floor(Number(filters.limit) || 25)));
  const range = valueRange(filters);
  if (!selected.length) {
    const municipality = MUNICIPALITIES.find(item => item.id === filters.municipality);
    const phase = status === 'planned' ? municipality?.planned : municipality?.open;
    return {
    items: [], total: 0, page, pageSize, hasMore: false, fetchedAt: now.toISOString(), totalIsExact: false,
    warnings: ['Ingen direkt kommunimport är ansluten för detta kommun- och fasurval. Kommunens originallänkar och integrationsstatus finns under Källor och data.'],
    sources: [{ ...MUNICIPAL_SOURCE, ...(municipality ? { label: `${municipality.name} · kommunkällor`, url: phase?.url || municipality.url } : {}),
      status: 'not-connected', count: 0, message: phase?.note || 'Ingen direktimport för det valda kommunurvalet.' }],
    };
  }
  const batches: IntegrationBatch[] = new Array(selected.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(4, selected.length) }, async () => {
    while (next < selected.length) {
      const index = next++, adapter = selected[index];
      try { batches[index] = await load(adapter.id); }
      catch (error) {
        batches[index] = { items: [], source: { id: adapter.id, label: adapter.label, url: adapter.url, status: 'error',
          lastAttemptAt: now.toISOString(), message: error instanceof Error ? error.message.slice(0, 250) : 'Kommunens källa kunde inte läsas.' }, warnings: ['Misslyckad hämtning betyder inte att kommunen saknar upphandlingar.'] };
      }
    }
  }));
  const prefix = (filters.cpv || '72').replace(/0+$/, '') || '72';
  const terms = foldSourceText(filters.query || '').split(/\s+/).filter(Boolean);
  const buyer = foldSourceText(filters.buyer || '');
  const days = Number(filters.days);
  const earliest = days > 0 && days <= 3650 ? now.getTime() - days * 86_400_000 : null;
  const warnings = batches.flatMap(batch => batch.warnings);
  const candidates = batches.flatMap(batch => batch.items.map(record => municipalRecordOpportunity(record, now)))
    .filter((item): item is Opportunity => Boolean(item)).filter(item => {
      if (status !== 'all' && item.status !== status) return false;
      if (prefix !== '72' && !item.cpv.some(code => code.startsWith(prefix))) return false;
      if (buyer && !foldSourceText(item.buyer).includes(buyer)) return false;
      const text = foldSourceText(`${item.title} ${item.description} ${item.buyer} ${item.municipalityName || ''}`);
      if (!terms.every(term => text.includes(term))) return false;
      // The buying municipality does not prove the place of performance.
      if (filters.region && filters.region !== 'SE' && !item.nuts.some(code => code.startsWith(filters.region!))) return false;
      if (earliest !== null && (!item.publishedAt || Date.parse(item.publishedAt) < earliest)) return false;
      return municipalOpportunityValueMatches(item, range);
    });
  const merged = mergeExactOpportunities(candidates);
  const items = merged.items.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
  if (merged.duplicates) warnings.push(`${merged.duplicates} kommunposter med samma verifierade identitet har slagits samman; källhänvisningarna finns kvar.`);
  warnings.push('Kommunflödet omfattar anslutna kommunala listor och planunderlag. Inköps-/avtalssignaler och kvalificering till DIS visas separat i Planer & ramavtal. Textidentifierade IT-tjänster behåller saknade CPV-koder.');
  if (filters.municipality) warnings.push('Kommunfiltret avser de direkt anslutna kommunkällorna. Separata TED- och nationella träffar ingår inte i detta kommunurval.');
  if (prefix !== '72') warnings.push('En specifik CPV-gren kräver en publicerad matchande kod. Textidentifierade kommunposter utan CPV-koder utesluts av detta filter.');
  if (filters.region && filters.region !== 'SE') warnings.push('Kommunens namn används inte som en bekräftad leveransplats. Kommunposter utan publicerad NUTS-kod utesluts av regionfiltret.');
  if (earliest !== null) warnings.push('Publiceringsperioden jämförs bara med källans publiceringsdatum; kommunplaner utan publiceringsdatum utesluts av tidsfiltret.');
  const valueWarning = valueRangeWarning(range); if (valueWarning) warnings.push(valueWarning);
  if (range.active && candidates.some(item => item.value === null && (item.valueMin !== undefined || item.valueMax !== undefined))) warnings.push('Källans värdeintervall tas med när det överlappar valt SEK-intervall. Ingen mittpunkt räknas fram.');
  return {
    items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length, page, pageSize,
    hasMore: page * pageSize < items.length,
    fetchedAt: batches.map(batch => batch.source.fetchedAt).filter((value): value is string => Boolean(value)).sort()[0] || now.toISOString(),
    warnings: [...new Set(warnings)], sources: batches.map(stateFor), totalIsExact: batches.every(batch => batch.source.status === 'ok'),
  };
}
