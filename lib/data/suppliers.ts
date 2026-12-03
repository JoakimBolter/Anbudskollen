import type { SourceState } from '../types';
import { cached } from './cache';
import { normalizeOrganisationId, normalizeHistoryCpv, UHM_WINNERS_DATASET, UHM_SOURCE_URL } from './uhm';

export const UHM_CONTRACT_VALUES_DATASET = 'a616c14a-3068-407f-a591-f1e2f142e1d2';
export type SupplierAward = {
  id: string; source: 'uhm' | 'ted'; title: string; buyer: string; buyerId: string;
  supplier: string; supplierId: string; year: number; date: string; dateLabel: string;
  contractValue: number | null; currency: string; valueScope: 'procurement' | 'notice' | 'missing';
  sourceUrl: string; valueSourceUrl?: string; procurementId?: string; lotIds?: string[];
  coWinners?: string[]; advertisingDatabase?: string;
};
export type SupplierTedResult = {
  items: SupplierAward[]; total: number; fetchedAt: string; warnings: string[];
  sourceUrl: string; hasMore: boolean; totalIsExact: boolean;
};
export type SupplierResult = {
  supplier: string; supplierId: string; matchType: 'organisation' | 'name' | 'none';
  items: SupplierAward[]; totalRows: number; inspectedRows: number;
  uniqueProcurements: number; knownValues: number; page: number; pageSize: number;
  hasMore: boolean; partial: boolean; fetchedAt: string; warnings: string[]; sourceUrl: string;
  candidates?: { name: string; id: string; rows: number }[];
  ted: SupplierTedResult; sources: SourceState[];
};
export type SupplierFilters = { name?: string; id?: string; year?: string; page?: number; limit?: number; cpv?: string };
type Row = Record<string, string>;
type RowResult = { results: Row[]; resultCount: number; fetchedAt: string };
type Procurement = { item: SupplierAward; buyerRawId: string; database: string; rawRows: number };
const ROWSTORE = 'https://catalog.upphandlingsmyndigheten.se/rowstore/dataset/';
const TED = 'https://api.ted.europa.eu/v3/notices/search';
const ROW_CAP = 1000;
const known = (value: unknown) => {
  const s = String(value ?? '').trim(); return /^(uppgift saknas|saknas|ej angivet|ej angiven|null|undefined)$/i.test(s) ? '' : s;
};
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const exact = (value: string) => `^${escapeRegex(value)}$`;
const fold = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('sv-SE');
function dateOnly(value: unknown): string {
  const date = known(value).match(/^\d{4}-\d{2}-\d{2}/)?.[0] || '';
  const parsed = date ? new Date(`${date}T12:00:00Z`) : null;
  return parsed && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
}
function amount(value: unknown): number | null {
  const text = known(value).replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(text)) return null;
  const parsed = Number(text); return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
function rowKey(row: Row): string {
  return JSON.stringify([normalizeOrganisationId(row['organisationsnummer för köpare']) || `name:${fold(known(row['namn för köpare']))}`, known(row['år']), known(row['annonsdatabas']), known(row['upphandlings-id'])]);
}
function rowstoreUrl(dataset: string, params: URLSearchParams, offset = 0, limit = 500) {
  const p = new URLSearchParams(params); p.set('_offset', String(offset)); p.set('_limit', String(limit));
  return `${ROWSTORE}${dataset}/json?${p}`;
}
async function fetchRows(dataset: string, params: URLSearchParams, offset = 0): Promise<RowResult> {
  const url = rowstoreUrl(dataset, params, offset);
  return cached(`supplier-rows:${url}`, async () => {
    let response: Response;
    try { response = await fetch(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(22000) }); }
    catch { throw new Error('Upphandlingsmyndighetens leverantörsuppgifter kunde inte hämtas. Försök igen.'); }
    if (!response.ok) throw new Error(`Upphandlingsmyndigheten svarade HTTP ${response.status}.`);
    const data = await response.json() as { results?: Record<string, unknown>[]; resultCount?: number };
    if (!Array.isArray(data.results) || typeof data.resultCount !== 'number') throw new Error('Upphandlingsmyndigheten returnerade ett oväntat dataformat.');
    return { resultCount: data.resultCount, fetchedAt: new Date().toISOString(), results: data.results.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key.replace(/^\uFEFF/, ''), known(value)]))) };
  }, 300000);
}
function supplierParams(filters: SupplierFilters, supplierId: string) {
  const p = new URLSearchParams({ 'huvudsaklig cpv-kod': `^${normalizeHistoryCpv(filters.cpv)}` });
  if (supplierId) p.set('organisationsnummer för leverantör', exact(supplierId));
  else p.set('namn för leverantör', `(?i)${exact(filters.name!.trim())}`);
  if (filters.year) p.set('år', exact(filters.year));
  return p;
}
function sourceParams(row: Row, includeSupplier: boolean, valueDataset = false) {
  const p = new URLSearchParams({ [valueDataset ? '\uFEFFupphandlings-id' : 'upphandlings-id']: exact(row['upphandlings-id']), 'år': exact(row['år']), 'annonsdatabas': exact(row['annonsdatabas']) });
  if (row['organisationsnummer för köpare']) p.set('organisationsnummer för köpare', exact(row['organisationsnummer för köpare']));
  else p.set('namn för köpare', exact(row['namn för köpare']));
  if (includeSupplier) {
    if (row['organisationsnummer för leverantör']) p.set('organisationsnummer för leverantör', exact(row['organisationsnummer för leverantör']));
    else p.set('namn för leverantör', exact(row['namn för leverantör']));
  }
  return p;
}

