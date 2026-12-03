import type { Opportunity, OpportunityFilters, SearchResult } from '../types';
import { matchesValueRange, tedValueClause, valueRange, valueRangeWarning } from './value-filter';

/** Official TED Search API. Keep calls on the server: the API has no browser CORS headers. */
const TED_SEARCH_URL = 'https://api.ted.europa.eu/v3/notices/search';
const TED_FIELDS = [
  'publication-number', 'procedure-identifier', 'title-proc', 'notice-title',
  'description-proc', 'buyer-name', 'buyer-identifier', 'buyer-city',
  'publication-date', 'notice-type', 'form-type',
  'deadline-receipt-tender-date-lot', 'deadline-receipt-tender-time-lot',
  'deadline-receipt-request-date-lot', 'deadline-receipt-request-time-lot',
  'estimated-value-proc', 'estimated-value-cur-proc', 'main-classification-proc',
  'classification-cpv', 'place-of-performance', 'place-of-performance-subdiv-proc',
  'procedure-type', 'document-url-lot', 'future-notice', 'competition-termination-proc',
];

type TedNotice = Record<string, unknown>;
type TedResponse = { notices?: TedNotice[]; totalNoticeCount?: number; timedOut?: boolean };

function strings(value: unknown): string[] {
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (typeof value === 'number' && Number.isFinite(value)) return [String(value)];
  if (Array.isArray(value)) return value.flatMap(strings);
  return [];
}

function languageValues(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return strings(value);
  const record = value as Record<string, unknown>;
  for (const language of ['swe', 'SWE', 'sv', 'eng', 'ENG', 'en', 'mul', 'MUL']) {
    const values = strings(record[language]);
    if (values.length) return values;
  }
  for (const candidate of Object.values(record)) {
    const values = strings(candidate);
    if (values.length) return values;
  }
  return [];
}

function first(value: unknown): string { return strings(value)[0] || ''; }
function unique(values: string[]): string[] { return [...new Set(values.filter(Boolean))]; }

