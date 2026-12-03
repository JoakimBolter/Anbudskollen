import type { Opportunity, OpportunityFilters, SearchResult } from '../types';
import { matchesValueRange, valueRange, valueRangeWarning } from './value-filter';
import { requestMemo } from './request-cache';

/**
 * Read-only public Mercell search. The public endpoint intentionally permits only
 * geographic, archive, buyer-id and indexed-at filters. It does NOT implement a
 * public CPV/text filter. We therefore inspect a bounded, cached Swedish slice,
 * label its scope, and apply all unsupported filters here instead of presenting
 * an upstream unfiltered total as an IT-market total.
 */
const SEARCH_URL = 'https://search-service-api.discover.app.mercell.com/public/api/v1/search';
const PUBLIC_SEARCH = 'https://app.mercell.com/search?filter=delivery_place_code%3ASE';
const UPSTREAM_PAGE_SIZE = 200;
const MAX_PAGES = 5;
const CACHE_MS = 10 * 60 * 1000;

type MercellRecord = {
  id?: string | number; title?: string; description?: string; authority?: string;
  authorityCountryCode?: string; authorityTown?: string; publicationDate?: string;
  deadline?: string | null; deadlineDate?: string | null; tenderStatus?: string;
  cpvCodes?: string[]; deliveryPlaceCodes?: string[]; deliveryPlaceNames?: string[];
  value?: number | null; valueUnit?: string | null; docTypeCode?: string;
  boppCategory?: string; sourceId?: string; sourceNoticeId?: string; repsNoticeId?: string;
};
type MercellResponse = { results?: MercellRecord[]; numRes?: number; page?: number; pageSize?: number };
type Snapshot = { records: MercellRecord[]; upstreamTotal: number; fetchedAt: string; warnings: string[] };
let cached: { expiresAt: number; snapshot: Snapshot } | undefined;

