import type { Opportunity, OpportunityFilters, SearchResult, SourceState } from '../types';
import { cached } from './cache';
import { searchTed } from './ted';
import { searchNational } from './national';
import { valueRange, ValueFilterError } from './value-filter';
import { isVerifiedItOpportunity, mergeExactOpportunities, searchMunicipal } from './municipal-opportunities';

export class InputError extends Error {}
export class SourcesUnavailableError extends Error {
  public result: SearchResult<Opportunity>;
  constructor(result: SearchResult<Opportunity>) {
    super('Datakällorna kunde inte nås. Försök igen om en stund.'); this.result = result;
  }
}

function boundedText(params: URLSearchParams, key: string, maximum = 180): string | undefined {
  const value = params.get(key)?.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!value) return undefined;
  if (value.length > maximum) throw new InputError(`${key}: använd högst ${maximum} tecken.`);
  return value;
}
function integer(params: URLSearchParams, key: string, fallback: number, maximum: number): number {
  const value = params.get(key);
  if (!value) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > maximum) {
    throw new InputError(`${key} måste vara ett heltal mellan 1 och ${maximum}.`);
  }
  return Number(value);
}

export function itCpv(value?: string): string {
  if (!value || value === 'all') return '72';
  if (!/^72\d{0,6}$/.test(value)) throw new InputError('Portalen visar enbart IT-tjänster och IT-konsulter. Välj en CPV-kod inom 72.');
  return value.length === 8 ? value.replace(/0+$/, '') : value;
}

export function parseOpportunityFilters(params: URLSearchParams): OpportunityFilters {
  let source = params.get('source') || 'all';
  if (!['all', 'ted', 'national', 'municipal'].includes(source)) throw new InputError('Välj källa: alla, TED, nationella annonser eller kommunkällor.');
  const status = params.get('status') || 'open';
  if (!['open', 'planned', 'dialogue', 'all'].includes(status)) throw new InputError('Välj öppna annonser, planerade upphandlingar eller dialog/RFI.');
  let municipality = boundedText(params, 'municipality', 60);
  if (municipality === 'all') municipality = undefined;
  if (municipality && !/^[a-z][a-z0-9-]{0,59}$/.test(municipality)) throw new InputError('Välj en kommun från kommunlistan.');
  if (municipality) source = 'municipal';
  let region = boundedText(params, 'region', 8)?.toUpperCase();
  if (region === 'ALL') region = undefined;
  if (region && !/^SE\d{0,3}$/.test(region)) throw new InputError('Välj en svensk region med giltig NUTS-kod.');
  const daysValue = params.get('days');
  const days = !daysValue || daysValue === 'all' ? undefined : String(integer(params, 'days', 30, 3650));
  const includeUnknownRaw = params.get('includeUnknown');
  if (includeUnknownRaw !== null && !['', 'true', 'false', '1', '0'].includes(includeUnknownRaw)) {
    throw new InputError('Välj om annonser med saknat belopp ska ingå.');
  }
  let range;
  try {
    range = valueRange({
      minValue: boundedText(params, 'minValue', 20), maxValue: boundedText(params, 'maxValue', 20),
      includeUnknown: includeUnknownRaw === 'true' || includeUnknownRaw === '1',
    });
  } catch (error) {
    if (error instanceof ValueFilterError) throw new InputError(error.message);
    throw error;
  }
  return {
    query: boundedText(params, 'query', 160), buyer: boundedText(params, 'buyer', 160),
    cpv: itCpv(boundedText(params, 'cpv', 8)), status, source, municipality, days, region,
    page: integer(params, 'page', 1, 300), limit: integer(params, 'limit', 25, 50),
    minValue: range.min === null ? undefined : String(range.min),
    maxValue: range.max === null ? undefined : String(range.max), includeUnknown: range.includeUnknown,
  };
}

const sourceDescription = {
  ted: { id: 'ted', label: 'TED', url: 'https://ted.europa.eu/sv/' },
  national: { id: 'mercell', label: 'Mercell · nationella annonser', url: 'https://app.mercell.com/search?filter=delivery_place_code%3ASE' },
  municipal: { id: 'municipal', label: 'Kommunala källflöden', url: '' },
};

function failure(source: keyof typeof sourceDescription, error: unknown): SourceState {
  const message = error instanceof Error ? error.message.slice(0, 350) : 'Datakällan svarade inte.';
  return { ...sourceDescription[source], status: 'error', message, fetchedAt: new Date().toISOString() };
}