async function uhmSupplier(filters: SupplierFilters, supplierId: string) {
  const page = filters.page || 1, pageSize = filters.limit || 25;
  const p = supplierParams(filters, supplierId);
  const first = await fetchRows(UHM_WINNERS_DATASET, p);
  let rows = first.results, fetchedAt = first.fetchedAt;
  const warnings: string[] = [];
  if (first.resultCount > rows.length && rows.length === 500) {
    try { const second = await fetchRows(UHM_WINNERS_DATASET, p, 500); rows = [...rows, ...second.results]; fetchedAt = [fetchedAt, second.fetchedAt].sort()[0]; }
    catch { warnings.push('Den andra sidan med leverantörstilldelningar kunde inte hämtas. Analysen visar ett delurval.'); }
  }
  rows = rows.filter(row => row['huvudsaklig cpv-kod']?.startsWith(normalizeHistoryCpv(filters.cpv))
    && (supplierId ? normalizeOrganisationId(row['organisationsnummer för leverantör']) === supplierId : fold(row['namn för leverantör']) === fold(filters.name || '')));
  const partial = rows.length < first.resultCount;
  if (partial) warnings.push(`Underlaget omfattar ${rows.length.toLocaleString('sv-SE')} av ${first.resultCount.toLocaleString('sv-SE')} leverantörsrader (högst ${ROW_CAP.toLocaleString('sv-SE')}). Avgränsa år eller IT-kategori för ett fullständigare urval.`);
  const identities = new Map<string, { name: string; id: string; rows: number }>();
  for (const row of rows) {
    const id = normalizeOrganisationId(row['organisationsnummer för leverantör']);
    const key = id || `unresolved:${row['organisationsnummer för leverantör'] || ''}`;
    const identity = identities.get(key) || { name: row['namn för leverantör'], id, rows: 0 };
    identity.rows++; identities.set(key, identity);
  }
  const candidates = !supplierId && identities.size > 1 ? [...identities.values()].sort((a, b) => b.rows - a.rows) : undefined;
  if (candidates) warnings.push('Namnet förekommer med flera organisationsnummer eller saknad identitet. Välj leverantör innan tilldelningarna sammanställs.');
  const groups = new Map<string, Procurement>();
  if (!candidates) for (const row of rows) {
    const procurementId = row['upphandlings-id']; if (!procurementId) continue;
    const key = rowKey(row);
    const current = groups.get(key);
    if (current) { current.rawRows++; if (row['anbudsområdes-id'] && !current.item.lotIds!.includes(row['anbudsområdes-id'])) current.item.lotIds!.push(row['anbudsområdes-id']); continue; }
    groups.set(key, {
      buyerRawId: row['organisationsnummer för köpare'], database: row['annonsdatabas'], rawRows: 1,
      item: {
        id: `uhm-supplier:${key}`, source: 'uhm', procurementId, advertisingDatabase: row['annonsdatabas'], title: row['upphandlingens titel'] || 'Titel saknas',
        buyer: row['namn för köpare'] || 'Köpare saknas', buyerId: normalizeOrganisationId(row['organisationsnummer för köpare']),
        supplier: row['namn för leverantör'] || filters.name || supplierId, supplierId: normalizeOrganisationId(row['organisationsnummer för leverantör']),
        year: Number(row['år']) || 0, date: dateOnly(row['publiceringsdatum']), dateLabel: 'Annonsdatum (UHM)',
        contractValue: null, currency: 'SEK', valueScope: 'missing', lotIds: row['anbudsområdes-id'] ? [row['anbudsområdes-id']] : [],
        sourceUrl: rowstoreUrl(UHM_WINNERS_DATASET, sourceParams(row, true)),
        valueSourceUrl: rowstoreUrl(UHM_CONTRACT_VALUES_DATASET, sourceParams(row, false, true)),
      },
    });
  }
  const all = [...groups.entries()].sort(([, a], [, b]) => b.item.date.localeCompare(a.item.date) || a.item.title.localeCompare(b.item.title, 'sv'));
  const selected = all.slice((page - 1) * pageSize, page * pageSize);
  const valueSource: SourceState = { id: 'uhm-values', label: 'UHM · kontraktsvärden', status: 'not-connected', url: rowstoreUrl(UHM_CONTRACT_VALUES_DATASET, new URLSearchParams({ 'huvudsaklig cpv-kod': '^72' })) };
  if (selected.length) {
    const ids = [...new Set(selected.map(([, p]) => p.item.procurementId!))];
    const chunks = Array.from({ length: Math.ceil(ids.length / 10) }, (_, i) => ids.slice(i * 10, i * 10 + 10));
    const responses = await Promise.allSettled(chunks.map(chunk => {
      const p = new URLSearchParams({ '\uFEFFupphandlings-id': `^(?:${chunk.map(escapeRegex).join('|')})$`, 'huvudsaklig cpv-kod': `^${normalizeHistoryCpv(filters.cpv)}` });
      if (filters.year) p.set('år', exact(filters.year)); return fetchRows(UHM_CONTRACT_VALUES_DATASET, p);
    }));
    const values = new Map<string, Set<number>>(); let failedValuePages = 0, conflict = false, truncatedValues = false;
    valueSource.status = 'ok';
    for (const response of responses) {
      if (response.status === 'rejected') { failedValuePages++; continue; }
      fetchedAt = [fetchedAt, response.value.fetchedAt].sort()[0];
      valueSource.fetchedAt = valueSource.fetchedAt ? [valueSource.fetchedAt, response.value.fetchedAt].sort()[0] : response.value.fetchedAt;
      if (response.value.results.length < response.value.resultCount) { truncatedValues = true; warnings.push('Värdeunderlaget var större än hämtningsgränsen. Saknade värden har inte uppskattats.'); }
      for (const row of response.value.results) {
        const v = amount(row['kontrakterat värde']); if (v === null) continue;
        const key = rowKey(row), set = values.get(key) || new Set<number>(); set.add(v); values.set(key, set);
      }
    }
    for (const [key, procurement] of selected) {
      const matches = values.get(key);
      if (matches?.size === 1) { procurement.item.contractValue = [...matches][0]; procurement.item.valueScope = 'procurement'; }
      else if (matches && matches.size > 1) conflict = true;
    }
    if (failedValuePages) {
      valueSource.status = failedValuePages === responses.length ? 'error' : 'partial';
      valueSource.message = 'Kontraktsvärden kunde inte hämtas fullständigt. Tilldelningarna visas ändå; tomma värden ska inte tolkas som att belopp saknas i källan.';
      warnings.push(valueSource.message);
    } else if (conflict || truncatedValues) {
      valueSource.status = 'partial';
      valueSource.message = conflict ? 'Motstridiga kontraktsvärden har lämnats tomma. Kontrollera originalkällan.' : 'Värdeunderlaget är begränsat av hämtningsgränsen.';
    }
    if (conflict) warnings.push('Motstridiga kontraktsvärden har lämnats tomma. Kontrollera originalkällan.');
    valueSource.count = selected.filter(([, p]) => p.item.contractValue !== null).length;
  }
  warnings.push('UHM-beloppet är hela upphandlingens kontrakterade värde, inklusive andra delområden och vinnare. Det är inte leverantörens intäkt eller individuella kontraktsandel.');
  warnings.push('UHM:s datum avser annonsering av upphandlingen, inte datumet för tilldelningsbeslutet. År avser annonseringsår.');
  if (!supplierId && rows.length) warnings.push('Leverantören är matchad på exakt namn. Kontrollera organisationsnumret innan affärsbeslut.');
  return {
    items: selected.map(([, p]) => p.item), totalRows: first.resultCount, inspectedRows: rows.length,
    uniqueProcurements: groups.size, knownValues: selected.filter(([, p]) => p.item.contractValue !== null).length,
    page, pageSize, hasMore: page * pageSize < groups.size, partial, fetchedAt, warnings, valueSource,
    sourceUrl: rowstoreUrl(UHM_WINNERS_DATASET, p), candidates,
    supplier: rows[0]?.['namn för leverantör'] || filters.name || supplierId,
    supplierId: supplierId || (identities.size === 1 ? [...identities.values()][0].id : ''),
    matchType: (rows.length && !candidates ? supplierId ? 'organisation' : 'name' : 'none') as SupplierResult['matchType'],
  };
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (typeof value === 'number' && Number.isFinite(value)) return [String(value)];
  return Array.isArray(value) ? value.flatMap(strings) : [];
}
function languages(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return strings(value);
  const record = value as Record<string, unknown>;
  for (const k of ['swe', 'SWE', 'sv', 'eng', 'ENG', 'en', 'mul', 'MUL']) { const list = strings(record[k]); if (list.length) return list; }
  for (const v of Object.values(record)) { const list = strings(v); if (list.length) return list; } return [];
}
function quoted(value: string) { return `"${value.replace(/["\\\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()}"`; }