function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function character(n: number) { return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '\uFFFD'; }
function clean(value: unknown): string {
  return text(value).replace(/<[^>]*>/g, ' ').replace(/&#x([0-9a-f]+);/gi, (_, n) => character(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => character(Number(n)))
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
}
function fold(value: string) { return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('sv-SE'); }
function validDate(value: unknown): string | null {
  const s = text(value); return s && Number.isFinite(Date.parse(s)) ? s : null;
}
function pageUrl(page: number): string {
  const u = new URL(SEARCH_URL);
  u.searchParams.append('filter', 'delivery_place_code:SE');
  u.searchParams.set('pageSize', String(UPSTREAM_PAGE_SIZE));
  u.searchParams.set('page', String(page));
  return u.toString();
}
async function fetchPage(page: number): Promise<MercellResponse> {
  const r = await fetch(pageUrl(page), {
    headers: { Accept: 'application/json', 'User-Agent': 'Anbudskollen/1.0 (public procurement search)' },
    signal: AbortSignal.timeout(16000),
  });
  if (!r.ok) throw new Error(`Mercells publika sökning svarade HTTP ${r.status}.`);
  const result = await r.json() as MercellResponse;
  if (!Array.isArray(result.results)) throw new Error('Mercell svarade med ett oväntat dataformat.');
  return result;
}
async function loadSnapshot(): Promise<Snapshot> {
  if (cached && cached.expiresAt > Date.now()) return cached.snapshot;
  return requestMemo('national:mercell-snapshot', async () => {
    const first = await fetchPage(1);
    const upstreamTotal = Number(first.numRes) || first.results!.length;
    const neededPages = Math.min(MAX_PAGES, Math.max(1, Math.ceil(upstreamTotal / UPSTREAM_PAGE_SIZE)));
    const records = [...first.results!];
    const warnings: string[] = [];
    // At most four independent additional requests; no unrestricted crawl.
    const rest = await Promise.allSettled(Array.from({ length: neededPages - 1 }, (_, i) => fetchPage(i + 2)));
    for (const result of rest) {
      if (result.status === 'fulfilled') records.push(...result.value.results!);
      else warnings.push('En del av Mercells listningssidor kunde inte hämtas. Nationella träffar kan saknas.');
    }
    const snapshot = { records, upstreamTotal, fetchedAt: new Date().toISOString(), warnings: [...new Set(warnings)] };
    cached = { expiresAt: Date.now() + CACHE_MS, snapshot };
    return snapshot;
  });
}

export function normalizeNationalRecord(record: MercellRecord, now = Date.now()): Opportunity | null {
  if (text(record.authorityCountryCode).toUpperCase() !== 'SE') return null;
  // TED is ingested directly. Excluding its Mercell mirrors prevents double counts.
  if (text(record.sourceId).toUpperCase() === 'TED') return null;
  const cpv = [...new Set((record.cpvCodes ?? []).map(String).filter(x => /^\d{8}$/.test(x)))];
  // Restrict the main classification to IT services; software/hardware supplies
  // whose primary classification is 48/30 are not included through a secondary CPV.
  if (!cpv[0]?.startsWith('72')) return null;
  const id = String(record.id ?? '');
  const title = clean(record.title);
  if (!/^-?\d+$/.test(id) || !title) return null;
  const type = text(record.docTypeCode);
  const excludedTypes = /Award|VoluntaryExAnte|Cancellation|Cancel|Modification|ContractChange/i;
  if (excludedTypes.test(type)) return null;
  const deadline = validDate(record.deadline) || validDate(record.deadlineDate);
  const planned = record.boppCategory === 'UpcomingTenders' || /RequestForInformation|PriorInformation|Planning|MarketConsultation/i.test(type);
  const deadlineOpen = !deadline || (/^\d{4}-\d{2}-\d{2}$/.test(deadline)
    ? deadline >= new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' })
    : Date.parse(deadline) >= now);
  const open = !planned && (record.tenderStatus === 'Open' || record.tenderStatus === 'NoTimeLimit')
    && deadlineOpen;
  if (planned && !deadlineOpen) return null;
  if (!planned && !open) return null;
  const origin = clean(record.sourceId);
  const stableId = text(record.repsNoticeId) || `${origin}:${text(record.sourceNoticeId) || id}`;
  const buyer = clean(record.authority) || 'Köpare saknas i källan';
  const locations = (record.deliveryPlaceNames ?? []).map(clean).filter(Boolean);
  return {
    id: `mercell:${stableId}`, source: 'mercell', sourceLabel: origin && origin !== 'Mercell' ? `Mercell · ${origin}` : 'Mercell',
    sourceUrl: `https://app.mercell.com/tender/${encodeURIComponent(id)}`,
    title, description: clean(record.description), buyer, buyerId: '',
    publishedAt: validDate(record.publicationDate) || '', deadline, status: planned ? 'planned' : 'open',
    cpv, location: locations.length ? locations.join(', ') : clean(record.authorityTown).replace(`${buyer}, `, '') || 'Sverige',
    nuts: (record.deliveryPlaceCodes ?? []).filter(x => /^SE[0-9]*$/.test(x)),
    value: typeof record.value === 'number' && Number.isFinite(record.value) && record.value >= 0 ? record.value : null,
    currency: text(record.valueUnit).toUpperCase(), noticeType: type,
    noticeId: text(record.sourceNoticeId) || undefined,
  };
}

export async function searchNational(filters: OpportunityFilters = {}): Promise<SearchResult<Opportunity>> {
  const range = valueRange(filters);
  const page = Math.max(1, Math.min(100, Math.floor(Number(filters.page) || 1)));
  const pageSize = Math.max(1, Math.min(50, Math.floor(Number(filters.limit) || 25)));
  const snapshot = await loadSnapshot();
  const now = Date.now();
  const requestedCpv = text(filters.cpv);
  const prefix = /^72\d{0,6}$/.test(requestedCpv) ? requestedCpv.replace(/0+$/, '') || '72' : '72';
  const terms = fold(text(filters.query)).split(/\s+/).filter(Boolean);
  const buyer = fold(text(filters.buyer));
  const region = text(filters.region);
  const days = Number(filters.days);
  const earliest = days > 0 && days <= 3650 ? now - days * 86400000 : null;
  const selectedStatus = filters.status === 'planned' ? 'planned' : filters.status === 'all' ? 'all' : 'open';
  const seen = new Set<string>();
  const items = snapshot.records.map(r => normalizeNationalRecord(r, now)).filter((r): r is Opportunity => r !== null)
    .filter(r => {
      if (seen.has(r.id)) return false;
      seen.add(r.id);
      if (selectedStatus !== 'all' && r.status !== selectedStatus) return false;
      if (!r.cpv.some(c => c.startsWith(prefix))) return false;
      if (buyer && !fold(r.buyer).includes(buyer)) return false;
      if (terms.length && !terms.every(t => fold(`${r.title} ${r.description} ${r.buyer}`).includes(t))) return false;
      if (region && region !== 'SE' && !r.nuts.some(n => n.startsWith(region))) return false;
      if (earliest !== null && (!r.publishedAt || Date.parse(r.publishedAt) < earliest)) return false;
      if (!matchesValueRange(r, range)) return false;
      return true;
    })
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  const limited = snapshot.records.length < snapshot.upstreamTotal;
  const coverage = `Nationella annonser: IT-träffar i de ${snapshot.records.length.toLocaleString('sv-SE')} senast hämtade svenska posterna hos Mercell. Sökning och filter gäller detta urval. TED-kopior är borttagna.`;
  const warnings = [...snapshot.warnings, coverage];
  const valueWarning = valueRangeWarning(range);
  if (valueWarning) warnings.push(valueWarning);
  if (limited) warnings.push('Äldre, fortfarande öppna nationella annonser kan saknas. Resultatet visar inte hela marknaden.');
  return {
    items: items.slice((page - 1) * pageSize, page * pageSize), total: items.length,
    page, pageSize, hasMore: page * pageSize < items.length,
    fetchedAt: snapshot.fetchedAt, warnings, totalIsExact: false, queryUrl: pageUrl(1),
    sources: [{ id: 'mercell', label: 'Mercell · nationella annonser', status: limited || snapshot.warnings.length ? 'partial' : 'ok',
      count: items.length, fetchedAt: snapshot.fetchedAt, message: coverage, url: PUBLIC_SEARCH }],
  };
}
