import { cached } from './cache';
import { normalizeOrganisationId } from './uhm';

export type TedBuyerAward = {
  id: string; title: string; buyer: string; buyerId: string; winners: string[];
  publishedAt: string; sourceUrl: string; year: number;
};
export type TedBuyerAwards = {
  items: TedBuyerAward[]; total: number; fetchedAt: string; warnings: string[];
  matchType: 'organisation' | 'name' | 'none'; totalIsExact: boolean; queryUrl: string;
};
export type TedAwardFilters = { buyer?: string; buyerId?: string; cpv?: string; limit?: number };

const ENDPOINT = 'https://api.ted.europa.eu/v3/notices/search';
const FIELDS = [
  'publication-number', 'title-proc', 'notice-title', 'buyer-name', 'buyer-identifier',
  'publication-date', 'winner-name', 'main-classification-proc', 'form-type',
];

function strings(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) return value.flatMap(strings);
  return [];
}
function languageValues(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return strings(value);
  const record = value as Record<string, unknown>;
  for (const language of ['swe', 'SWE', 'sv', 'eng', 'ENG', 'en', 'mul', 'MUL']) {
    const values = strings(record[language]); if (values.length) return values;
  }
  for (const value of Object.values(record)) { const values = strings(value); if (values.length) return values; }
  return [];
}
function foldName(name: string) { return name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('sv-SE'); }
function unique(values: string[]) {
  const names = new Map<string, string>(); for (const value of values) if (!names.has(foldName(value))) names.set(foldName(value), value);
  return [...names.values()];
}
function quoted(value: string) {
  return `"${value.replace(/["\\\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()}"`;
}
function dateOnly(value: unknown): string {
  const raw = strings(value)[0] || '';
  const date = raw.match(/^\d{4}-\d{2}-\d{2}/)?.[0] || '';
  if (!date) return '';
  const parsed = new Date(`${date}T12:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : '';
}

/**
 * Winners are names attached to a whole result notice. Do not zip TED's flattened
 * winner-name / winner-identifier arrays or allocate notice values to suppliers.
 * The official field definitions are at docs.ted.europa.eu/ODS/latest/reuse/field-list.html.
 */
export async function searchTedBuyerAwards(filters: TedAwardFilters): Promise<TedBuyerAwards> {
  const buyerId = normalizeOrganisationId(filters.buyerId);
  const buyer = (filters.buyer || '').trim().slice(0, 180);
  const rawCpv = (filters.cpv || '72').trim();
  if (!/^72\d{0,6}$/.test(rawCpv)) throw new Error('Välj en CPV-kod inom 72: IT-tjänster och IT-konsulter.');
  const cpv = rawCpv.length === 8 ? rawCpv.replace(/0+$/, '') : rawCpv;
  const limit = Math.min(20, Math.max(1, Math.floor(Number(filters.limit) || 10)));
  if (!buyerId && !buyer) throw new Error('Ange ett köparnamn eller ett giltigt svenskt organisationsnummer.');
  const matchType = buyerId ? 'organisation' : 'name';
  const variants = buyerId ? [buyerId, `${buyerId.slice(0, 6)}-${buyerId.slice(6)}`, `SE${buyerId}01`, `SE${buyerId}`, `16${buyerId}`] : [];
  const buyerClause = buyerId ? `(${variants.map(value => `buyer-identifier = ${quoted(value)}`).join(' OR ')})` : `buyer-name = ${quoted(buyer)}`;
  const query = `buyer-country = SWE AND form-type = result AND main-classification-proc = ${cpv}* AND publication-date >= 20240101 AND ${buyerClause} SORT BY publication-date DESC`;
  return cached<TedBuyerAwards>(`ted-awards:${query}:${limit}`, async () => {
    let response: Response;
    try {
      response = await fetch(ENDPOINT, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, fields: FIELDS, page: 1, limit, scope: 'ALL', onlyLatestVersions: true, paginationMode: 'PAGE_NUMBER' }),
        signal: AbortSignal.timeout(20000),
      });
    } catch { throw new Error('TED:s efterannonser kunde inte hämtas. Försök igen om en stund.'); }
    if (!response.ok) throw new Error(`TED:s efterannonser svarade HTTP ${response.status}. Försök igen om en stund.`);
    const data = await response.json() as { notices?: Record<string, unknown>[]; totalNoticeCount?: number; timedOut?: boolean };
    if (!Array.isArray(data.notices) || typeof data.totalNoticeCount !== 'number') throw new Error('TED:s efterannonser saknar förväntade annonsfält.');
    const warnings = [
      'Efterannonser från TED sedan 1 januari 2024, med huvud-CPV inom 72. De redovisas separat från Upphandlingsmyndighetens historik eftersom källorna överlappar.',
      'Vinnarna är namn som anges i efterannonsen. Namnen kopplas inte till enskilda delområden, belopp eller organisationsnummer. En efterannons kan även redovisa en avslutad upphandling utan angiven vinnare.',
    ];
    if (!buyerId) warnings.push('Träffarna har kontrollerats mot exakt köparnamn. Ett namn bekräftar inte juridisk identitet; välj organisationsnummer när det finns.');
    if (filters.buyerId && !buyerId) warnings.push('Det angivna organisationsnumret kunde inte tolkas; sökningen använder köparens namn.');
    const items: TedBuyerAward[] = [];
    const seen = new Set<string>();
    let omitted = 0;
    let multiBuyer = false;
    for (const notice of data.notices) {
      const noticeId = strings(notice['publication-number'])[0] || '';
      const cpvs = strings(notice['main-classification-proc']);
      const names = unique(languageValues(notice['buyer-name']));
      const ids = [...new Set(strings(notice['buyer-identifier']).map(normalizeOrganisationId).filter(Boolean))];
      const matches = buyerId ? ids.includes(buyerId) : names.some(name => foldName(name) === foldName(buyer));
      const publishedAt = dateOnly(notice['publication-date']);
      if (!/^\d+-\d{4}$/.test(noticeId) || seen.has(noticeId) || strings(notice['form-type'])[0] !== 'result'
        || !cpvs[0]?.startsWith(cpv) || !matches || !publishedAt || publishedAt < '2024-01-01') { omitted += 1; continue; }
      seen.add(noticeId);
      if (names.length > 1 || ids.length > 1) multiBuyer = true;
      items.push({
        id: `ted-award:${noticeId}`, title: languageValues(notice['title-proc'])[0] || languageValues(notice['notice-title'])[0] || `TED ${noticeId}`,
        buyer: names.join(' · ') || 'Köpare saknas i källan', buyerId: names.length === 1 && ids.length === 1 ? ids[0] : '',
        winners: unique(languageValues(notice['winner-name'])), publishedAt,
        sourceUrl: `https://ted.europa.eu/sv/notice/-/detail/${noticeId}`, year: Number(publishedAt.slice(0, 4)),
      });
    }
    if (omitted) warnings.push(`${omitted} kandidater utelämnades efter exakt köparkontroll, IT-avgränsning eller ID-kontroll. Visat antal avser endast kontrollerade träffar på den hämtade sidan. Sök på organisationsnummer för säkrare täckning.`);
    if (multiBuyer) warnings.push('Någon efterannons har flera köpare. Vinnarnamnen avser annonsen som helhet och tillskrivs inte automatiskt en viss köpare.');
    if (data.timedOut) warnings.push('TED hann inte slutföra sökningen. Resultatet kan vara ofullständigt.');
    return {
      items, total: omitted || data.timedOut ? items.length : data.totalNoticeCount,
      fetchedAt: new Date().toISOString(), warnings, matchType, totalIsExact: !omitted && !data.timedOut,
      queryUrl: `https://ted.europa.eu/sv/search/result?query=${encodeURIComponent(query)}&search-scope=ALL`,
    };
  }, 120000);
}