// TED's flattened winner-identifier array can contain losing bidders. Follow the
// original eForms contract references before attributing a notice to an org.nr.
// This reads only known eForms elements; unrecognised or incomplete XML is omitted.
function xmlBlocks(xml: string, localName: string): string[] {
  const tag = `(?:[A-Za-z_][\\w.-]*:)?${localName}`;
  return [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}\\s*>`, 'g'))].map(m => m[1]);
}
function xmlText(xml: string): string {
  return xml.replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi, entity => {
    const basic: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&apos;': "'" };
    if (basic[entity]) return basic[entity];
    const n = entity.startsWith('&#x') ? parseInt(entity.slice(3, -1), 16) : parseInt(entity.slice(2, -1), 10);
    return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  }).trim();
}
const xmlFirst = (xml: string, tag: string) => xmlText(xmlBlocks(xml, tag)[0] || '');
function structuralXml(raw: string): string {
  // Comments and CDATA are text, never eForms structure. Keep CDATA text escaped
  // so legal names expressed in CDATA can still be read without interpreting tags.
  const xml = raw.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>/g, (_match, cdata: string | undefined) =>
    cdata === undefined ? '' : cdata.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'));
  // No DTD/entity processing, incomplete declarations or external entity expansion.
  if (/<!/.test(xml)) throw new Error('TED-annonsen innehåller en XML-deklaration som inte stöds.');
  return xml;
}
async function verifyTedWinner(noticeId: string, supplierId: string, name: string, timeoutMs = 18000) {
  return cached(`supplier-ted-xml:v3:${noticeId}:${supplierId}:${fold(name)}`, async () => {
    let response: Response;
    try {
      response = await fetch(`https://ted.europa.eu/en/notice/${noticeId}/xml`, { headers: { Accept: 'application/xml' }, signal: AbortSignal.timeout(Math.max(1, Math.min(18000, timeoutMs))) });
    } catch (error) {
      const kind = error instanceof Error ? error.name : 'FetchError';
      const detail = error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[URL]').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160) : '';
      throw new Error(`TED-XML: hämtningsfel (${kind}${detail ? ': ' + detail : ''}).`);
    }
    const contentType = (response.headers.get('content-type') || 'ej angiven').replace(/[^a-zA-Z0-9/;= ._+-]/g, '').slice(0, 80);
    if (!response.ok) throw new Error(`TED-XML: HTTP ${response.status} (${contentType}).`);
    let raw: string;
    try { raw = await response.text(); }
    catch (error) { throw new Error(`TED-XML: svaret kunde inte läsas (${error instanceof Error ? error.name : 'ReadError'}).`); }
    if (raw.length > 2000000) throw new Error('TED-XML: originalannonsen överskred storleksgränsen 2 MB.');
    if (!raw.includes('eforms-ubl-extension-aggregate-components')) throw new Error(`TED-XML: svaret saknar eForms-struktur (HTTP ${response.status}, ${contentType}).`);
    const xml = structuralXml(raw);
    const result = xmlBlocks(xml, 'NoticeResult')[0];
    if (!result) throw new Error('TED-XML: strukturerat tilldelningsresultat (NoticeResult) saknas.');
    const winningContracts = new Set(xmlBlocks(result, 'LotResult').filter(lot => xmlFirst(lot, 'TenderResultCode') === 'selec-w')
      .flatMap(lot => xmlBlocks(lot, 'SettledContract').map(contract => xmlFirst(contract, 'ID'))).filter(Boolean));
    const winningTenders = new Set(xmlBlocks(result, 'SettledContract').filter(contract => winningContracts.has(xmlFirst(contract, 'ID')))
      .flatMap(contract => xmlBlocks(contract, 'LotTender').map(tender => xmlFirst(tender, 'ID'))).filter(Boolean));
    const winningParties = new Set(xmlBlocks(result, 'LotTender').filter(tender => winningTenders.has(xmlFirst(tender, 'ID')))
      .flatMap(tender => xmlBlocks(tender, 'TenderingParty').map(party => xmlFirst(party, 'ID'))).filter(Boolean));
    const winningOrgs = new Set(xmlBlocks(result, 'TenderingParty').filter(party => winningParties.has(xmlFirst(party, 'ID')))
      .flatMap(party => xmlBlocks(party, 'Tenderer').map(organisation => xmlFirst(organisation, 'ID'))).filter(Boolean));
    if (!winningOrgs.size) throw new Error(`TED-XML: kontraktskedjan är ofullständig (${winningContracts.size} kontrakt, ${winningTenders.size} anbud, ${winningParties.size} anbudsgivare, ${winningOrgs.size} organisationer).`);
    const organisations = xmlBlocks(xmlBlocks(xml, 'Organizations')[0] || '', 'Company').map(company => ({
      reference: xmlFirst(xmlBlocks(company, 'PartyIdentification')[0] || '', 'ID'),
      name: xmlFirst(xmlBlocks(company, 'PartyName')[0] || '', 'Name'),
      ids: [...new Set(xmlBlocks(company, 'PartyLegalEntity').map(entity => normalizeOrganisationId(xmlFirst(entity, 'CompanyID'))).filter(Boolean))],
    })).filter(organisation => winningOrgs.has(organisation.reference));
    const matches = organisations.filter(organisation => supplierId ? organisation.ids.includes(supplierId) : fold(organisation.name) === fold(name));
    if (!supplierId && new Set(matches.flatMap(organisation => organisation.ids.length ? organisation.ids : [`unresolved:${organisation.reference}`])).size > 1) throw new Error('Leverantörsnamnet avser flera juridiska identiteter i TED-annonsen.');
    const match = matches[0];
    return { matches: !!match, name: match?.name || '', supplierId: supplierId || (match?.ids.length === 1 ? match.ids[0] : '') };
  }, 900000);
}

