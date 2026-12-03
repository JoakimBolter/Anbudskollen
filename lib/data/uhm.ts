import type { Award, BuyerHistory, HistoryFilters, SearchResult } from '../types';
import { cached } from './cache';

export const UHM_YEARS = [2025, 2024, 2023, 2022, 2021] as const;
export const UHM_WINNERS_DATASET = '582c2145-af7d-4eb5-a02d-dffd60585ff0';
export const UHM_BIDS_DATASET = '14137f50-c74a-4502-8814-75bf1dbe2a04';
export const UHM_SOURCE_URL = 'https://www.upphandlingsmyndigheten.se/om-oss/var-oppna-data/';
const BASE = 'https://catalog.upphandlingsmyndigheten.se/rowstore/dataset/';
const BUYER_LIMIT = 1000;
type Row = Record<string, string>;
type RowPage = { results: Row[]; resultCount: number; offset: number; limit: number; next?: string; fetchedAt: string };

const clean = (value: unknown) => String(value ?? '').trim();
const known = (value: unknown) => {
  const text = clean(value);
  return /^(uppgift saknas|saknas|ej angivet|null|undefined)$/i.test(text) ? '' : text;
};
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (value: string) => `^${escapeRegex(value)}$`;
const contains = (value: string) => `(?i)${escapeRegex(value.trim().slice(0, 180))}`;

/** Accept Swedish organisation numbers, VAT IDs, and the 16-prefixed form. */
export function normalizeOrganisationId(value: string | undefined): string {
  const input = (value || '').toUpperCase().replace(/[\s\-.:]/g, '');
  if (/^\d{10}$/.test(input)) return input;
  if (/^SE\d{10}01$/.test(input)) return input.slice(2, 12);
  if (/^SE\d{10}$/.test(input)) return input.slice(2);
  if (/^16\d{10}$/.test(input)) return input.slice(2);
  return '';
}

export function normalizeHistoryCpv(value?: string) {
  const cpv = (value || '72').trim().replace(/\*$/, '');
  if (!/^72\d{0,6}$/.test(cpv)) return '72';
  return cpv.length === 8 ? cpv.replace(/0+$/, '') : cpv;
}

function queryParams(filters: HistoryFilters, exactBuyer = false, bids = false) {
  const params = new URLSearchParams();
  // Every history view is explicitly restricted to IT services (main CPV 72).
  params.set('huvudsaklig cpv-kod', `^${normalizeHistoryCpv(filters.cpv)}`);
  if (filters.year && /^20\d{2}$/.test(filters.year)) {
    params.set(bids ? '\uFEFFår' : 'år', exact(filters.year));
  }
  if (filters.query?.trim()) params.set('upphandlingens titel', contains(filters.query));
  const id = normalizeOrganisationId(filters.buyerId);
  if (id) params.set('organisationsnummer för köpare', exact(id));
  else if (filters.buyer?.trim()) {
    params.set('namn för köpare', exactBuyer ? `(?i)${exact(filters.buyer.trim())}` : contains(filters.buyer));
  }
  if (!bids && filters.supplier?.trim()) {
    const supplierId = normalizeOrganisationId(filters.supplier);
    params.set(supplierId ? 'organisationsnummer för leverantör' : 'namn för leverantör', supplierId ? exact(supplierId) : contains(filters.supplier));
  }
  return params;
}

function urlFor(dataset: string, params: URLSearchParams, offset = 0, limit = 50) {
  const query = new URLSearchParams(params);
  query.set('_offset', String(offset));
  query.set('_limit', String(Math.max(1, Math.min(500, limit))));
  return `${BASE}${dataset}/json?${query}`;
}

async function fetchPage(dataset: string, params: URLSearchParams, offset: number, limit: number): Promise<RowPage> {
  const url = urlFor(dataset, params, offset, limit);
  return cached(`uhm:v2:${url}`, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
      if (!response.ok) throw new Error(`Upphandlingsmyndighetens API svarade med HTTP ${response.status}. Försök igen om en stund.`);
      const data = await response.json() as RowPage;
      if (!Array.isArray(data.results) || !Number.isFinite(data.resultCount)) {
        throw new Error('Upphandlingsmyndigheten returnerade ett oväntat dataformat.');
      }
      // The CSV-derived datasets have a BOM on different first-column names.
      return { ...data, fetchedAt: new Date().toISOString(), results: data.results.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key.replace(/^\uFEFF/, ''), clean(value)]))) };
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Upphandlingsmyndighetens API tog för lång tid att svara. Försök igen.');
      throw error;
    } finally { clearTimeout(timeout); }
  }, 300000);
}

