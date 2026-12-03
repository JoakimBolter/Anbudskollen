import type { IntegrationBatch, MarketKind, MarketRecord } from './integration-types';

/**
 * Source contracts verified against the publishers' documentation on 2026-12-03:
 * - https://licitera.se/oppen-data (CC BY 4.0 monthly CSV, not the paid full history)
 * - https://developer.pabliq.se/api-9323847 (contracted saved-search feed)
 * - https://data.open-contracting.org/en/publication/90 (CC BY-NC-SA; NOT imported)
 *
 * No endpoint here is obtained by inspecting a private application or bypassing
 * authentication. A source is never marked connected merely because it has a URL.
 */
const LICITERA_URL = 'https://licitera.se/oppen-data';
const PABLIQ_DOCS = 'https://developer.pabliq.se/';
const OPENTENDER_URL = 'https://data.open-contracting.org/en/publication/90';
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_EXPANDED_BYTES = 12 * 1024 * 1024;
const MAX_ROWS = 20_000;
const MAX_CELL_CHARS = 100_000;
const MAX_FEED_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 18_000;
const PABLIQ_PAGE_SIZE = 100;
const PABLIQ_MAX_PAGES = 4;
const PABLIQ_WINDOW_DAYS = 180;
const REQUEST_HEADERS = { Accept: 'text/csv, application/gzip, application/octet-stream', 'User-Agent': 'Anbudskollen/1.0 (documented public data integration)' };
const LICITERA_ATTRIBUTION = 'Källa: Licitera, CC BY 4.0. Uppgifter: TED/Upphandlingsmyndigheten | Bearbetning: Licitera och Anbudskollen.';

type Fetcher = typeof fetch;
type CsvRow = Record<string, string>;
export type ParsedCsv = { rows: CsvRow[]; headers: string[]; metadata: string[]; truncated: boolean };
export type PabliqConfig = { feedUrl?: string; apiToken?: string };
type SourceOptions = { fetcher?: Fetcher; now?: Date };
type PabliqOptions = SourceOptions & { config?: PabliqConfig };
type UnknownRecord = Record<string, unknown>;

