import type { SourceState } from '../types';
import type {
  CompetitorIdentity, CompetitorAward, CompetitorSummary, CompetitorMarket, CompetitorProfile,
  CompetitorAwardDetail, CompetitorFilters, CompetitorAwardFilters, CompetitorValueCoverage,
} from './competitor-types';
import { cached } from './cache';
import { normalizeOrganisationId, UHM_WINNERS_DATASET, UHM_BIDS_DATASET, UHM_YEARS } from './uhm';

const BASE = 'https://catalog.upphandlingsmyndigheten.se/rowstore/dataset/';
const VALUES = 'a616c14a-3068-407f-a591-f1e2f142e1d2';
const ROW_LIMIT = 2000;
const VALUE_LIMIT = 100;
type Row = Record<string, string>;
type Page = { rows: Row[]; total: number; fetchedAt: string };
type Collected = Page & { partial: boolean; warnings: string[]; sourceUrl: string };
type Dependencies = { fetcher?: typeof fetch; uncached?: boolean };
export class CompetitorInputError extends Error {}

const known = (value: unknown) => {
  const text = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  return /^(uppgift saknas|saknas|ej angivet|ej angiven|null|undefined)$/i.test(text) ? '' : text;
};
const fold = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('sv-SE');
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (value: string) => `^${escapeRegex(value)}$`;
const unique = <T>(items: T[]) => [...new Set(items)];
const cpvCode = (row: Row) => known(row['huvudsaklig cpv-kod']).match(/^(72\d{6})(?:-\d)?(?:\s|$)/)?.[1] || '';
const dateOnly = (value: string) => {
  const date = known(value).match(/^\d{4}-\d{2}-\d{2}(?:$|T|\s)/)?.[0].trim().replace(/T$/, '') || '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = new Date(`${date}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
};
const amount = (value: string) => {
  const text = known(value).replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const parsed = Number(text); return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};
const orgVariants = (id: string) => `^(?:${[id, `${id.slice(0, 6)}-${id.slice(6)}`, `SE${id}`, `SE${id}01`, `16${id}`].map(escapeRegex).join('|')})$`;