function rowToAward(row: Row, index: number): Award {
  const procurementId = known(row['upphandlings-id']);
  const lotId = known(row['anbudsområdes-id']);
  const supplierId = known(row['organisationsnummer för leverantör']);
  const cpv = known(row['huvudsaklig cpv-kod']);
  const rawBuyerId = known(row['organisationsnummer för köpare']);
  const buyerId = normalizeOrganisationId(rawBuyerId);
  const buyer = known(row['namn för köpare']);
  const year = Number(row['år']) || 0;
  const advertisingDatabase = known(row['annonsdatabas']);
  const source = new URLSearchParams({ 'upphandlings-id': exact(procurementId) });
  if (rawBuyerId) source.set('organisationsnummer för köpare', exact(rawBuyerId));
  else if (buyer) source.set('namn för köpare', exact(buyer));
  if (year) source.set('år', exact(String(year)));
  if (advertisingDatabase) source.set('annonsdatabas', exact(advertisingDatabase));
  if (supplierId) source.set('organisationsnummer för leverantör', exact(supplierId));
  if (lotId) source.set('\uFEFFanbudsområdes-id', exact(lotId));
  return {
    id: JSON.stringify([buyerId || buyer.toLocaleLowerCase('sv-SE'), year, advertisingDatabase, procurementId, lotId, supplierId || known(row['namn för leverantör']), index]),
    procurementId, lotId, title: known(row['upphandlingens titel']) || 'Titel saknas',
    buyer: buyer || 'Köpare saknas', buyerId,
    supplier: known(row['namn för leverantör']) || 'Leverantör saknas', supplierId,
    year, publicationDate: known(row['publiceringsdatum']), advertisingDatabase,
    cpv: cpv.match(/^\d{8}/)?.[0] || '', cpvLabel: cpv.replace(/^\d{8}\s*/, ''),
    contractType: known(row['typ av avtal']), sourceUrl: urlFor(UHM_WINNERS_DATASET, source),
    bids: null, value: null, currency: 'SEK',
  };
}

function scopeWarnings(filters: HistoryFilters): string[] {
  const warnings = ['IT-historiken omfattar huvud-CPV 72 och efterannonserade upphandlingar med leverantörsuppgifter. År avser upphandlingens annonseringsår.'];
  if (filters.cpv && !/^72\d{0,6}\*?$/.test(filters.cpv.trim())) warnings.push('CPV-filtret har avgränsats till IT-tjänster (72).');
  if (filters.buyerId && !normalizeOrganisationId(filters.buyerId)) warnings.push('Köparens organisationsnummer kunde inte tolkas som ett svenskt organisationsnummer.');
  return warnings;
}

function procurementKey(item: Pick<Award, 'buyerId' | 'buyer' | 'year' | 'procurementId' | 'advertisingDatabase'>) {
  const buyerIdentity = normalizeOrganisationId(item.buyerId) || `name:${item.buyer.trim().toLocaleLowerCase('sv-SE')}`;
  return JSON.stringify([buyerIdentity, item.year, item.advertisingDatabase || '', item.procurementId]);
}

function lotKey(item: Pick<Award, 'buyerId' | 'buyer' | 'year' | 'procurementId' | 'advertisingDatabase' | 'lotId'>) {
  return JSON.stringify([procurementKey(item), item.lotId]);
}

export async function searchHistory(filters: HistoryFilters = {}): Promise<SearchResult<Award>> {
  const page = Math.max(1, Math.min(10000, Math.floor(Number(filters.page) || 1)));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(filters.limit) || 50)));
  const offset = (page - 1) * pageSize;
  const params = queryParams(filters);
  const result = await fetchPage(UHM_WINNERS_DATASET, params, offset, pageSize);
  const fetchedAt = result.fetchedAt;
  return {
    items: result.results.map((row, i) => rowToAward(row, offset + i)),
    total: result.resultCount, page, pageSize, hasMore: offset + result.results.length < result.resultCount,
    fetchedAt, warnings: [...scopeWarnings(filters), 'En rad är en leverantörstilldelning på ett anbudsområde. Flera rader kan avse samma upphandling.'],
    queryUrl: urlFor(UHM_WINNERS_DATASET, params, offset, pageSize), totalIsExact: true,
    sources: [{ id: 'uhm', label: 'Upphandlingsmyndigheten', status: 'ok', count: result.resultCount, fetchedAt, url: UHM_SOURCE_URL }],
  };
}