async function tedSupplier(filters: SupplierFilters, supplierId: string): Promise<SupplierTedResult> {
  const variants = supplierId ? [supplierId, `${supplierId.slice(0, 6)}-${supplierId.slice(6)}`, `SE${supplierId}01`, `SE${supplierId}`, `16${supplierId}`] : [];
  const identityClause = supplierId ? `(${variants.map(id => `winner-identifier = ${quoted(id)}`).join(' OR ')})` : `winner-name = ${quoted(filters.name || '')}`;
  // UHM's year is advertising year; TED has publication year of the result notice.
  const dateClause = filters.year ? `publication-date >= ${filters.year}0101 AND publication-date <= ${filters.year}1231` : 'publication-date >= 20240101';
  const query = `buyer-country = SWE AND form-type = result AND main-classification-proc = ${normalizeHistoryCpv(filters.cpv)}* AND ${dateClause} AND ${identityClause} SORT BY publication-date DESC`;
  const sourceUrl = `https://ted.europa.eu/sv/search/result?query=${encodeURIComponent(query)}&search-scope=ALL`;
  const fields = ['publication-number', 'title-proc', 'notice-title', 'buyer-name', 'buyer-identifier', 'publication-date', 'winner-name', 'winner-identifier', 'main-classification-proc', 'form-type', 'result-value-notice', 'result-value-cur-notice'];
  let response: Response;
  try { response = await fetch(TED, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ query, fields, page: 1, limit: 10, scope: 'ALL', onlyLatestVersions: true, paginationMode: 'PAGE_NUMBER' }), signal: AbortSignal.timeout(22000) }); }
  catch { throw new Error('TED:s leverantörstilldelningar kunde inte hämtas.'); }
  if (!response.ok) throw new Error(`TED:s leverantörssökning svarade HTTP ${response.status}.`);
  const data = await response.json() as { notices?: Record<string, unknown>[]; totalNoticeCount?: number; timedOut?: boolean };
  if (!Array.isArray(data.notices) || typeof data.totalNoticeCount !== 'number') throw new Error('TED returnerade ett oväntat dataformat.');
  const items: SupplierAward[] = [], seen = new Set<string>();
  const verification: PromiseSettledResult<Awaited<ReturnType<typeof verifyTedWinner>>>[] = [];
  const verificationDeadline = Date.now() + 20000;
  let skipReason = '';
  // Avoid a burst of ten original-XML requests. Share one 20-second budget,
  // respect an observed HTTP429 immediately and never retry in this request.
  for (let offset = 0; offset < data.notices.length; offset += 2) {
    const remaining = verificationDeadline - Date.now();
    if (remaining <= 0) skipReason ||= 'TED-XML: ej hämtad eftersom verifieringens tidsbudget på 20 sekunder är slut.';
    if (skipReason) {
      for (let i = offset; i < data.notices.length; i++) verification.push({ status: 'rejected', reason: new Error(skipReason) });
      break;
    }
    const batch = await Promise.allSettled(data.notices.slice(offset, offset + 2).map(notice => {
      const id = strings(notice['publication-number'])[0] || '';
      if (!/^\d+-\d{4}$/.test(id)) return Promise.reject(new Error('Ogiltigt TED-ID.'));
      return verifyTedWinner(id, supplierId, filters.name || '', remaining);
    }));
    verification.push(...batch);
    if (batch.some(result => result.status === 'rejected' && result.reason instanceof Error && /TED-XML: HTTP 429\b/.test(result.reason.message))) {
      skipReason = 'TED-XML: ej hämtad efter HTTP 429. TED begränsar anropen; försök igen senare.';
    }
  }
  let omitted = 0, unverified = 0;
  const verificationReasons = new Map<string, number>();
  for (const [index, notice] of data.notices.entries()) {
    const id = strings(notice['publication-number'])[0] || '', winners = [...new Set(languages(notice['winner-name']))];
    const cpv = strings(notice['main-classification-proc'])[0] || '';
    const verified = verification[index];
    if (verified.status === 'rejected') {
      unverified++;
      const reason = verified.reason instanceof Error ? verified.reason.message : 'TED-XML: okänt verifieringsfel.';
      verificationReasons.set(reason, (verificationReasons.get(reason) || 0) + 1);
    }
    const matches = verified.status === 'fulfilled' && verified.value.matches;
    if (!matches || !cpv.startsWith(normalizeHistoryCpv(filters.cpv)) || strings(notice['form-type'])[0] !== 'result' || !/^\d+-\d{4}$/.test(id) || seen.has(id)) { omitted++; continue; }
    seen.add(id);
    const names = languages(notice['buyer-name']), buyerIds = [...new Set(strings(notice['buyer-identifier']).map(normalizeOrganisationId).filter(Boolean))];
    const date = dateOnly(strings(notice['publication-date'])[0]);
    const values = [...new Set(strings(notice['result-value-notice']).map(amount).filter((value): value is number => value !== null))];
    const currencies = [...new Set(strings(notice['result-value-cur-notice']))];
    const value = values.length === 1 && currencies.length === 1 ? values[0] : null;
    items.push({ id: `ted-supplier:${id}`, source: 'ted', title: languages(notice['title-proc'])[0] || languages(notice['notice-title'])[0] || `TED ${id}`,
      buyer: names.join(' · ') || 'Köpare saknas', buyerId: names.length === 1 && buyerIds.length === 1 ? buyerIds[0] : '',
      supplier: verified.status === 'fulfilled' ? verified.value.name : filters.name || supplierId, supplierId: verified.status === 'fulfilled' ? verified.value.supplierId : supplierId, year: Number(date.slice(0, 4)) || 0, date, dateLabel: 'Efterannonsdatum (TED)',
      contractValue: value, currency: currencies.length === 1 ? currencies[0] : '', valueScope: value === null ? 'missing' : 'notice',
      sourceUrl: `https://ted.europa.eu/sv/notice/-/detail/${id}`, coWinners: winners,
    });
  }
  const warnings = ['TED-beloppet avser hela efterannonsen och kan omfatta andra vinnare och delkontrakt. Det tillskrivs inte den valda leverantören.', 'TED och UHM kan beskriva samma upphandling. Antal och värden från de två källorna summeras inte.'];
  if (!supplierId) warnings.push('TED-träffar har kontrollerats på exakt leverantörsnamn. Namnet bekräftar inte juridisk identitet.');
  if (filters.year) warnings.push('Årsfiltret gäller efterannonsens publiceringsår i TED, och upphandlingens annonseringsår hos UHM.');
  if (omitted) warnings.push(`${omitted} kandidater utelämnades efter kontroll av identitet, IT-klassificering eller annons-ID.`);
  if (unverified) warnings.push(`${unverified} originalannonser kunde inte verifieras. De visas inte som vunna affärer.`);
  for (const [reason, count] of [...verificationReasons.entries()].slice(0, 5)) warnings.push(`Verifieringsfel i ${count} originalannonser: ${reason}`);
  if (data.totalNoticeCount > data.notices.length) warnings.push('Verifieringen är begränsad till de 10 senaste kandidatannonserna. Fler kandidater kan finnas i TED.');
  if (data.timedOut) warnings.push('TED hann inte slutföra sökningen; resultatet är ofullständigt.');
  return { items, total: omitted || data.timedOut || data.totalNoticeCount > data.notices.length ? items.length : data.totalNoticeCount, fetchedAt: new Date().toISOString(), warnings, sourceUrl, hasMore: data.totalNoticeCount > 10, totalIsExact: !omitted && !data.timedOut && data.totalNoticeCount <= data.notices.length };
}