function textParam(params: URLSearchParams, name: string, maximum = 180) {
  const value = (params.get(name) || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (value.length > maximum) throw new CompetitorInputError(`${name}: använd högst ${maximum} tecken.`);
  return value;
}
function itCpv(value?: string) {
  const cpv = (value || '72').trim();
  if (!/^72\d{0,6}$/.test(cpv)) throw new CompetitorInputError('Välj en CPV-kod inom 72: IT-tjänster och IT-konsulter.');
  return cpv.length === 8 ? cpv.replace(/0+$/, '') : cpv;
}
function validYear(value?: string) {
  const year = value === 'all' ? '' : value || '';
  if (year && !UHM_YEARS.some(y => String(y) === year)) throw new CompetitorInputError('UHM-historiken omfattar annonseringsåren 2021–2025.');
  return year;
}
export function parseCompetitorFilters(params: URLSearchParams, profile = false): CompetitorFilters {
  const rawId = textParam(params, 'id', 30), id = normalizeOrganisationId(rawId);
  if (rawId && !id) throw new CompetitorInputError('Ange ett svenskt organisationsnummer, eller lämna fältet tomt och sök med fullständigt namn.');
  const name = textParam(params, 'name');
  if (profile && !id && !name) throw new CompetitorInputError('Ange leverantörens organisationsnummer eller fullständiga namn.');
  const values = textParam(params, 'values', 5);
  if (values && !['true', 'false'].includes(values)) throw new CompetitorInputError('values ska vara true eller false.');
  return {
    query: textParam(params, 'query'), name, id,
    year: validYear(params.has('year') ? textParam(params, 'year', 4) : profile ? '' : String(UHM_YEARS[0])),
    cpv: itCpv(textParam(params, 'cpv', 8)), values: values === 'true',
  };
}
export function parseCompetitorAwardFilters(params: URLSearchParams): CompetitorAwardFilters {
  const procurementId = textParam(params, 'procurementId'), buyer = textParam(params, 'buyer');
  const rawId = textParam(params, 'buyerId', 30), buyerId = normalizeOrganisationId(rawId);
  if (rawId && !buyerId) throw new CompetitorInputError('Köparens organisationsnummer kunde inte tolkas.');
  const year = validYear(textParam(params, 'year', 4));
  if (!procurementId || !year || (!buyerId && !buyer)) throw new CompetitorInputError('Upphandlings-id, annonseringsår och köparidentitet krävs för en säker länkning.');
  return { procurementId, buyer, buyerId, year, database: textParam(params, 'database') };
}

function identity(row: Row, role: 'köpare' | 'leverantör'): CompetitorIdentity {
  const name = known(row[`namn för ${role}`]);
  const rawId = known(row[`organisationsnummer för ${role}`]);
  const id = normalizeOrganisationId(rawId);
  return { key: id ? `org:${id}` : rawId ? `unresolved:${rawId}:${fold(name)}` : `name:${fold(name)}`, name, id, ...(rawId && !id ? { rawId } : {}) };
}
export function competitorProcurementKey(row: Row): string {
  const buyer = identity(row, 'köpare'), year = known(row['år']), procurementId = known(row['upphandlings-id']);
  if (!procurementId || (!buyer.id && !buyer.name && !buyer.rawId) || !UHM_YEARS.some(y => String(y) === year)) return '';
  return JSON.stringify([buyer.key, year, known(row['annonsdatabas']), procurementId]);
}
function sourceParams(row: Row, dataset: string, supplier = false, variants = false) {
  const p = new URLSearchParams({
    [dataset === VALUES ? '\uFEFFupphandlings-id' : 'upphandlings-id']: exact(known(row['upphandlings-id'])),
    [dataset === UHM_BIDS_DATASET ? '\uFEFFår' : 'år']: exact(known(row['år'])),
    annonsdatabas: exact(known(row['annonsdatabas'])),
    'huvudsaklig cpv-kod': '^72',
  });
  const buyer = identity(row, 'köpare');
  if (buyer.id) p.set('organisationsnummer för köpare', variants ? orgVariants(buyer.id) : exact(known(row['organisationsnummer för köpare']) || buyer.id));
  else if (buyer.rawId) p.set('organisationsnummer för köpare', exact(buyer.rawId));
  else p.set('namn för köpare', `(?i)${exact(buyer.name)}`);
  if (supplier) {
    const winner = identity(row, 'leverantör');
    if (winner.id) p.set('organisationsnummer för leverantör', variants ? orgVariants(winner.id) : exact(known(row['organisationsnummer för leverantör']) || winner.id));
    else p.set('namn för leverantör', `(?i)${exact(winner.name)}`);
  }
  return p;
}
function urlFor(dataset: string, params: URLSearchParams, offset = 0, limit = 500) {
  const p = new URLSearchParams(params); p.set('_offset', String(offset)); p.set('_limit', String(limit));
  return `${BASE}${dataset}/json?${p}`;
}
function normalRows(rows: unknown[]): Row[] {
  if (!rows.every(row => row && typeof row === 'object' && !Array.isArray(row))) throw new Error('UHM returnerade ett oväntat radformat.');
  return rows.map(row => Object.fromEntries(Object.entries(row as Record<string, unknown>).map(([key, value]) => [key.replace(/^\uFEFF/, ''), known(value)])));
}
async function fetchPage(dataset: string, params: URLSearchParams, offset: number, deps: Dependencies): Promise<Page> {
  const url = urlFor(dataset, params, offset);
  const load = async () => {
    let response: Response;
    try { response = await (deps.fetcher || fetch)(url, { headers: { Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(22000) }); }
    catch { throw new Error('Upphandlingsmyndighetens data kunde inte hämtas. Försök igen.'); }
    if (!response.ok) throw new Error(`Upphandlingsmyndigheten svarade HTTP ${response.status}.`);
    let data: { results?: unknown[]; resultCount?: number };
    try { data = await response.json() as typeof data; } catch { throw new Error('UHM-svaret kunde inte läsas som JSON.'); }
    if (!Array.isArray(data.results) || !Number.isSafeInteger(data.resultCount) || data.resultCount! < 0 || data.results.length > 500) throw new Error('UHM returnerade ett oväntat dataformat eller överskred sidgränsen.');
    return { rows: normalRows(data.results), total: data.resultCount!, fetchedAt: new Date().toISOString() };
  };
  return deps.uncached ? load() : cached(`competitor-rows:v1:${url}`, load, 300000);
}
async function collectRows(dataset: string, params: URLSearchParams, deps: Dependencies, limit = ROW_LIMIT): Promise<Collected> {
  const first = await fetchPage(dataset, params, 0, deps);
  const warnings: string[] = [], rows = [...first.rows];
  let fetchedAt = first.fetchedAt, partial = false;
  if (first.total > rows.length && first.rows.length !== 500) {
    partial = true; warnings.push('UHM returnerade en kort sida trots fler angivna träffar. Underlaget är ofullständigt.');
  }
  if (first.rows.length === 500) {
    const offsets = Array.from({ length: Math.max(0, Math.ceil(Math.min(first.total, limit) / 500) - 1) }, (_, index) => (index + 1) * 500);
    const seenPages = new Set([JSON.stringify(first.rows)]);
    for (let index = 0; index < offsets.length; index += 2) {
      const responses = await Promise.allSettled(offsets.slice(index, index + 2).map(offset => fetchPage(dataset, params, offset, deps)));
      for (const response of responses) {
        if (response.status === 'rejected') { partial = true; warnings.push('En sida från UHM kunde inte hämtas. Analysen bygger på de rader som gick att läsa.'); continue; }
        const page = response.value, fingerprint = JSON.stringify(page.rows);
        if (page.rows.length && seenPages.has(fingerprint)) { partial = true; warnings.push('UHM upprepade en redan läst sida. Den upprepade sidan har utelämnats.'); continue; }
        seenPages.add(fingerprint); rows.push(...page.rows); fetchedAt = [fetchedAt, page.fetchedAt].sort()[0];
        if (page.total !== first.total) { partial = true; warnings.push('Antalet källrader ändrades under hämtningen. Resultatet är ett delurval.'); }
      }
    }
  }
  if (rows.length < first.total) partial = true;
  if (partial) warnings.push(`Underlaget omfattar ${rows.length.toLocaleString('sv-SE')} av ${first.total.toLocaleString('sv-SE')} källrader, högst ${limit.toLocaleString('sv-SE')}. Avgränsa år, kompetens eller leverantör för ett fullständigare urval.`);
  return { rows, total: first.total, fetchedAt, partial, warnings: unique(warnings), sourceUrl: urlFor(dataset, params) };
}
function queryParams(filters: CompetitorFilters, profile = false) {
  const p = new URLSearchParams({ 'huvudsaklig cpv-kod': `^${itCpv(filters.cpv)}` });
  if (validYear(filters.year)) p.set('år', exact(filters.year!));
  if (profile) {
    const id = normalizeOrganisationId(filters.id);
    if (id) p.set('organisationsnummer för leverantör', orgVariants(id));
    else if (filters.name) p.set('namn för leverantör', `(?i)${exact(filters.name)}`);
  } else if (filters.query) {
    const id = normalizeOrganisationId(filters.query);
    p.set(id ? 'organisationsnummer för leverantör' : 'namn för leverantör', id ? orgVariants(id) : `(?i)${escapeRegex(filters.query)}`);
  }
  return p;
}
function checkedRows(rows: Row[], filters: CompetitorFilters, profile = false) {
  const cpv = itCpv(filters.cpv), id = normalizeOrganisationId(profile ? filters.id : filters.query);
  return rows.filter(row => {
    if (!cpvCode(row).startsWith(cpv) || (filters.year && row['år'] !== filters.year)) return false;
    if (!competitorProcurementKey(row)) return false;
    const supplier = identity(row, 'leverantör');
    if (!supplier.name && !supplier.id && !supplier.rawId) return false;
    if (id) return supplier.id === id;
    if (profile) return fold(supplier.name) === fold(filters.name || '');
    return !filters.query || fold(supplier.name).includes(fold(filters.query));
  });
}
function dedupAwards(rows: Row[]): CompetitorAward[] {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = competitorProcurementKey(row); if (!key) continue;
    const group = groups.get(key) || []; group.push(row); groups.set(key, group);
  }
  return [...groups].map(([key, group]) => {
    const row = group[0], buyer = identity(row, 'köpare');
    const dates = unique(group.map(item => dateOnly(item['publiceringsdatum'])).filter(Boolean));
    const cpvTexts = unique(group.map(item => known(item['huvudsaklig cpv-kod'])).filter(Boolean));
    const cpvs = unique(group.map(cpvCode).filter(Boolean));
    const cpvText = cpvTexts[0] || '';
    return {
      key, procurementId: row['upphandlings-id'], title: row['upphandlingens titel'] || 'Titel saknas',
      buyer: buyer.name || 'Köpare saknas', buyerId: buyer.id, buyerKey: buyer.key, ...(buyer.rawId ? { buyerRawId: buyer.rawId } : {}), year: Number(row['år']),
      publicationDate: dates.length === 1 ? dates[0] : '', dateConflict: dates.length > 1,
      cpv: cpvs.length === 1 ? cpvs[0] : '', cpvs,
      cpvLabel: cpvs.length > 1 ? cpvTexts.map(text => text.replace(/^\d{8}(?:-\d)?\s*/, '')).filter(Boolean).join(' · ') : cpvText.replace(/^\d{8}(?:-\d)?\s*/, ''),
      lotIds: unique(group.map(item => known(item['anbudsområdes-id'])).filter(Boolean)).sort(),
      contractType: unique(group.map(item => known(item['typ av avtal'])).filter(Boolean)).join(' · '),
      advertisingDatabase: row['annonsdatabas'] || '',
      sourceUrl: urlFor(UHM_WINNERS_DATASET, sourceParams(row, UHM_WINNERS_DATASET)),
      valueSourceUrl: urlFor(VALUES, sourceParams(row, VALUES)), contractValue: null, currency: 'SEK' as const, valueScope: 'missing' as const,
    };
  }).sort((a, b) => b.publicationDate.localeCompare(a.publicationDate) || b.year - a.year || a.title.localeCompare(b.title, 'sv'));
}
const sourceWarnings = [
  'Historiken är begränsad till UHM:s leverantörstilldelningar med huvud-CPV inom 72. En vunnen upphandling räknas en gång per leverantör, köpare, år, annonsdatabas och upphandlings-id, oavsett antal delområden.',
  'År och datum avser annonsering av upphandlingen, inte datum för tilldelningsbeslutet. Historiken visar observerade tilldelningar och ger ingen verifierad vinstprocent eller marknadsandel.',
];
function coverage(result: Collected, checked: Row[], filters: CompetitorFilters) {
  const omitted = result.rows.length - checked.length;
  return {
    totalRows: result.total, inspectedRows: result.rows.length, partial: result.partial || omitted > 0,
    fetchedAt: result.fetchedAt, warnings: [...sourceWarnings, ...result.warnings, ...(omitted ? [`${omitted} hämtade rader utelämnades efter kontroll av IT-kod, identitet eller upphandlingsnyckel.`] : [])],
    sourceUrl: result.sourceUrl, year: filters.year || '', cpv: itCpv(filters.cpv),
  };
}

export function aggregateCompetitorMarket(rows: Row[]): { suppliers: CompetitorSummary[]; uniqueProcurements: number } {
  const groups = new Map<string, { supplier: CompetitorIdentity; rows: Row[] }>();
  for (const row of rows) {
    const supplier = identity(row, 'leverantör'); if ((!supplier.name && !supplier.id && !supplier.rawId) || !competitorProcurementKey(row)) continue;
    const group = groups.get(supplier.key) || { supplier, rows: [] }; group.rows.push(row); groups.set(supplier.key, group);
  }
  const suppliers = [...groups.values()].map(({ supplier, rows: group }) => {
    const awards = dedupAwards(group);
    return { ...supplier, name: supplier.name || supplier.id || supplier.rawId || 'Namn saknas', wins: awards.length,
      buyers: new Set(group.map(row => identity(row, 'köpare').key)).size,
      latestDate: awards.map(a => a.publicationDate).filter(Boolean).sort().at(-1) || '',
      competences: unique(group.map(row => row['huvudsaklig cpv-kod']?.match(/^\d{8}/)?.[0] || '').filter(Boolean)),
      years: unique(awards.map(a => a.year)).sort(),
    };
  }).sort((a, b) => b.wins - a.wins || b.buyers - a.buyers || a.name.localeCompare(b.name, 'sv'));
  return { suppliers, uniqueProcurements: new Set(rows.map(competitorProcurementKey).filter(Boolean)).size };
}
export async function getCompetitorMarket(filters: CompetitorFilters = {}, deps: Dependencies = {}): Promise<CompetitorMarket> {
  const safe = { ...filters, cpv: itCpv(filters.cpv), year: validYear(filters.year === undefined ? String(UHM_YEARS[0]) : filters.year) };
  const result = await collectRows(UHM_WINNERS_DATASET, queryParams(safe), deps);
  const rows = checkedRows(result.rows, safe);
  return { ...coverage(result, rows, safe), ...aggregateCompetitorMarket(rows), query: safe.query || '' };
}

export function aggregateCompetitorProfile(rows: Row[], selected: { name?: string; id?: string }) {
  const identities = new Map<string, CompetitorIdentity & { rows: number }>();
  for (const row of rows) {
    const supplier = identity(row, 'leverantör'), entry = identities.get(supplier.key) || { ...supplier, rows: 0 };
    entry.rows++; identities.set(supplier.key, entry);
  }
  const id = normalizeOrganisationId(selected.id);
  const candidates = !id && identities.size > 1 ? [...identities.values()].sort((a, b) => b.rows - a.rows) : undefined;
  const supplier: CompetitorIdentity = rows.length && !candidates ? identity(rows[0], 'leverantör') : { key: id ? `org:${id}` : `name:${fold(selected.name || '')}`, name: selected.name || id, id };
  const awards = candidates ? [] : dedupAwards(rows);
  const buyerMap = new Map<string, { identity: CompetitorIdentity; awards: Set<string>; years: Set<number> }>();
  const yearMap = new Map<number, Set<string>>(), cpvMap = new Map<string, { label: string; awards: Set<string> }>();
  if (!candidates) for (const row of rows) {
    const key = competitorProcurementKey(row); if (!key) continue;
    const buyer = identity(row, 'köpare'), year = Number(row['år']);
    const entry = buyerMap.get(buyer.key) || { identity: buyer, awards: new Set<string>(), years: new Set<number>() };
    entry.awards.add(key); entry.years.add(year); buyerMap.set(buyer.key, entry);
    const years = yearMap.get(year) || new Set<string>(); years.add(key); yearMap.set(year, years);
    const cpvText = row['huvudsaklig cpv-kod'], cpv = cpvText?.match(/^\d{8}/)?.[0] || '';
    if (cpv) { const category = cpvMap.get(cpv) || { label: cpvText.replace(/^\d{8}(?:-\d)?\s*/, ''), awards: new Set<string>() }; category.awards.add(key); cpvMap.set(cpv, category); }
  }
  return {
    supplier, matchType: (rows.length && !candidates ? id ? 'organisation' : 'name' : 'none') as CompetitorProfile['matchType'], candidates,
    awards, summary: { wins: awards.length, buyers: buyerMap.size, latestDate: awards.map(a => a.publicationDate).filter(Boolean).sort().at(-1) || '' },
    buyers: [...buyerMap.values()].map(entry => ({ ...entry.identity, wins: entry.awards.size, share: awards.length ? entry.awards.size / awards.length * 100 : 0, years: [...entry.years].sort() })).sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name, 'sv')),
    years: [...yearMap.entries()].map(([year, wins]) => ({ year, wins: wins.size })).sort((a, b) => a.year - b.year),
    competences: [...cpvMap.entries()].map(([cpv, category]) => ({ cpv, label: category.label, wins: category.awards.size })).sort((a, b) => b.wins - a.wins || a.cpv.localeCompare(b.cpv)),
  };
}
async function enrichValues(awards: CompetitorAward[], filters: CompetitorFilters, deps: Dependencies) {
  const coverage: CompetitorValueCoverage = { requested: true, checkedProcurements: 0, knownValues: 0, totalProcurements: awards.length, capped: awards.length > VALUE_LIMIT, status: 'ok' };
  const warnings: string[] = [];
  const source: SourceState = { id: 'uhm-values', label: 'UHM · kontraktsvärden', status: 'ok', url: urlFor(VALUES, new URLSearchParams({ 'huvudsaklig cpv-kod': `^${itCpv(filters.cpv)}` })) };
  const selected = awards.slice(0, VALUE_LIMIT), values = new Map<string, Set<number>>();
  const chunks = Array.from({ length: Math.ceil(selected.length / 10) }, (_, i) => selected.slice(i * 10, i * 10 + 10));
  let failed = 0, partialPages = false;
  for (let index = 0; index < chunks.length; index += 2) {
    const responses = await Promise.allSettled(chunks.slice(index, index + 2).map(async chunk => {
      const params = new URLSearchParams({ '\uFEFFupphandlings-id': `^(?:${unique(chunk.map(a => a.procurementId)).map(escapeRegex).join('|')})$`, 'huvudsaklig cpv-kod': `^${itCpv(filters.cpv)}` });
      if (filters.year) params.set('år', exact(filters.year));
      const result = await fetchPage(VALUES, params, 0, deps);
      return { result, chunk };
    }));
    for (const response of responses) {
      if (response.status === 'rejected') { failed++; continue; }
      const { result, chunk } = response.value;
      coverage.checkedProcurements += chunk.length;
      if (result.rows.length < result.total) {
        // A missing later row may contain a conflicting amount. Do not treat
        // the first observed value as unique until the full join is available.
        partialPages = true; continue;
      }
      source.fetchedAt = source.fetchedAt ? [source.fetchedAt, result.fetchedAt].sort()[0] : result.fetchedAt;
      const keys = new Set(chunk.map(a => a.key));
      for (const row of result.rows) {
        const key = competitorProcurementKey(row); if (!keys.has(key)) continue;
        const value = amount(row['kontrakterat värde']); if (value === null) continue;
        const group = values.get(key) || new Set<number>(); group.add(value); values.set(key, group);
      }
    }
  }
  let conflicts = 0;
  for (const award of selected) {
    const value = values.get(award.key);
    if (value?.size === 1) { award.contractValue = [...value][0]; award.valueScope = 'procurement'; coverage.knownValues++; }
    else if (value && value.size > 1) conflicts++;
  }
  if (failed || partialPages || conflicts || coverage.capped) { coverage.status = failed === chunks.length && chunks.length > 0 ? 'error' : 'partial'; source.status = coverage.status === 'error' ? 'error' : 'partial'; }
  if (failed) warnings.push('Vissa kontraktsvärden kunde inte hämtas. Tomma belopp betyder inte noll kronor eller att värdet saknas hos källan.');
  if (partialPages) warnings.push('Värdeunderlaget överskred en sidgräns. Belopp kan saknas och källorna behöver kontrolleras.');
  if (conflicts) warnings.push(`${conflicts} upphandlingar har motstridiga kontraktsvärden. Dessa belopp har lämnats tomma.`);
  if (coverage.capped) warnings.push(`Kontraktsvärden har kontrollerats för de ${VALUE_LIMIT} först visade upphandlingarna. Övriga belopp hämtas när du öppnar tilldelningen.`);
  source.count = coverage.knownValues; source.message = warnings.join(' ');
  return { coverage, warnings, source };
}
export async function getCompetitorProfile(filters: CompetitorFilters, deps: Dependencies = {}): Promise<CompetitorProfile> {
  const safe = { ...filters, cpv: itCpv(filters.cpv), year: validYear(filters.year), id: normalizeOrganisationId(filters.id) };
  if (!safe.id && !safe.name) throw new CompetitorInputError('Ange leverantörens organisationsnummer eller fullständiga namn.');
  const result = await collectRows(UHM_WINNERS_DATASET, queryParams(safe, true), deps);
  const rows = checkedRows(result.rows, safe, true), basics = aggregateCompetitorProfile(rows, safe), info = coverage(result, rows, safe);
  const warnings = [...info.warnings];
  if (basics.candidates) warnings.push('Det exakta namnet förekommer med flera organisationsnummer eller saknad identitet. Välj ett bolag innan en sammanställd profil visas.');
  else if (basics.matchType === 'name') warnings.push('Profilen är matchad på exakt namn. Namnet bekräftar inte juridisk identitet; välj organisationsnummer när det finns.');
  if (basics.awards.some(a => a.dateConflict)) warnings.push('Motstridiga publiceringsdatum inom samma upphandling har lämnats tomma. Årsfiltret följer källans årsfält.');
  if (basics.awards.some(a => (a.cpvs?.length || 0) > 1)) warnings.push('Vissa upphandlingar har olika huvud-CPV-koder i källraderna. Alla rapporterade IT-koder visas; en sådan upphandling kan räknas i flera kompetensområden.');
  const mismatchedDates = basics.awards.filter(a => a.publicationDate && Number(a.publicationDate.slice(0, 4)) !== a.year).length;
  if (mismatchedDates) warnings.push(`${mismatchedDates} upphandlingar har olika år i källans årsfält och publiceringsdatum. Årsfiltret följer källans årsfält.`);
  warnings.push('Kontraktsvärden avser hela upphandlingen, inklusive andra delområden och vinnare. Beloppen är inte leverantörens försäljning och summeras inte till omsättning.');
  const sources: SourceState[] = [{ id: 'uhm', label: 'UHM · leverantörstilldelningar', status: info.partial ? 'partial' : 'ok', count: basics.awards.length, fetchedAt: result.fetchedAt, url: result.sourceUrl }];
  let valueCoverage: CompetitorValueCoverage = { requested: false, checkedProcurements: 0, knownValues: 0, totalProcurements: basics.awards.length, capped: false, status: 'not-requested' };
  if (filters.values && basics.awards.length) { const values = await enrichValues(basics.awards, safe, deps); valueCoverage = values.coverage; warnings.push(...values.warnings); sources.push(values.source); }
  else if (filters.values) valueCoverage = { ...valueCoverage, requested: true, status: 'ok' };
  return { ...info, ...basics, warnings: unique(warnings), sources, valueCoverage };
}