function text(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function plain(value: unknown, length = 5000): string {
  return text(value).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim().slice(0, length);
}
function fold(value: string) { return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('sv-SE'); }
function key(value: string) { return fold(value).replace(/[^a-z0-9]/g, ''); }
function record(value: unknown): UnknownRecord { return value && typeof value === 'object' && !Array.isArray(value) ? value as UnknownRecord : {}; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function val(row: CsvRow, name: string): string {
  const found = Object.keys(row).find(header => key(header) === key(name));
  return found ? row[found] : '';
}
function date(value: unknown): string | undefined {
  const raw = text(value);
  if (!/^\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:\d{2})?)?$/.test(raw) || !Number.isFinite(Date.parse(raw))) return undefined;
  const day = raw.slice(0, 10);
  if (new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day) return undefined;
  return raw;
}
function amount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
  // Swedish decimal comma and nonbreaking/grouping spaces, but no currency text.
  const raw = text(value).replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) return null;
  const number = Number(raw);
  return Number.isFinite(number) && number >= 0 ? number : null;
}
function currency(value: unknown) { const code = text(value).toUpperCase(); return /^[A-Z]{3}$/.test(code) ? code : ''; }
function cpvCode(value: unknown): string | undefined { return text(value).match(/^(\d{8})(?:-\d)?$/)?.[1]; }
function safeLink(value: unknown): string | undefined {
  try {
    const url = new URL(text(value));
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}
function sourceError(source: 'Licitera' | 'Pabliq', error: unknown): string {
  // Never expose arbitrary provider bodies, request URLs, headers or secrets.
  if (error instanceof DataSourceError) return error.message;
  return `${source} kunde inte hämtas eller läsas. Ingen data från detta hämtförsök visas.`;
}
class DataSourceError extends Error {}

type LiciteraStage = 'fetch' | 'read' | 'gzip' | 'utf8' | 'parse' | 'normalize';
function liciteraFailure(stage: LiciteraStage, error: unknown): DataSourceError {
  if (error instanceof DataSourceError) return error;
  const stages: Record<LiciteraStage, string> = {
    fetch: 'hämtas', read: 'läsas färdigt', gzip: 'packas upp', utf8: 'tolkas som UTF-8', parse: 'tolkas som CSV', normalize: 'bearbetas',
  };
  // Only a fixed stage and an allowlisted error class are exposed. Provider
  // bodies, headers, arbitrary error text and request details stay private.
  const name = error instanceof Error && ['TypeError', 'RangeError', 'TimeoutError', 'AbortError', 'ReferenceError', 'SyntaxError'].includes(error.name) ? error.name : 'Error';
  return new DataSourceError(`Liciteras källfil kunde inte ${stages[stage]}. Ingen data från detta hämtförsök visas. [L-${stage.toUpperCase()}:${name}]`);
}
function isRedirectStatus(status: number) { return [301, 302, 303, 307, 308].includes(status); }

/** Strong IT-service evidence is required when the publisher supplies no CPV. */
function itEvidence(primary: string | undefined, allCodes: string[], title: string, description = ''): MarketRecord['itEvidence'] | null {
  if (primary) return primary.startsWith('72') ? { kind: 'cpv', text: `IT-tjänster: första/huvudsakliga CPV ${primary}.` } : null;
  if (allCodes.length) return null;
  const haystack = fold(`${title} ${description}`);
  const match = haystack.match(/\bit[\s-]*(?:konsult\w*|tjanst\w*|drift\w*|support\w*|sakerhet\w*|consult\w*)\b|\b(?:systemutveckl\w*|programvaruutveckl\w*|mjukvaruutveckl\w*|applikationsutveckl\w*|systemintegrat\w*|cybersakerhet\w*|cybersecurity|software development|system integration|information technology services)\b/);
  return match ? { kind: 'text', text: `CPV saknas. IT-tjänst identifierad i källtexten: ${match[0]}.` } : null;
}

async function limitedBytes(stream: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!stream) throw new DataSourceError('Källan svarade utan filinnehåll.');
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > max) {
        await reader.cancel();
        throw new DataSourceError('Källfilen överskred storleksgränsen. Ingen ofullständig fil har importerats.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

async function fetchCsv(url: string, fetcher: Fetcher): Promise<ParsedCsv> {
  let response: Response;
  try {
    // Workers with this Site's compatibility date reject redirect:"error"
    // before sending a request. Manual + explicit rejection is equally strict
    // and works without changing the Site's compatibility flags.
    response = await fetcher(url, { headers: REQUEST_HEADERS, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (error) { throw liciteraFailure('fetch', error); }
  if (isRedirectStatus(response.status)) throw new DataSourceError(`Licitera svarade med en omdirigering (HTTP ${response.status}). Ingen omdirigering har följts eller data importerats.`);
  if (!response.ok) throw new DataSourceError(`Licitera svarade HTTP ${response.status}. Månadsfilen har inte importerats.`);
  const declaredBytes = Number(response.headers.get('content-length'));
  if (declaredBytes > MAX_FILE_BYTES) { await response.body?.cancel(); throw new DataSourceError('Liciteras månadsfil överskrider importens storleksgräns.'); }
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = await limitedBytes(response.body, MAX_FILE_BYTES); }
  catch (error) { throw liciteraFailure('read', error); }
  // Fetch implementations can already decompress Content-Encoding. Inspect the
  // actual bytes instead of assuming every .gz response is still compressed.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream('gzip'));
      bytes = await limitedBytes(stream, MAX_EXPANDED_BYTES);
    } catch (error) { throw liciteraFailure('gzip', error); }
  }
  let csv: string;
  try { csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch (error) { throw liciteraFailure('utf8', error); }
  try { return parseLiciteraCsv(csv); }
  catch (error) { throw liciteraFailure('parse', error); }
}

/** RFC 4180 quoting with Licitera's documented semicolon delimiter and metadata. */
export function parseLiciteraCsv(input: string, maxRows = MAX_ROWS): ParsedCsv {
  if (input.length > MAX_EXPANDED_BYTES) throw new DataSourceError('CSV-filen överskrider importens storleksgräns.');
  let raw = input.replace(/^\uFEFF/, '');
  const metadata: string[] = [];
  while (raw.startsWith('#')) {
    const end = raw.indexOf('\n');
    metadata.push((end < 0 ? raw : raw.slice(0, end)).replace(/\r$/, '').slice(0, 2000));
    raw = end < 0 ? '' : raw.slice(end + 1);
    if (metadata.length > 30) throw new DataSourceError('CSV-filen har ett oväntat metadataformat.');
  }
  const lines: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, afterQuote = false, truncated = false;
  const addCell = () => { row.push(cell); cell = ''; afterQuote = false; if (row.length > 100) throw new DataSourceError('CSV-filen har för många kolumner.'); };
  const addRow = () => {
    addCell();
    if (row.some(x => x.trim())) lines.push(row);
    row = [];
    if (lines.length > maxRows + 1) truncated = true;
  };
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (quoted) {
      if (char === '"' && raw[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') { quoted = false; afterQuote = true; }
      else cell += char;
    } else if (char === ';') addCell();
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && raw[i + 1] === '\n') i++;
      addRow();
      if (truncated) break;
    } else if (char === '"' && cell === '' && !afterQuote) quoted = true;
    else if (afterQuote && /\s/.test(char)) continue;
    else if (afterQuote || char === '"') throw new DataSourceError('CSV-filen innehåller felaktig citering.');
    else cell += char;
    if (cell.length > MAX_CELL_CHARS) throw new DataSourceError('En CSV-cell överskrider importens storleksgräns.');
  }
  if (quoted && !truncated) throw new DataSourceError('CSV-filen avslutades mitt i ett citerat fält.');
  if (!truncated && (row.length || cell)) addRow();
  const headers = (lines.shift() || []).map(x => x.trim());
  if (headers.length < 2 || new Set(headers.map(key)).size !== headers.length) throw new DataSourceError('CSV-filen saknar en giltig kolumnrad.');
  const rows = lines.slice(0, maxRows).map(values => {
    if (values.length !== headers.length) throw new DataSourceError('CSV-filens kolumner stämmer inte med rubrikerna.');
    return Object.fromEntries(headers.map((header, i) => [header, values[i].trim()]));
  });
  return { rows, headers, metadata, truncated };
}

function requireHeaders(csv: ParsedCsv, names: string[]) {
  const existing = new Set(csv.headers.map(key));
  if (names.some(name => !existing.has(key(name)))) throw new DataSourceError('Liciteras CSV-schema skiljer sig från det dokumenterade formatet. Inga felmappade rader visas.');
}
function filePeriod(csv: ParsedCsv): string {
  const declared = csv.metadata.join(' ').match(/(?:period|m[åa]nad|month|bara)\s*[:=]?\s*(\d{4}-\d{2})/i)?.[1];
  if (declared) return declared;
  const periods = new Set(csv.rows.map(row => date(val(row, 'Publicerad'))?.slice(0, 7)).filter(Boolean));
  return periods.size === 1 ? [...periods][0]! : 'källans månadsexport';
}
function fileUpdatedAt(csv: ParsedCsv): string | undefined {
  const match = csv.metadata.join(' ').match(/Uttag:\s*(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*UTC/i);
  return match ? date(`${match[1]}T${match[2]}Z`) : undefined;
}
function isExpired(deadline: string | undefined, now: Date) {
  return !!deadline && (deadline.length === 10 ? deadline < now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' }) : Date.parse(deadline) < now.getTime());
}

export function normalizeLiciteraFiles(procurements: ParsedCsv, awards?: ParsedCsv, now = new Date()): IntegrationBatch {
  requireHeaders(procurements, ['Internt id', 'Titel', 'Köpare', 'Huvud-CPV', 'Status', 'Publicerad', 'Källa', 'Länk']);
  if (awards) requireHeaders(awards, ['Internt id', 'Upphandling-id', 'Leverantör', 'Belopp (kr)', 'Datum']);
  const fetchedAt = now.toISOString();
  const period = filePeriod(procurements);
  const awardsByProcurement = new Map<string, CsvRow[]>();
  for (const row of awards?.rows || []) {
    const procurement = val(row, 'Upphandling-id');
    if (!procurement) continue;
    const rows = awardsByProcurement.get(procurement) || [];
    rows.push(row); awardsByProcurement.set(procurement, rows);
  }
  const items: MarketRecord[] = [];
  const seen = new Set<string>();
  let invalidDates = 0;
  let unverifiedOpen = 0;
  for (const row of procurements.rows) {
    const id = val(row, 'Internt id');
    const title = plain(val(row, 'Titel'), 700);
    if (!id || !title) continue;
    const rawPrimary = val(row, 'Huvud-CPV');
    const primary = cpvCode(rawPrimary);
    if (rawPrimary && !primary) continue;
    const cpv = [...new Set([primary, ...val(row, 'CPV-koder').split(/[\s,;]+/).map(cpvCode)].filter((x): x is string => !!x))];
    const evidence = itEvidence(primary, cpv, title);
    if (!evidence) continue;
    const status = fold(val(row, 'Status'));
    if (/cancel|avbrut/.test(status)) continue;
    const rawPublishedAt = val(row, 'Publicerad'), rawDeadline = val(row, 'Sista anbudsdag');
    const publishedAt = date(rawPublishedAt), deadline = date(rawDeadline);
    if ((rawPublishedAt && !publishedAt) || (rawDeadline && !deadline)) invalidDates++;
    const sourceUrl = safeLink(val(row, 'Länk'));
    if (!sourceUrl || new URL(sourceUrl).hostname !== 'licitera.se') continue;
    const linkedAwards = awardsByProcurement.get(id) || [];
    const isAwarded = /awarded|tilldelad/.test(status) || linkedAwards.length > 0;
    let kind: MarketKind;
    if (isAwarded) kind = 'awarded';
    else if (/rfi|dialogue|dialog/.test(status)) kind = 'dialogue';
    else if (/planned|planning|planerad|prior/.test(status)) kind = 'planned';
    else if (/^open$|^active$|^oppen$/.test(status) && !isExpired(deadline, now)) {
      // Observed in the live monthly export: e.g. "Fri Dec 04", without year,
      // despite the documented ISO schema. Never infer a live deadline from it.
      if (rawDeadline && !deadline) { unverifiedOpen++; continue; }
      kind = 'open';
    }
    else continue;
    const base: MarketRecord = {
      id: `licitera:${id}`, sourceId: 'licitera', sourceLabel: 'Licitera · månadsfil', sourceUrl,
      title, description: `Sekundär månadsfil (${period}). Ursprung enligt Licitera: ${plain(val(row, 'Källa'), 100) || 'ej angivet'}. ${LICITERA_ATTRIBUTION}`,
      kind, buyer: plain(val(row, 'Köpare'), 400) || 'Köpare saknas i källan', buyerId: val(row, 'Köparens org.nr'), cpv,
      itEvidence: evidence.kind === 'cpv' ? { kind: 'cpv', text: `Huvud-CPV enligt Licitera: ${primary}.` } : evidence,
      publishedAt, sourcePeriod: /^\d{4}-\d{2}$/.test(period) ? period : undefined,
      deadline, startsAt: date(val(row, 'Avtalsstart')), endsAt: date(val(row, 'Avtalsslut')),
      dateNote: `Månadsuttag ${period}. Annonsstatus kan ha ändrats efter uttaget; kontrollera originalannonsen.`,
      value: isAwarded ? null : amount(val(row, 'Uppskattat värde')), currency: currency(val(row, 'Valuta')),
      valueScope: isAwarded ? 'unknown' : 'estimated', procurementId: id, noticeId: val(row, 'Källreferens') || undefined,
      location: val(row, 'Län') || undefined, fetchedAt,
      details: [{ label: 'Källperiod', value: period }, { label: 'Källhänvisning', value: LICITERA_ATTRIBUTION },
        ...(rawPublishedAt && !publishedAt ? [{ label: 'Publiceringsdatum i filen · ofullständigt', value: rawPublishedAt }] : []),
        ...(rawDeadline && !deadline ? [{ label: 'Anbudsdatum i filen · ej verifierat', value: rawDeadline }] : []),
      ],
    };
    // The procurement's "Kontrakterat värde" is NOT a supplier-level value.
    // Only the separate award file can attach an amount to a named supplier.
    if (linkedAwards.length) {
      for (const award of linkedAwards) {
        const awardId = val(award, 'Internt id');
        const supplier = plain(val(award, 'Leverantör'), 400);
        if (!awardId || !supplier || seen.has(`award:${awardId}`)) continue;
        seen.add(`award:${awardId}`);
        const rawAwardedAt = val(award, 'Datum');
        items.push({ ...base, id: `licitera:award:${awardId}`, kind: 'awarded',
          awardedAt: date(rawAwardedAt), value: amount(val(award, 'Belopp (kr)')), currency: 'SEK', valueScope: 'contract',
          suppliers: [{ name: supplier, id: val(award, 'Leverantörens org.nr') }],
          valueText: 'Tilldelningsbelopp enligt månadsfilen. Saknat belopp har inte ersatts med hela ramavtalets värde. Beloppet visar inte faktisk omsättning.',
          details: [...(base.details || []), ...(rawAwardedAt && !date(rawAwardedAt) ? [{ label: 'Tilldelningsdatum i filen · ofullständigt', value: rawAwardedAt }] : [])],
        });
      }
    } else if (!seen.has(id)) { seen.add(id); items.push(base); }
  }
  const warnings = [
    `Licitera omfattar månadsexporten ${period}, inte löpande eller fullständig historik. Källan överlappar TED/UHM; summera inte samma affär flera gånger.`,
    LICITERA_ATTRIBUTION,
  ];
  if (procurements.truncated || awards?.truncated) warnings.push(`Licitera-importen är begränsad till ${MAX_ROWS.toLocaleString('sv-SE')} rader per fil. Fler poster kan finnas.`);
  if (!awards) warnings.push('Tilldelningsfilen kunde inte läsas. Leverantörer och tilldelningsbelopp från Licitera kan saknas.');
  if (invalidDates) warnings.push(`${invalidDates} IT-rader i Licitera har ofullständiga publicerings- eller anbudsdatum. Årtal och deadlines har inte gissats; råtexten finns på importerade historikposter.`);
  if (unverifiedOpen) warnings.push(`${unverifiedOpen} öppna IT-poster har uteslutits eftersom källfilens anbudsdatum saknar verifierbart år/datum. Kontrollera aktuella annonser direkt i TED eller hos ursprungskällan.`);
  return { items, warnings, source: { id: 'licitera', label: 'Licitera · månadsfiler', status: 'partial',
    message: `Importerad månadsexport ${period}: ${items.length} IT-poster. Överlappande sekundärkälla; inte livebevakning.`,
    url: LICITERA_URL, fetchedAt, sourceUpdatedAt: fileUpdatedAt(procurements), count: items.length, inspected: procurements.rows.length, license: 'CC BY 4.0 (endast månadsfilerna)', cadence: 'Månadsvis · föregående månad',
  } };
}

export async function loadLicitera(options: SourceOptions = {}): Promise<IntegrationBatch> {
  const fetcher = options.fetcher || fetch;
  const now = options.now || new Date();
  const [procurements, awards] = await Promise.allSettled([
    fetchCsv(`${LICITERA_URL}/upphandlingar.csv.gz`, fetcher),
    fetchCsv(`${LICITERA_URL}/tilldelningar.csv.gz`, fetcher),
  ]);
  try {
    if (procurements.status === 'rejected') throw procurements.reason;
    let awardCsv: ParsedCsv | undefined;
    const warnings: string[] = [];
    if (awards.status === 'fulfilled') {
      try { requireHeaders(awards.value, ['Internt id', 'Upphandling-id', 'Leverantör', 'Belopp (kr)', 'Datum']); awardCsv = awards.value; }
      catch (error) { warnings.push(sourceError('Licitera', error)); }
    } else warnings.push(sourceError('Licitera', awards.reason));
    let batch: IntegrationBatch;
    try { batch = normalizeLiciteraFiles(procurements.value, awardCsv, now); }
    catch (error) { throw liciteraFailure('normalize', error); }
    batch.warnings.push(...warnings);
    return batch;
  } catch (error) {
    return { items: [], warnings: [sourceError('Licitera', error)], source: {
      id: 'licitera', label: 'Licitera · månadsfiler', status: 'error', url: LICITERA_URL, lastAttemptAt: now.toISOString(),
      message: sourceError('Licitera', error), license: 'CC BY 4.0 (endast månadsfilerna)', cadence: 'Månadsvis · föregående månad',
    } };
  }
}

/**
 * The public docs publish a relative path, not a verified production base URL.
 * Configure the FULL feed URL supplied by Pabliq. Its published OpenAPI Markdown
 * confirms includeFetched/from/to/pageSize/pageNumber, but leaves servers empty.
 * Never infer the production host. Reads below explicitly replay a date window.
 */
export function validatePabliqFeedUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw new DataSourceError('Pabliqs feedadress är inte korrekt konfigurerad.'); }
  const publisherHost = url.hostname === 'pabliq.se' || url.hostname.endsWith('.pabliq.se');
  if (url.protocol !== 'https:' || !publisherHost || url.port || url.username || url.password || url.hash || url.pathname !== '/api/procurement-feed/v1') {
    throw new DataSourceError('Pabliqs feedadress måste använda HTTPS, en pabliq.se-värd och den dokumenterade sökvägen /api/procurement-feed/v1.');
  }
  const allowed = new Set(['savedSearchIds', 'from', 'to', 'isActive', 'includeFetched', 'pageSize', 'pageNumber']);
  if ([...url.searchParams.keys()].some(name => !allowed.has(name))) throw new DataSourceError('Pabliqs feedadress innehåller en odokumenterad parameter. API-nyckeln ska enbart finnas i serverhemligheten.');
  return url.href;
}

async function configuredPabliq(): Promise<PabliqConfig> {
  try {
    const { env } = await import('cloudflare:workers');
    const values = env as unknown as Record<string, unknown>;
    return { feedUrl: text(values.PABLIQ_FEED_URL), apiToken: text(values.PABLIQ_API_TOKEN) };
  } catch { return {}; }
}

export function normalizePabliqFeed(payload: unknown, now = new Date()): IntegrationBatch {
  const data = record(payload);
  if (!Array.isArray(data.results)) throw new DataSourceError('Pabliq svarade med ett annat format än den dokumenterade results-listan.');
  const fetchedAt = now.toISOString();
  const items: MarketRecord[] = [];
  const seen = new Set<string>();
  const latestRows = new Map<string, unknown>();
  for (const raw of data.results.slice(0, MAX_ROWS)) {
    const row = record(raw), id = text(row.pabliqProcurementId);
    const previous = record(latestRows.get(id));
    const modified = Date.parse(date(row.lastUpdatedAtUtc) || date(row.createdAtUtc) || '') || 0;
    const previousModified = Date.parse(date(previous.lastUpdatedAtUtc) || date(previous.createdAtUtc) || '') || 0;
    // A changed/cancelled version can appear while we page through the feed.
    if (!latestRows.has(id) || modified >= previousModified) latestRows.set(id, raw);
  }
  for (const raw of latestRows.values()) {
    const row = record(raw), buyer = record(row.procurer), timetable = record(row.timeTable), prices = record(row.procurementValue), periods = record(row.contractPeriods);
    const id = text(row.pabliqProcurementId), title = plain(row.title, 700), description = plain(row.description);
    if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) || !title || seen.has(id) || row.isCancelled === true) continue;
    if (!['se', 'swe', 'sweden', 'sverige'].includes(fold(text(buyer.country)))) continue;
    const rawCpv = array(row.cpvCodes);
    if (rawCpv.length && !cpvCode(record(rawCpv[0]).code)) continue;
    const cpv = [...new Set(rawCpv.map(code => cpvCode(record(code).code)).filter((x): x is string => !!x))];
    const evidence = itEvidence(cpv[0], cpv, title, description);
    if (!evidence) continue;
    const sourceUrl = safeLink(row.sourceUrl) || safeLink(row.pabliqUrl) || safeLink(row.tenderUrl);
    if (!sourceUrl) continue;
    const types = array(row.noticeTypes).map(text);
    const deadline = date(timetable.deadlineUtc);
    let kind: MarketKind;
    if (types.includes('CAN')) kind = 'awarded';
    else if (types.includes('CN')) { if (isExpired(deadline, now)) continue; kind = 'open'; }
    else if (types.some(type => /rfi|dialog|marketconsult/i.test(type))) kind = 'dialogue';
    else if (types.includes('PIN')) kind = 'planned';
    else continue;
    const min = amount(prices.minValue), max = amount(prices.maxValue);
    const exact = min !== null && max !== null && min === max ? min : null;
    const valueText = exact !== null ? 'Uppskattat värde enligt köparen.' : min !== null || max !== null
      ? `Köparens uppskattade intervall: ${min === null ? 'ej angivet' : min.toLocaleString('sv-SE')}–${max === null ? 'ej angivet' : max.toLocaleString('sv-SE')} ${currency(prices.currency)}.`
      : 'Uppskattat värde saknas i feeden.';
    seen.add(id);
    const base: MarketRecord = { id: `pabliq:${id}`, sourceId: 'pabliq', sourceLabel: 'Pabliq · avtalsstyrd feed', sourceUrl,
      documentUrl: safeLink(row.tenderUrl), title, description, kind, buyer: plain(buyer.name, 400) || 'Köpare saknas i källan', buyerId: text(buyer.organizationNumber),
      cpv, itEvidence: evidence.kind === 'cpv' ? { kind: 'cpv', text: `Första CPV i Pabliqs feed: ${cpv[0]}. Feeden anger inte en separat huvudkod.` } : evidence,
      publishedAt: date(timetable.publishedUtc) || date(row.createdAtUtc), deadline,
      startsAt: date(periods.contractStartDateUtc), endsAt: date(periods.contractEndDateUtc),
      value: kind === 'awarded' ? null : exact, currency: currency(prices.currency), valueScope: kind === 'awarded' ? 'unknown' : 'estimated',
      valueMin: kind !== 'awarded' && min !== null ? min : undefined, valueMax: kind !== 'awarded' && max !== null ? max : undefined, valueText,
      dateNote: 'Datum och status enligt Pabliqs feed. Urvalet styrs av kontots API-aktiverade bevakningar.',
      procurementId: text(row.nationalProcurementId) || id, location: plain(buyer.town, 300) || undefined, fetchedAt,
      details: [
        { label: 'Diarienummer', value: plain(row.diaryNumber, 300) || 'Ej angivet' },
        { label: 'Ursprungsplattform', value: plain(row.sourcePlatform, 100) || 'Ej angiven' },
        { label: 'Senast ändrad hos källan', value: date(row.lastUpdatedAtUtc) || 'Ej angivet' },
      ],
    };
    const winningAwards = array(row.awards).map(record).filter(award => ['Awarded', 'Direct'].includes(text(award.awardedStatus)) && plain(award.name));
    if (kind === 'awarded' && winningAwards.length) {
      // The publisher explicitly defines totValue as the award/lot total. Group
      // by contract+lot so a shared lot ceiling is not repeated per supplier.
      const groups = new Map<string, UnknownRecord[]>();
      for (const award of winningAwards) {
        const groupId = `${text(award.contractNum)}|${text(award.lotNum)}`;
        const group = groups.get(groupId) || []; group.push(award); groups.set(groupId, group);
      }
      for (const [groupId, group] of groups) {
        const suppliers = [...new Map(group.map(award => {
          const supplier = { name: plain(award.name, 400), id: text(award.orgNum) };
          return [`${supplier.id}|${supplier.name}`, supplier];
        })).values()];
        const amounts = new Set(group.map(award => amount(award.totValue)));
        const currencies = new Set(group.map(award => currency(award.currency)));
        const dates = new Set(group.map(award => date(award.awardedDateUtc)));
        const awardValue = amounts.size === 1 && currencies.size === 1 ? [...amounts][0] : null;
        const awardCurrency = currencies.size === 1 ? [...currencies][0] : '';
        items.push({ ...base, id: `pabliq:${id}:award:${encodeURIComponent(groupId)}`, title: plain(group[0].title, 700) || title,
          value: awardValue, currency: awardCurrency, valueMin: undefined, valueMax: undefined,
          valueScope: 'contract',
          valueText: (row.isFrameworkAgreement === true ? 'Angivet ramavtalsvärde; källan preciserar inte om det är ett tak eller en uppskattning. ' : '')
            + (suppliers.length > 1 ? 'Kontraktets/delområdets gemensamma värde för flera vinnare. Värdet är inte en enskild leverantörs ersättning eller omsättning.'
              : 'Tilldelat kontrakts-/delområdesvärde enligt Pabliq. Ingen faktisk omsättning eller garanterad ramavtalsvolym.'),
          awardedAt: dates.size === 1 ? [...dates][0] : undefined, suppliers,
          details: [...(base.details || []), { label: 'Kontrakt / delområde', value: groupId === '|' ? 'Ej angivet i feeden' : groupId.replace('|', ' / ') },
            ...(amounts.size > 1 || currencies.size > 1 ? [{ label: 'Beloppsanmärkning', value: 'Motstridiga eller separata belopp i samma delområdesgrupp. Inget summerat belopp visas.' }] : []),
          ],
        });
      }
    } else items.push(base);
  }
  const total = typeof data.totalHits === 'number' && Number.isFinite(data.totalHits) ? data.totalHits : data.results.length;
  const warnings = ['Pabliq visar endast kontots API-aktiverade bevakningar. Resultatet är inte ett bevis på full nationell täckning.'];
  if (total > data.results.length || data.results.length > MAX_ROWS) warnings.push('Feeden rapporterar fler träffar än de hämtade sidorna innehåller. Resultatet är ett begränsat urval; fler poster kan finnas.');
  warnings.push('Pabliqs CPV-lista saknar separat huvudkod i det dokumenterade schemat. Endast första kod inom 72 inkluderas, eller tydlig IT-tjänst i text när CPV helt saknas.');
  return { items, warnings, source: { id: 'pabliq', label: 'Pabliq · nationell bevakning', status: 'partial',
    message: `${items.length} svenska IT-poster i det mottagna svaret (${data.results.length} granskade). Endast kontots bevakningar; inte garanterad marknadstäckning.`,
    url: PABLIQ_DOCS, fetchedAt, count: items.length, inspected: Math.min(MAX_ROWS, data.results.length), license: 'Avtalsstyrd · Enterprise + dataplan', cadence: 'Enligt konto och feedkonfiguration',
  } };
}