export async function getSupplier(filters: SupplierFilters): Promise<SupplierResult> {
  const name = (filters.name || '').trim(), supplierId = normalizeOrganisationId(filters.id);
  if (!supplierId && !name) throw new Error('Ange leverantörens namn eller ett giltigt organisationsnummer.');
  const safe = { ...filters, name, id: supplierId, cpv: normalizeHistoryCpv(filters.cpv), page: filters.page || 1, limit: filters.limit || 25 };
  return cached(`supplier:v3:${JSON.stringify(safe)}`, async () => {
    let uhm: PromiseSettledResult<Awaited<ReturnType<typeof uhmSupplier>>>;
    let ted: PromiseSettledResult<SupplierTedResult>;
    let effectiveSupplierId = supplierId, tedDeferred = false;
    if (supplierId) {
      [uhm, ted] = await Promise.allSettled([uhmSupplier(safe, supplierId), tedSupplier(safe, supplierId)]);
    } else {
      // Resolve an unambiguous UHM name match first. TED must use that same legal
      // identity; matching the name independently could merge different companies.
      [uhm] = await Promise.allSettled([uhmSupplier(safe, '')]);
      if (uhm.status === 'fulfilled' && !uhm.value.candidates) effectiveSupplierId = uhm.value.supplierId;
      if (uhm.status === 'fulfilled' && uhm.value.candidates) {
        tedDeferred = true;
        ted = { status: 'fulfilled', value: { items: [], total: 0, fetchedAt: new Date().toISOString(), warnings: ['Välj leverantörens organisationsnummer innan TED-historiken hämtas.'], sourceUrl: 'https://ted.europa.eu/sv/', hasMore: false, totalIsExact: false } };
      } else [ted] = await Promise.allSettled([tedSupplier(safe, effectiveSupplierId)]);
    }
    const sources: SourceState[] = [];
    const warnings: string[] = [];
    const now = new Date().toISOString();
    if (uhm.status === 'rejected' && ted.status === 'rejected') throw new Error('Leverantörens tilldelningar kunde inte hämtas från någon källa. Försök igen.');
    const uhmData = uhm.status === 'fulfilled' ? uhm.value : {
      supplier: name || supplierId, supplierId, matchType: 'none' as const, items: [], totalRows: 0, inspectedRows: 0, uniqueProcurements: 0, knownValues: 0,
      page: safe.page, pageSize: safe.limit, hasMore: false, partial: true, fetchedAt: now, warnings: ['Upphandlingsmyndighetens data kunde inte hämtas. Noll visade rader betyder inte att historik saknas.'], sourceUrl: UHM_SOURCE_URL, valueSource: undefined, candidates: undefined,
    };
    const { valueSource, ...uhmPublicData } = uhmData;
    if (uhm.status === 'fulfilled') sources.push({ id: 'uhm', label: 'Upphandlingsmyndigheten', status: uhmData.partial ? 'partial' : 'ok', count: uhmData.totalRows, fetchedAt: uhmData.fetchedAt, url: uhmData.sourceUrl });
    else { sources.push({ id: 'uhm', label: 'Upphandlingsmyndigheten', status: 'error', message: uhm.reason instanceof Error ? uhm.reason.message : 'Källan kunde inte hämtas.', url: UHM_SOURCE_URL }); warnings.push('Upphandlingsmyndighetens tilldelningar kunde inte hämtas.'); }
    if (valueSource) sources.push(valueSource);
    let tedData: SupplierTedResult = ted.status === 'fulfilled' ? ted.value : { items: [], total: 0, fetchedAt: now, warnings: ['TED:s tilldelningar kunde inte hämtas.'], sourceUrl: 'https://ted.europa.eu/sv/', hasMore: false, totalIsExact: false };
    let candidates = uhmData.candidates;
    if (!effectiveSupplierId && !candidates) {
      const identities = new Map<string, { name: string; id: string; rows: number }>();
      if (uhmData.inspectedRows) identities.set('unknown', { name: uhmData.supplier, id: '', rows: uhmData.inspectedRows });
      for (const item of tedData.items) {
        const key = item.supplierId || 'unknown';
        const identity = identities.get(key) || { name: item.supplier, id: item.supplierId, rows: 0 };
        identity.rows++; identities.set(key, identity);
      }
      if (identities.size > 1) {
        candidates = [...identities.values()];
        warnings.push('Samma leverantörsnamn förekommer med olika eller saknade organisationsnummer. Välj juridisk identitet innan tilldelningar sammanställs.');
        tedData = { ...tedData, items: [], total: 0, totalIsExact: false, warnings: [...tedData.warnings, 'Tilldelningar för olika juridiska identiteter har inte sammanförts.'] };
      } else if (identities.size === 1) effectiveSupplierId = [...identities.values()][0].id;
    }
    if (ted.status === 'fulfilled') sources.push({ id: 'ted', label: 'TED', status: tedDeferred ? 'not-connected' : tedData.totalIsExact ? 'ok' : 'partial', count: tedData.total, fetchedAt: tedData.fetchedAt, url: tedData.sourceUrl });
    else sources.push({ id: 'ted', label: 'TED', status: 'error', message: ted.reason instanceof Error ? ted.reason.message : 'Källan kunde inte hämtas.', url: 'https://ted.europa.eu/sv/' });
    return {
      ...uhmPublicData, candidates,
      ...(candidates ? { items: [], uniqueProcurements: 0, knownValues: 0, hasMore: false } : {}),
      supplierId: candidates ? '' : effectiveSupplierId || uhmData.supplierId,
      matchType: candidates ? 'none' : uhmData.matchType === 'none' && tedData.items.length ? supplierId ? 'organisation' : 'name' : uhmData.matchType,
      supplier: uhmData.items.length ? uhmData.supplier : tedData.items[0]?.supplier || uhmData.supplier || name || supplierId,
      warnings: [...uhmData.warnings, ...warnings], ted: tedData, sources,
    };
  }, 120000);
}