function detailRow(filters: CompetitorAwardFilters): Row {
  return { 'upphandlings-id': filters.procurementId, 'år': filters.year, 'annonsdatabas': filters.database || '', 'namn för köpare': filters.buyer || '', 'organisationsnummer för köpare': normalizeOrganisationId(filters.buyerId) };
}
function matchDetail(row: Row, filters: CompetitorAwardFilters) {
  if (!cpvCode(row) || row['upphandlings-id'] !== filters.procurementId || row['år'] !== filters.year || known(row['annonsdatabas']) !== (filters.database || '')) return false;
  const buyer = identity(row, 'köpare'), id = normalizeOrganisationId(filters.buyerId);
  return id ? buyer.id === id : fold(buyer.name) === fold(filters.buyer || '');
}
export function buildCompetitorAwardDetail(
  winnerRows: Row[], valueRows: Row[], bidRows: Row[], filters: CompetitorAwardFilters,
): Pick<CompetitorAwardDetail, 'award' | 'winners' | 'lots' | 'contractValue' | 'currency' | 'valueScope' | 'valueStatus' | 'warnings'> {
  const warnings: string[] = [];
  const winners = winnerRows.filter(row => matchDetail(row, filters));
  const identities = unique(winners.map(row => identity(row, 'köpare').key));
  if (identities.length > 1) return { award: null, winners: [], lots: [], contractValue: null, currency: 'SEK', valueScope: 'missing', valueStatus: 'missing', warnings: ['Köparnamnet förekommer med flera organisationsnummer. Öppna en tilldelning med bekräftad köparidentitet för säker länkning.'] };
  const awards = dedupAwards(winners), award = awards.length === 1 ? awards[0] : null;
  const key = award?.key;
  const actualWinnerRows = key ? winners.filter(row => competitorProcurementKey(row) === key) : [];
  const winnerMap = new Map<string, CompetitorIdentity & { lotIds: Set<string> }>();
  const lotMap = new Map<string, Map<string, CompetitorIdentity>>();
  for (const row of actualWinnerRows) {
    const supplier = identity(row, 'leverantör'); if (!supplier.id && !supplier.name && !supplier.rawId) continue;
    const entry = winnerMap.get(supplier.key) || { ...supplier, lotIds: new Set<string>() };
    const lotId = known(row['anbudsområdes-id']);
    if (lotId) { entry.lotIds.add(lotId); const lot = lotMap.get(lotId) || new Map<string, CompetitorIdentity>(); lot.set(supplier.key, supplier); lotMap.set(lotId, lot); }
    winnerMap.set(supplier.key, entry);
  }
  const values = unique(valueRows.filter(row => matchDetail(row, filters) && key && competitorProcurementKey(row) === key).map(row => amount(row['kontrakterat värde'])).filter((v): v is number => v !== null));
  const contractValue = values.length === 1 ? values[0] : null;
  const valueStatus = values.length > 1 ? 'conflict' : contractValue !== null ? 'known' : 'missing';
  if (values.length > 1) warnings.push('Källan innehåller flera olika kontraktsvärden för samma upphandling. Beloppet visas därför inte som ett entydigt värde.');
  if (award && contractValue !== null) { award.contractValue = contractValue; award.valueScope = 'procurement'; }
  const bidsByLot = new Map<string, Set<number>>();
  for (const row of bidRows) {
    if (!matchDetail(row, filters) || !key || competitorProcurementKey(row) !== key) continue;
    const lotId = known(row['anbudsområdes-id']), count = amount(row['antal anbud']);
    if (!lotId || count === null || !Number.isInteger(count) || count < 1) continue;
    const values = bidsByLot.get(lotId) || new Set<number>(); values.add(count); bidsByLot.set(lotId, values);
  }
  let conflictingBids = false;
  const lots = [...lotMap].map(([id, suppliers]) => {
    const bids = bidsByLot.get(id); if (bids && bids.size > 1) conflictingBids = true;
    return { id, bids: bids?.size === 1 ? [...bids][0] : null, winners: [...suppliers.values()].sort((a, b) => a.name.localeCompare(b.name, 'sv')) };
  }).sort((a, b) => a.id.localeCompare(b.id, 'sv'));
  if (conflictingBids) warnings.push('Motstridiga antal anbud inom samma delområde har lämnats tomma.');
  if (!award) warnings.push('Ingen entydig tilldelning kunde länkas till alla angivna identitetsfält.');
  if (award && (award.cpvs?.length || 0) > 1) warnings.push('Upphandlingen har olika huvud-CPV-koder i källraderna. Samtliga rapporterade IT-koder har behållits.');
  return { award, winners: [...winnerMap.values()].map(winner => ({ ...winner, lotIds: [...winner.lotIds].sort() })).sort((a, b) => a.name.localeCompare(b.name, 'sv')), lots, contractValue, currency: 'SEK', valueScope: contractValue === null ? 'missing' : 'procurement', valueStatus, warnings };
}
export async function getCompetitorAwardDetail(filters: CompetitorAwardFilters, deps: Dependencies = {}): Promise<CompetitorAwardDetail> {
  validYear(filters.year);
  if (!filters.procurementId || !filters.year || (!filters.buyer && !normalizeOrganisationId(filters.buyerId))) throw new CompetitorInputError('Upphandlings-id, år och köparidentitet krävs.');
  const seed = detailRow(filters);
  const datasets = [UHM_WINNERS_DATASET, VALUES, UHM_BIDS_DATASET], labels = ['UHM · leverantörstilldelningar', 'UHM · kontraktsvärde', 'UHM · antal anbud'], ids = ['uhm', 'uhm-values', 'uhm-bids'];
  const responses = await Promise.allSettled(datasets.map(dataset => collectRows(dataset, sourceParams(seed, dataset, false, true), deps, 1000)));
  const rows: Row[][] = [], sources: SourceState[] = [], warnings: string[] = [...sourceWarnings], dates: string[] = [];
  let partial = false;
  responses.forEach((response, i) => {
    if (response.status === 'rejected') {
      partial = true; rows.push([]);
      const message = i === 0 ? 'Tilldelningsrader kunde inte hämtas.' : i === 1 ? 'Kontraktsvärdet kunde inte hämtas.' : 'Antal anbud kunde inte hämtas.';
      warnings.push(`${message} Försök igen; ett tomt fält betyder inte att uppgiften saknas i källan.`);
      sources.push({ id: ids[i], label: labels[i], status: 'error', message, url: urlFor(datasets[i], sourceParams(seed, datasets[i], false, true)) });
    } else {
      rows.push(response.value.rows); dates.push(response.value.fetchedAt); warnings.push(...response.value.warnings); partial ||= response.value.partial;
      sources.push({ id: ids[i], label: labels[i], status: response.value.partial ? 'partial' : 'ok', count: response.value.rows.length, fetchedAt: response.value.fetchedAt, url: response.value.sourceUrl });
    }
  });
  const result = buildCompetitorAwardDetail(rows[0], rows[1], rows[2], filters);
  if (responses[1].status === 'rejected') result.valueStatus = 'error';
  else if (responses[1].value.partial) {
    result.contractValue = null; result.valueScope = 'missing'; result.valueStatus = 'missing';
    if (result.award) { result.award.contractValue = null; result.award.valueScope = 'missing'; }
    warnings.push('Värdeunderlaget kunde inte läsas i sin helhet. Beloppet hålls tomt tills alla länkade värderader kan kontrolleras.');
  }
  if (responses[2].status === 'fulfilled' && responses[2].value.partial) {
    result.lots = result.lots.map(lot => ({ ...lot, bids: null }));
    warnings.push('Anbudsunderlaget kunde inte läsas i sin helhet. Antal anbud hålls tomt tills alla länkade rader kan kontrolleras.');
  }
  warnings.push(...result.warnings, 'Beloppet gäller hela upphandlingen, inklusive andra delområden och vinnare. Det visar varken en enskild leverantörs kontraktsandel eller fakturerad försäljning.');
  if (result.winners.length > 1) warnings.push('Flera leverantörer är registrerade som vinnare i upphandlingen. Det bekräftar inte att de var konkurrenter i samma anbudsområde eller samarbetade i ett konsortium.');
  return { ...result, sources, warnings: unique(warnings), fetchedAt: dates.sort()[0] || new Date().toISOString(), partial };
}