export async function loadPabliq(options: PabliqOptions = {}): Promise<IntegrationBatch> {
  const config = options.config || await configuredPabliq();
  const now = options.now || new Date();
  const base = { id: 'pabliq', label: 'Pabliq · nationell bevakning', url: PABLIQ_DOCS, license: 'Avtalsstyrd · Enterprise + dataplan', cadence: 'Kräver API-aktiverade bevakningar' };
  if (!config.apiToken || !config.feedUrl) return { items: [], warnings: [], source: { ...base, status: 'requires-access',
    message: 'Adaptern är förberedd. Pabliq Enterprise + dataplan, API-token, godkänd server-IP och leverantörens feedadress krävs. Ingen Pabliq-data har hämtats.',
  } };
  try {
    const url = new URL(validatePabliqFeedUrl(config.feedUrl));
    if (/[\r\n]/.test(config.apiToken)) throw new DataSourceError('Pabliqs serverhemlighet har ett ogiltigt format.');
    const to = url.searchParams.get('to') || now.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const from = url.searchParams.get('from') || new Date(now.getTime() - PABLIQ_WINDOW_DAYS * 86400000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    if (!date(from) || !date(to) || !from.includes('T') || !to.includes('T') || !from.endsWith('Z') || !to.endsWith('Z') || Date.parse(from) >= Date.parse(to)) {
      throw new DataSourceError('Pabliqs from/to måste ange ett giltigt stigande datumintervall i UTC (ISO-datum med tid och Z).');
    }
    url.searchParams.set('from', from); url.searchParams.set('to', to);
    url.searchParams.set('includeFetched', 'true'); url.searchParams.set('isActive', 'false');
    url.searchParams.set('pageSize', String(PABLIQ_PAGE_SIZE));
    const rows: unknown[] = [];
    const pageSignatures = new Set<string>();
    let totalHits = 0;
    let pages = 0;
    for (let page = 1; page <= PABLIQ_MAX_PAGES; page++) {
      url.searchParams.set('pageNumber', String(page));
      const response = await (options.fetcher || fetch)(url.href, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { Accept: 'application/json', Authorization: `Bearer ${config.apiToken}`, 'User-Agent': 'Anbudskollen/1.0 (contracted procurement feed)' },
      });
      if (isRedirectStatus(response.status)) throw new DataSourceError(`Pabliq svarade med en omdirigering (HTTP ${response.status}). Ingen omdirigering har följts och API-nyckeln har inte skickats till en annan adress.`);
      if (!response.ok) throw new DataSourceError(`Pabliq svarade HTTP ${response.status}. Kontrollera avtal, API-token, server-IP och feedkonfiguration.`);
      const bytes = await limitedBytes(response.body, MAX_FEED_BYTES);
      const payload = record(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (!Array.isArray(payload.results) || typeof payload.totalHits !== 'number' || !Number.isSafeInteger(payload.totalHits) || payload.totalHits < 0) {
        throw new DataSourceError('Pabliq svarade med ogiltig results/totalHits. Hela hämtförsöket avvisades.');
      }
      if (payload.results.length > PABLIQ_PAGE_SIZE) throw new DataSourceError('Pabliq ignorerade den begärda sidstorleken. Hela hämtförsöket avvisades.');
      const signature = payload.results.map(item => text(record(item).pabliqProcurementId)).join('|');
      if (signature && pageSignatures.has(signature)) throw new DataSourceError('Pabliqs paginering upprepade samma sida. Hela hämtförsöket avvisades.');
      if (signature) pageSignatures.add(signature);
      pages++;
      rows.push(...payload.results);
      totalHits = Math.max(totalHits, payload.totalHits);
      if (rows.length >= totalHits || payload.results.length === 0) break;
    }
    const batch = normalizePabliqFeed({ results: rows, totalHits }, now);
    const window = `${from.slice(0, 10)}–${to.slice(0, 10)}`;
    batch.source.message += ` Datumfönster ${window}, ${pages} av högst ${PABLIQ_MAX_PAGES} sidor.`;
    batch.source.cadence = 'Datumstyrd återläsning · minst 15 minuter mellan försök';
    batch.warnings.push(`Pabliq återläser datumfönstret ${window} med includeFetched=true. Högst ${PABLIQ_MAX_PAGES} sidor à ${PABLIQ_PAGE_SIZE} poster hämtas. Äldre, fortfarande aktuella annonser kan saknas.`);
    if (pages === PABLIQ_MAX_PAGES && rows.length < totalHits) batch.warnings.push(`Pabliq rapporterar ${totalHits} träffar inom kontots urval; ${rows.length} har granskats. Sidgränsen har nåtts.`);
    return batch;
  } catch (error) {
    return { items: [], warnings: [sourceError('Pabliq', error)], source: { ...base, status: 'error', message: sourceError('Pabliq', error), lastAttemptAt: now.toISOString() } };
  }
}

/** NC-licensed source: registry information only, deliberately no data request. */
export async function loadOpenTender(): Promise<IntegrationBatch> {
  return { items: [], warnings: [], source: { id: 'opentender', label: 'OpenTender · svensk historik', status: 'requires-access', url: OPENTENDER_URL,
    message: 'Ingen import: Sverigeexporten anges som CC BY-NC-SA 4.0 (icke-kommersiell). Kommersiell användningsrätt måste klarläggas för affärsbeslutsportalen. Registerperiod: 2006–2024.',
    license: 'CC BY-NC-SA 4.0 · kommersiell användning inte medgiven i standardlicensen', cadence: 'Historisk export · uppdateras enligt OCP-registret halvårsvis',
  } };
}

export async function loadSecondarySources(): Promise<IntegrationBatch[]> {
  return Promise.all([loadLicitera(), loadPabliq(), loadOpenTender()]);
}