export function mergeOpportunityResults(
  responses: PromiseSettledResult<SearchResult<Opportunity>>[],
  filters: OpportunityFilters,
): SearchResult<Opportunity> {
  const sourceNames = ['ted', 'national', 'municipal'] as const;
  const sources: SourceState[] = [];
  const warnings: string[] = [];
  const candidates: Opportunity[] = [];
  const dates: string[] = [];
  let hasMore = false;
  for (let i = 0; i < responses.length; i += 1) {
    const response = responses[i];
    if (response.status === 'rejected') {
      const state = failure(sourceNames[i], response.reason);
      sources.push(state); warnings.push(`${state.label}: ${state.message}`);
      continue;
    }
    const result = response.value;
    candidates.push(...result.items);
    warnings.push(...result.warnings);
    dates.push(result.fetchedAt);
    hasMore ||= result.hasMore;
    sources.push(...(result.sources?.length ? result.sources : [{ ...sourceDescription[sourceNames[i]], status: 'ok' as const, count: result.total, fetchedAt: result.fetchedAt }]));
  }
  const scoped = candidates.filter(isVerifiedItOpportunity);
  const merged = mergeExactOpportunities(scoped);
  const items = merged.items.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)
    || Number(b.source === 'ted') - Number(a.source === 'ted') || a.id.localeCompare(b.id));
  if (candidates.length > scoped.length) warnings.push(`${candidates.length - scoped.length} poster på sidan uteslöts eftersom IT-tjänsteinnehåll inte kunde styrkas.`);
  if (merged.duplicates) warnings.push(`${merged.duplicates} poster på sidan har slagits samman med stöd av identiska annons-/upphandlings-ID:n eller individuella originallänkar. Samtliga källhänvisningar finns kvar.`);
  warnings.push('Kombinerad sökning fördelar sidutrymmet mellan TED, nationella annonser och direkt anslutna kommunkällor. Antalet avser denna sida; källornas totaler överlappar och ska inte summeras. Dubblettkontrollen gäller den kombinerade sidan.');
  return {
    items, total: items.length, page: filters.page || 1,
    pageSize: Math.min(50, Math.max(1, filters.limit || 25)), hasMore,
    fetchedAt: dates.sort()[0] || new Date().toISOString(), warnings: [...new Set(warnings)], sources,
    totalIsExact: false,
  };
}

type Searchers = {
  ted: (filters: OpportunityFilters) => Promise<SearchResult<Opportunity>>;
  national: (filters: OpportunityFilters) => Promise<SearchResult<Opportunity>>;
  municipal: (filters: OpportunityFilters) => Promise<SearchResult<Opportunity>>;
};
type PageRequest = { source: keyof Searchers; page: number; limit: number; take: boolean };
const DEFAULT_SEARCHERS: Searchers = { ted: searchTed, national: searchNational, municipal: searchMunicipal };

/** Fixed per-source quotas prevent records being discarded between upstream pages. */
export function combinedOpportunityPage(filters: OpportunityFilters): PageRequest[] {
  const limit = Math.min(50, Math.max(1, Math.floor(filters.limit || 25)));
  const page = Math.max(1, Math.floor(filters.page || 1));
  const names = ['ted', 'national', 'municipal'] as const;
  if (limit >= names.length) return names.map((source, index) => ({
    source, page, limit: Math.floor(limit / names.length) + Number(index < limit % names.length), take: true,
  }));
  // For a one- or two-item page, rotate source slots. Non-selected sources are
  // only peeked at their next unread row to determine hasMore; that row is not consumed.
  const offset = (page - 1) * limit;
  return names.map((source, index) => ({
    source, page: Math.floor((offset + 2 - index) / 3) + 1, limit: 1,
    take: Array.from({ length: limit }, (_, item) => (offset + item) % 3).includes(index),
  }));
}

async function sourceSearch(source: keyof Searchers, filters: OpportunityFilters, searchers: Searchers): Promise<SearchResult<Opportunity>> {
  if (source === 'municipal') return searchers.municipal(filters);
  const result = await searchers[source]({ ...filters, status: filters.status === 'dialogue' ? 'planned' : filters.status });
  const normalized = result.items.map(item => /RequestForInformation|MarketConsultation|^RFI$/i.test(item.noticeType || '')
    ? { ...item, status: 'dialogue' as const, phase: 'dialogue' as const } : item);
  const items = normalized.filter(item => filters.status === 'all' || item.status === (filters.status || 'open'));
  if (items.length === result.items.length) return { ...result, items };
  return { ...result, items, totalIsExact: false, warnings: [...result.warnings,
    'Dialog/RFI avgränsas med källans publicerade annonstyp. Källans totalantal kan även innehålla andra planeringsannonser.'] };
}

/** Dependency-injected execution also verifies paging and failures without live providers. */
export async function searchOpportunitySources(filters: OpportunityFilters, searchers: Searchers = DEFAULT_SEARCHERS): Promise<SearchResult<Opportunity>> {
  const safe: OpportunityFilters = { ...filters, cpv: itCpv(filters.cpv), source: filters.municipality ? 'municipal' : filters.source || 'all' };
  if (!['all', 'ted', 'national', 'municipal'].includes(safe.source!)) throw new InputError('Okänd annonskälla.');
  if (!['open', 'planned', 'dialogue', 'all'].includes(safe.status || 'open')) throw new InputError('Okänd upphandlingsfas.');
  valueRange(safe);
  if (safe.source !== 'all') {
    const result = await sourceSearch(safe.source as keyof Searchers, safe, searchers);
    if (result.sources?.length && result.sources.every(source => source.status === 'error')) throw new SourcesUnavailableError(result);
    return result;
  }
  const requests = combinedOpportunityPage(safe);
  const results = await Promise.allSettled(requests.map(async request => {
    const result = await sourceSearch(request.source, { ...safe, page: request.page, limit: request.limit }, searchers);
    return request.take ? result : { ...result, items: [], hasMore: result.items.length > 0 || result.hasMore };
  }));
  const merged = mergeOpportunityResults(results, safe);
  if (merged.sources?.length && merged.sources.every(source => source.status === 'error')) throw new SourcesUnavailableError(merged);
  return merged;
}

export async function searchOpportunities(filters: OpportunityFilters): Promise<SearchResult<Opportunity>> {
  const safe = { ...filters, cpv: itCpv(filters.cpv), source: filters.municipality ? 'municipal' : filters.source };
  valueRange(safe);
  return cached(`opportunities:${JSON.stringify(safe)}`, () => searchOpportunitySources(safe), 120000);
}