/** TED's date fields can be YYYY-MM-DDZ or YYYY-MM-DD+01:00, not JS datetimes. */
function dateOnly(value: unknown): string | null {
  const text = first(value);
  const match = text.match(/^\d{4}-\d{2}-\d{2}/);
  if (!match) return null;
  const date = new Date(`${match[0]}T12:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== match[0] ? null : match[0];
}

function stockholmToday(now: Date): string {
  const parts = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const value = (type: string) => parts.find(part => part.type === type)?.value || '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

function daysBefore(today: string, days: number): string {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

/** Swedish IDs may be supplied as org numbers or SE-prefixed VAT numbers. */
export function normalizeTedBuyerId(value: string): string {
  const compact = value.trim().replace(/[\s-]/g, '');
  if (/^SE\d{12}$/i.test(compact)) return compact.slice(2, 12);
  if (/^\d{10}$/.test(compact)) return compact;
  return compact;
}

/** Only text is interpolated, inside quotes. User supplied expert DSL is never accepted. */
function quotedText(value: string | undefined): string | null {
  if (!value) return null;
  const safe = value.normalize('NFKC').replace(/["\\\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 160);
  return safe ? `"${safe}"` : null;
}

export function normalizeItCpvFilter(value: string | undefined): string {
  const supplied = (value || '72').trim().replace(/\*$/, '');
  if (!/^72\d{0,6}$/.test(supplied)) {
    throw new Error('Välj en CPV-kod inom 72: IT-tjänster och IT-konsulter.');
  }
  // Full parent codes such as 72000000 and 72220000 denote their CPV subtree.
  return supplied.length === 8 ? supplied.replace(/0+$/, '') : supplied;
}

function safeUrl(value: unknown): string | undefined {
  for (const candidate of strings(value)) {
    try {
      const url = new URL(candidate);
      if (['https:', 'http:'].includes(url.protocol)) return url.toString();
    } catch { /* Missing or malformed source link. */ }
  }
  return undefined;
}

type Deadline = { date: string; timestamp: number | null };

function deadlines(notice: TedNotice): Deadline[] {
  const result: Deadline[] = [];
  for (const kind of ['tender', 'request']) {
    const dates = strings(notice[`deadline-receipt-${kind}-date-lot`]);
    const times = strings(notice[`deadline-receipt-${kind}-time-lot`]);
    for (let index = 0; index < dates.length; index += 1) {
      const date = dateOnly(dates[index]);
      if (!date) continue;
      // Reconstruct an instant only when the corresponding source time is explicit.
      // Do not assume array order between independently indexed lot fields is a lot join.
      // A single common time is safe to associate; mixed times remain date-only.
      const uniqueTimes = unique(times);
      const time = uniqueTimes.length === 1 ? uniqueTimes[0] : '';
      const validTime = /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(time);
      const instant = validTime ? Date.parse(`${date}T${time}`) : NaN;
      result.push({ date, timestamp: Number.isFinite(instant) ? instant : null });
    }
  }
  return result;
}

const NUTS_LABELS: Record<string, string> = {
  SE110: 'Stockholm', SE121: 'Uppsala', SE122: 'Södermanland', SE123: 'Östergötland',
  SE124: 'Örebro', SE125: 'Västmanland', SE211: 'Jönköping', SE212: 'Kronoberg',
  SE213: 'Kalmar', SE214: 'Gotland', SE221: 'Blekinge', SE224: 'Skåne',
  SE231: 'Halland', SE232: 'Västra Götaland', SE311: 'Värmland', SE312: 'Dalarna',
  SE313: 'Gävleborg', SE321: 'Västernorrland', SE322: 'Jämtland',
  SE331: 'Västerbotten', SE332: 'Norrbotten',
};

function normalizeNotice(notice: TedNotice, today: string, now: Date): Opportunity | null {
  if (!notice || typeof notice !== 'object') return null;
  const publicationNumber = first(notice['publication-number']);
  if (!/^\d+-\d{4}$/.test(publicationNumber)) return null;
  const primaryCpv = strings(notice['main-classification-proc']);
  // This hard guard preserves the user's IT-services-only scope even on schema drift.
  if (!primaryCpv.some(code => /^72\d{6}$/.test(code))) return null;
  const names = languageValues(notice['buyer-name']);
  const ids = strings(notice['buyer-identifier']).map(normalizeTedBuyerId);
  // TED's flattened arrays do not assert name/ID pairings for multi-buyer procedures.
  // Only a single unique ID can safely be attached to a displayed single buyer.
  const uniqueIds = unique(ids);
  const paired = names.length === 1 && uniqueIds.length === 1;
  const buyers = paired ? [{ name: names[0], id: uniqueIds[0] }]
    : unique(names).map(name => ({ name, id: '' }));
  const phase = first(notice['form-type']);
  const termination = notice['competition-termination-proc'];
  if (termination === true || termination === 'true' || (Array.isArray(termination) && termination.some(value => value === true || value === 'true'))) return null;
  const relevantDeadlines = deadlines(notice)
    .filter(deadline => deadline.timestamp !== null ? deadline.timestamp > now.getTime() : deadline.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date));
  const isPlanned = phase === 'planning';
  const isOpen = phase === 'competition' && relevantDeadlines.length > 0;
  if (!isPlanned && !isOpen) return null;
  const nuts = unique([
    ...strings(notice['place-of-performance-subdiv-proc']),
    ...strings(notice['place-of-performance']),
  ].filter(code => /^SE[0-9]{1,3}$/.test(code)));
  const rawValue = first(notice['estimated-value-proc']);
  const numericValue = rawValue ? Number(rawValue) : NaN;
  const futureNotice = dateOnly(notice['future-notice']);
  let description = languageValues(notice['description-proc']).join('\n\n');
  if (isPlanned && futureNotice) {
    description += `${description ? '\n\n' : ''}Planerad annonsering enligt TED: ${futureNotice}.`;
  }
  return {
    id: `ted-${publicationNumber}`, source: 'ted', sourceLabel: 'TED',
    sourceUrl: `https://ted.europa.eu/sv/notice/-/detail/${publicationNumber}`,
    noticeId: publicationNumber,
    procedureId: first(notice['procedure-identifier']) || undefined,
    title: languageValues(notice['title-proc'])[0] || languageValues(notice['notice-title'])[0] || `TED ${publicationNumber}`,
    description,
    buyer: unique(names).join(' · ') || 'Köpare saknas i källan',
    buyerId: paired ? uniqueIds[0] : '',
    buyers,
    publishedAt: dateOnly(notice['publication-date']) || '',
    deadline: isPlanned ? null : relevantDeadlines[0]?.date || null,
    status: isPlanned ? 'planned' : 'open',
    cpv: unique([...primaryCpv, ...strings(notice['classification-cpv'])]),
    location: nuts.length ? unique(nuts.map(code => NUTS_LABELS[code] || code)).join(', ') : 'Plats ej preciserad',
    nuts,
    value: Number.isFinite(numericValue) && numericValue >= 0 ? numericValue : null,
    currency: first(notice['estimated-value-cur-proc']).toUpperCase(),
    noticeType: first(notice['notice-type']) || undefined,
    submissionUrl: safeUrl(notice['document-url-lot']),
  };
}