async function collectBuyerRows(dataset: string, params: URLSearchParams) {
  const first = await fetchPage(dataset, params, 0, 500);
  let rows = first.results;
  let fetchedAt = first.fetchedAt;
  let incomplete = false;
  if (first.resultCount > rows.length && rows.length === 500) {
    try { const second = await fetchPage(dataset, params, 500, BUYER_LIMIT - 500); rows = [...rows, ...second.results]; fetchedAt = [fetchedAt, second.fetchedAt].sort()[0]; }
    catch { incomplete = true; }
  }
  return { rows, total: first.resultCount, incomplete, truncated: rows.length < first.resultCount, fetchedAt };
}

export async function getBuyerHistory(filters: HistoryFilters): Promise<BuyerHistory> {
  const warnings = scopeWarnings(filters);
  const normalId = normalizeOrganisationId(filters.buyerId);
  const buyerName = filters.buyer?.trim() || '';
  if (!normalId && !buyerName) {
    return { items: [], totalRows: 0, inspectedRows: 0, uniqueProcurements: 0, suppliers: [], years: [], averageBids: null, bidsSample: 0, matchType: 'none', buyer: '', buyerId: '', fetchedAt: new Date().toISOString(), warnings: ['Välj en köpare för att se tidigare IT-tilldelningar.'], sourceUrl: UHM_SOURCE_URL };
  }
  let effectiveFilters = { ...filters, buyerId: normalId };
  let matchType: BuyerHistory['matchType'] = normalId ? 'organisation' : 'name';
  let params = queryParams(effectiveFilters, true);
  let result = await collectBuyerRows(UHM_WINNERS_DATASET, params);
  // A name fallback is exact (case-insensitive), never a fuzzy identity merge.
  if (normalId && result.total === 0 && buyerName) {
    effectiveFilters = { ...filters, buyerId: '' };
    const nameParams = queryParams(effectiveFilters, true);
    const nameResult = await collectBuyerRows(UHM_WINNERS_DATASET, nameParams);
    if (nameResult.total > 0) { result = nameResult; params = nameParams; matchType = 'name'; }
  }
  if (result.total === 0) matchType = 'none';
  if (matchType === 'name') warnings.push('Historiken är matchad på exakt köparnamn. Kontrollera organisationsnumret innan affärsbeslut; namnet bekräftar inte juridisk identitet.');
  if (result.truncated) warnings.push(`Analysen bygger på ${result.rows.length.toLocaleString('sv-SE')} av ${result.total.toLocaleString('sv-SE')} tilldelningsrader. Avgränsa år eller IT-kategori för ett fullständigare urval.`);
  if (result.incomplete) warnings.push('Nästa sida från källan kunde inte hämtas. Delanalysen bygger på de rader som kunde läsas.');
  const items = result.rows.map(rowToAward);
  const matchedBuyerIds = [...new Set(items.map(item => item.buyerId).filter(Boolean))];
  if (matchType === 'name') {
    const candidates = new Map<string, { name: string; id: string; observedRows: number; sourceUrl: string }>();
    result.rows.forEach((row, index) => {
      const item = items[index];
      const rawId = known(row['organisationsnummer för köpare']);
      const identity = item.buyerId || `unresolved:${rawId}`;
      const candidateParams = queryParams({ ...filters, buyer: item.buyer, buyerId: item.buyerId }, true);
      if (rawId) candidateParams.set('organisationsnummer för köpare', exact(rawId));
      const entry = candidates.get(identity) || { name: item.buyer, id: item.buyerId, observedRows: 0, sourceUrl: urlFor(UHM_WINNERS_DATASET, candidateParams, 0, 500) };
      entry.observedRows++; candidates.set(identity, entry);
    });
    if (candidates.size > 1) {
      warnings.push('Det exakta köparnamnet förekommer med flera organisationsnummer eller med saknad identitet. Välj köpare innan en sammanställd analys visas.');
      return {
        items: [], totalRows: result.total, inspectedRows: result.rows.length, uniqueProcurements: 0, suppliers: [], years: [], averageBids: null, bidsSample: 0,
        matchType: 'none', buyer: buyerName, buyerId: '', fetchedAt: result.fetchedAt, warnings,
        sourceUrl: urlFor(UHM_WINNERS_DATASET, params, 0, 500), candidates: [...candidates.values()].sort((a, b) => b.observedRows - a.observedRows),
      };
    }
  }
  const inconsistentYears = items.filter(item => item.year && /^\d{4}-/.test(item.publicationDate) && String(item.year) !== item.publicationDate.slice(0, 4)).length;
  if (inconsistentYears) warnings.push(`${inconsistentYears} tilldelningsrader har olika år i källans årsfält och publiceringsdatum. Årsfiltret följer källans årsfält; kontrollera dessa källposter.`);
  const procurementIds = new Set(items.filter(item => item.procurementId).map(procurementKey));
  const supplierMap = new Map<string, { name: string; id: string; procurements: Set<string> }>();
  const yearsMap = new Map<number, Set<string>>();
  for (const item of items) {
    if (item.procurementId && (item.supplierId || item.supplier !== 'Leverantör saknas')) {
      const key = item.supplierId || item.supplier.toLocaleLowerCase('sv-SE');
      const existing = supplierMap.get(key) || { name: item.supplier, id: item.supplierId, procurements: new Set<string>() };
      existing.procurements.add(procurementKey(item)); supplierMap.set(key, existing);
    }
    if (item.year && item.procurementId) {
      const set = yearsMap.get(item.year) || new Set<string>(); set.add(procurementKey(item)); yearsMap.set(item.year, set);
    }
  }
  let averageBids: number | null = null;
  let bidsSample = 0;
  let fetchedAt = result.fetchedAt;
  if (items.length) {
    try {
      const bidResult = await collectBuyerRows(UHM_BIDS_DATASET, queryParams(effectiveFilters, true, true));
      fetchedAt = [fetchedAt, bidResult.fetchedAt].sort()[0];
      const bidsByLot = new Map<string, number>();
      const conflictingLots = new Set<string>();
      for (const row of bidResult.rows) {
        const lot = known(row['anbudsområdes-id']);
        const procurement = known(row['upphandlings-id']);
        const value = Number(known(row['antal anbud']).replace(',', '.'));
        if (!lot || !procurement || !known(row['antal anbud']) || !Number.isFinite(value) || value < 1 || !Number.isInteger(value)) continue;
        const key = lotKey({ buyerId: known(row['organisationsnummer för köpare']), buyer: known(row['namn för köpare']), year: Number(row['år']) || 0, procurementId: procurement, lotId: lot, advertisingDatabase: known(row['annonsdatabas']) });
        if (bidsByLot.has(key) && bidsByLot.get(key) !== value) conflictingLots.add(key);
        else bidsByLot.set(key, value);
      }
      const included = new Map<string, number>();
      for (const item of items) {
        const key = lotKey(item);
        if (!conflictingLots.has(key) && bidsByLot.has(key)) {
          item.bids = bidsByLot.get(key)!; included.set(key, item.bids);
        }
      }
      bidsSample = included.size;
      if (bidsSample) averageBids = [...included.values()].reduce((sum, value) => sum + value, 0) / bidsSample;
      if (bidResult.truncated) warnings.push('Anbudsstatistiken är begränsad till hämtade anbudsområden. Snittet avser endast säkert länkade anbudsområden.');
      if (conflictingLots.size) warnings.push('Anbudsområden med motstridiga antal anbud har uteslutits ur genomsnittet.');
    } catch { warnings.push('Antal anbud kunde inte hämtas. Vinnare och tilldelningar visas utan konkurrenssnitt.'); }
  }
  warnings.push('Vinnande ramavtalsleverantör innebär inte garanterad försäljning. En upphandling kan ha flera vinnare; leverantörernas andelar kan därför summera till mer än 100 %.');
  items.sort((a, b) => b.publicationDate.localeCompare(a.publicationDate) || a.title.localeCompare(b.title, 'sv'));
  return {
    items, totalRows: result.total, inspectedRows: items.length, uniqueProcurements: procurementIds.size,
    suppliers: [...supplierMap.values()].map(supplier => ({ name: supplier.name, id: supplier.id, wins: supplier.procurements.size, share: procurementIds.size ? supplier.procurements.size / procurementIds.size * 100 : 0 })).sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name, 'sv')),
    years: [...yearsMap.entries()].map(([year, ids]) => ({ year, procurements: ids.size })).sort((a, b) => a.year - b.year),
    averageBids, bidsSample, matchType, buyer: buyerName || items[0]?.buyer || '', buyerId: matchType === 'organisation' ? normalId : (matchType === 'name' && matchedBuyerIds.length === 1 ? matchedBuyerIds[0] : ''),
    fetchedAt, warnings, sourceUrl: urlFor(UHM_WINNERS_DATASET, params, 0, 500),
  };
}