/** Search real live Swedish TED notices, always with a primary CPV in the 72 subtree. */
export async function searchTed(filters: OpportunityFilters = {}): Promise<SearchResult<Opportunity>> {
  const now = new Date();
  const today = stockholmToday(now);
  const dayToken = today.replaceAll('-', '');
  const cpvPrefix = normalizeItCpvFilter(filters.cpv);
  const range = valueRange(filters);
  const pageSize = Math.min(50, Math.max(1, Math.floor(Number(filters.limit) || 25)));
  const page = Math.max(1, Math.floor(Number(filters.page) || 1));
  if (page * pageSize > 15_000) throw new Error('TED visar högst 15 000 annonser per sökning. Begränsa sökningen.');
  const status = filters.status === 'planned' ? 'planned' : filters.status === 'all' ? 'all' : 'open';
  const recency = Number(filters.days);
  const days = Number.isFinite(recency) && recency > 0 ? Math.min(3650, Math.max(1, Math.floor(recency))) : null;
  const openClause = `(form-type = competition AND (deadline-receipt-tender-date-lot >= ${dayToken} OR deadline-receipt-request-date-lot >= ${dayToken}))`;
  const planningClause = `(form-type = planning AND publication-date >= ${daysBefore(today, days || 365)})`;
  const clauses = ['buyer-country = SWE', `main-classification-proc = ${cpvPrefix}*`];
  clauses.push(status === 'planned' ? planningClause : status === 'all' ? `(${openClause} OR ${planningClause})` : openClause);
  const queryText = quotedText(filters.query);
  const buyerText = quotedText(filters.buyer);
  if (queryText) clauses.push(`FT = ${queryText}`);
  if (buyerText) clauses.push(`buyer-name = ${buyerText}`);
  if (days) clauses.push(`publication-date >= ${daysBefore(today, days)}`);
  const valueClause = tedValueClause(range);
  if (valueClause) clauses.push(valueClause);
  if (filters.region && filters.region !== 'all') {
    const region = filters.region.trim().toUpperCase();
    if (!/^SE\d{0,3}$/.test(region)) throw new Error('Välj en svensk region med giltig NUTS-kod.');
    clauses.push(`place-of-performance = ${region.length === 5 ? region : `${region}*`}`);
  }
  const query = `${clauses.join(' AND ')} SORT BY publication-date DESC`;
  const request = {
    query, fields: TED_FIELDS, page, limit: pageSize, scope: status === 'open' ? 'ACTIVE' : 'ALL',
    paginationMode: 'PAGE_NUMBER', onlyLatestVersions: true,
  };
  let response: Response;
  try {
    response = await fetch(TED_SEARCH_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request), signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    throw new Error(name === 'TimeoutError' || name === 'AbortError'
      ? 'TED svarade inte inom 20 sekunder. Försök igen.'
      : 'Det gick inte att ansluta till TED. Försök igen.');
  }
  if (!response.ok) {
    if (response.status === 429) throw new Error('TED tar tillfälligt emot för många anrop. Försök igen om en stund.');
    throw new Error(`TED kunde inte genomföra sökningen (HTTP ${response.status}). Försök igen.`);
  }
  let data: TedResponse;
  try { data = await response.json() as TedResponse; }
  catch { throw new Error('TED returnerade ett ogiltigt svar. Försök igen.'); }
  if (!Array.isArray(data.notices) || typeof data.totalNoticeCount !== 'number') {
    throw new Error('TED:s svar saknar förväntade annonsfält.');
  }
  const fetchedAt = new Date().toISOString();
  const normalized = data.notices.map(notice => normalizeNotice(notice, today, now))
    .filter((item): item is Opportunity => item !== null).filter(item => matchesValueRange(item, range));
  const items = [...new Map(normalized.map(item => [item.id, item])).values()];
  const omitted = data.notices.length - items.length;
  const warnings = [
    'Urvalet avser svenska TED-annonser med huvudsaklig CPV-kod inom 72 (IT-tjänster). Antalet gäller annonser, inte unika affärer.',
    'Sista anbudsdag visas som datum. Vid flera delområden visas tidigaste återstående frist. Kontrollera exakta tider och samtliga delområden i TED.',
  ];
  const valueWarning = valueRangeWarning(range);
  if (valueWarning) warnings.push(valueWarning);
  if (status !== 'open') warnings.push('Planeringsannonser är signaler om kommande behov; de innebär inte alltid en framtida öppen upphandling.');
  if (items.some(item => (item.buyers?.length || 0) > 1)) warnings.push('Vissa annonser har flera köpare. Organisationsnummer har inte automatiskt kopplats till namn i dessa annonser; välj köpare för separat historik.');
  if (omitted) warnings.push(`${omitted} poster på denna sida utelämnades efter kontroll av tidsfrist, avbruten upphandling, IT-klassificering, beloppsurval eller dubbletter. Källans totalantal är därför inte ett exakt antal visningsbara poster.`);
  if (data.timedOut) warnings.push('TED avbröt sökningen innan alla resultat kunde räknas. Resultatet kan vara ofullständigt.');
  const partial = Boolean(data.timedOut) || omitted > 0;
  return {
    items, total: data.totalNoticeCount, page, pageSize,
    hasMore: page * pageSize < Math.min(data.totalNoticeCount, 15_000),
    fetchedAt, warnings, totalIsExact: !partial,
    queryUrl: `https://ted.europa.eu/sv/search/result?query=${encodeURIComponent(query)}&search-scope=${request.scope}`,
    sources: [{ id: 'ted', label: 'TED', status: partial ? 'partial' : 'ok', count: data.totalNoticeCount,
      fetchedAt, url: 'https://ted.europa.eu/sv/', message: partial ? 'Delvis resultat; se källanmärkningar.' : 'Live från TED Search API. Huvudsaklig CPV 72.' }],
  };
}
