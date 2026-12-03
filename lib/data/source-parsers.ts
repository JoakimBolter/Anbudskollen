import { unzipSync, strFromU8 } from 'fflate';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { MarketRecord } from './integration-types';

/** Parsers for public files/pages, with schema checks before an empty IT result is accepted. */
export type ParsedSource = { items: MarketRecord[]; inspected: number; sourceUpdatedAt?: string };
type XmlNode = Record<string, unknown>;
type Sheet = { name: string; rows: { number: number; cells: Record<string, string>; formats: Record<string, string> }[] };
type Workbook = { sheets: Sheet[]; date1904: boolean };
type HtmlCell = { text: string; html: string };
type HtmlRow = { cells: HtmlCell[]; heading: boolean };

export const PLANNING_URLS = {
  avropaFrameworks: 'https://www.avropa.se/om-avropa.se/psidata/',
  avropaCsv: 'https://www.avropa.se/giltigaramavtal/csv',
  avropaPlans: 'https://www.avropa.se/Upphandlingar/',
  avropaRss: 'https://www.avropa.se/dynamiska-sidor/upphandlingar-rss/',
  addaPlans: 'https://www.adda.se/upphandling-och-ramavtal/ramavtal-och-avtalskategorier/it-produkter-och-tjanster/',
  stockholmPlans: 'https://upphandling.stockholm/planerade-upphandlingar/',
  trafikverketPlans: 'https://bransch.trafikverket.se/for-dig-i-branschen/upphandling/Planerade-upphandlingar/',
} as const;

const array = (value: unknown): unknown[] => value == null ? [] : Array.isArray(value) ? value : [value];
const object = (value: unknown): XmlNode => value && typeof value === 'object' && !Array.isArray(value) ? value as XmlNode : {};
const string = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
export const foldSourceText = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const compact = (value: string) => value.replace(/\s+/g, ' ').trim();

function character(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 0x10ffff ? String.fromCodePoint(value) : '\uFFFD';
}
export function decodeSourceText(value: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    aring: 'å', auml: 'ä', ouml: 'ö', Aring: 'Å', Auml: 'Ä', Ouml: 'Ö', ndash: '–', mdash: '—', eacute: 'é' };
  return value.replace(/&#x([\da-f]+);/gi, (_, n) => character(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => character(Number(n)))
    .replace(/&([a-z]+);/gi, (whole, name: string) => named[name] ?? whole);
}
export function htmlSourceText(value: string): string {
  return compact(decodeSourceText(value.replace(/<(script|style|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' '))).replace(/\bchevron_right\b/g, '').trim();
}
export function publicLinks(html: string, base: string): { url: string; text: string }[] {
  return [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)].flatMap(match => {
    try {
      const url = new URL(decodeSourceText(match[1]), base);
      return url.protocol === 'https:' ? [{ url: url.toString(), text: htmlSourceText(match[2]) }] : [];
    } catch { return []; }
  });
}
function stableId(source: string, parts: string[]) {
  const text = parts.join('\u001f');
  let first = 2166136261, second = 5381;
  for (let i = 0; i < text.length; i++) {
    first = Math.imul(first ^ text.charCodeAt(i), 16777619);
    second = Math.imul(second, 33) ^ text.charCodeAt(i);
  }
  return `${source}:${(first >>> 0).toString(16).padStart(8, '0')}${(second >>> 0).toString(16).padStart(8, '0')}`;
}
function unique(items: MarketRecord[]) { return [...new Map(items.map(item => [item.id, item])).values()]; }
function details(values: Record<string, string | undefined>) {
  return Object.entries(values).filter((entry): entry is [string, string] => Boolean(entry[1]))
    .map(([label, value]) => ({ label, value }));
}

/** Only explicit service evidence is accepted when the publisher has no CPV. */
export function isItServiceText(value: string): boolean {
  const s = foldSourceText(value);
  if (/\b(?:skrivare|utskrift|av-utrustning|av-produkter|av-partner|kringutrustning|korkortssimulator|hardvara|ater(tag|vinning)\b.*it-produkter)/.test(s)) return false;
  const service = /\bit[\s-]*(?:konsult|drift|support|tjanst|sakerhet|analys)|\bsystemutveck|\bprogramvaruutveck|\bmjukvaruutveck|\binformationssaker|\bcybersaker|\bincidenthanter|\bdata\s*(?:engineering|science)|\bdatacenter.*(?:drift|tjanst)|\bmolntjanst|\bdigitaliseringstjanst|\bdigitiseringstjanst|saker digital kommunikation|\bsjunet\b|\bwebb\b.*(?:konsult|support|underhall)|\b(?:it-system|programvara|mjukvara|applikation)\b.*(?:vidareutveckling|support|underhall|konsult)|(?:vidareutveckling|support|underhall).*\b(?:it-system|programvara|applikation)\b/;
  return service.test(s);
}
function itEvidence(text: string, category?: string): MarketRecord['itEvidence'] {
  return { kind: category ? 'publisher-category' : 'text', text: category ? `${category}. Tjänsteinnehåll: ${text}` : `Tjänsteinnehåll i källans rubrik/beskrivning: ${text}` };
}

export function isoSourceDate(value: string, date1904 = false): string | undefined {
  const raw = value.trim();
  if (/^\d{5}(?:\.\d+)?$/.test(raw)) {
    const serial = Number(raw);
    if (serial < 20000 || serial > 100000) return undefined;
    const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    return new Date(epoch + Math.floor(serial) * 86400000).toISOString().slice(0, 10);
  }
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/);
  if (!match) return undefined;
  const expected = `${match[1]}-${match[2]}-${match[3]}`;
  const time = Date.parse(`${expected}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === expected ? expected : undefined;
}
function formattedSourceDate(value: string, format: string, date1904: boolean): { exact?: string; period?: string; label: string } {
  const date = isoSourceDate(value, date1904);
  if (!date) return { label: value, ...(/^\d{4}(?:-\d{2})?$/.test(value) ? { period: value } : {}) };
  // Excel stores a serial day even when the publisher only displays a month/year.
  // Respect that presentation precision instead of manufacturing "1 January".
  const tokens = format.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').toLowerCase();
  if (tokens.includes('y') && !tokens.includes('d')) {
    const period = date.slice(0, tokens.includes('m') ? 7 : 4);
    return { period, label: period };
  }
  return { exact: date, label: date };
}
function sourceDatePassed(date: { exact?: string; period?: string }, fetchedAt: string) {
  return date.exact ? date.exact < fetchedAt.slice(0, 10) : date.period ? date.period < fetchedAt.slice(0, date.period.length) : false;
}
function timeSourceDate(value: string): string | undefined {
  const time = value && Date.parse(value);
  return typeof time === 'number' && Number.isFinite(time) ? new Date(time).toISOString() : undefined;
}
function monthSourcePeriod(value: string): string | undefined {
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(value.trim())) return value.trim();
  const months = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
  const match = foldSourceText(value.trim()).match(/^([a-z]+)\s+(\d{4})$/);
  const index = match ? months.indexOf(match[1]) : -1;
  return match && index >= 0 ? `${match[2]}-${String(index + 1).padStart(2, '0')}` : undefined;
}

/** A range stays a range. A midpoint or upper bound is never presented as an exact estimate. */
export function parseSourceValue(text: string, multiplier = 1): Pick<MarketRecord, 'value' | 'valueMin' | 'valueMax' | 'valueText'> {
  const raw = compact(text), normalized = raw.replace(/[\u00a0\u202f ]/g, '').replace(/,/g, '.');
  const unit = /(?:mkr|msek|miljon)/i.test(normalized) ? 1000000 : multiplier;
  const numeric = normalized.replace(/(?:miljonerSEK|miljonerkr|MSEK|Mkr|SEK|kr)$/i, '');
  const range = numeric.match(/^(\d+(?:\.\d+)?)[–—-](\d+(?:\.\d+)?)$/);
  if (range && Number(range[1]) <= Number(range[2])) return { value: null, valueMin: Number(range[1]) * unit, valueMax: Number(range[2]) * unit, valueText: raw };
  if (/^\d+(?:\.\d+)?$/.test(numeric)) return { value: Number(numeric) * unit, valueText: raw };
  return { value: null, ...(raw ? { valueText: raw } : {}) };
}

export function parsePublicCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++; }
      else if (quoted || cell.length === 0) quoted = !quoted;
      else cell += c;
    } else if (c === ',' && !quoted) { row.push(cell.trim()); cell = ''; }
    else if ((c === '\r' || c === '\n') && !quoted) {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
      row = []; cell = '';
    } else cell += c;
  }
  if (quoted) throw new Error('CSV-filen har en oavslutad citerad cell.');
  row.push(cell.trim()); if (row.some(Boolean)) rows.push(row);
  if (rows.length > 30000) throw new Error('CSV-filen är större än den stödda importen.');
  return rows;
}

export function parseAvropaFrameworks(csv: string, fetchedAt: string): ParsedSource {
  const rows = parsePublicCsv(csv);
  const headerIndex = rows.findIndex(row => row.includes('Avtalsnummer') && row.includes('Ramavtalsområde'));
  if (headerIndex < 0) throw new Error('Avropas CSV saknar förväntade kolumnrubriker.');
  const headers = rows[headerIndex];
  const required = ['Avtalsnummer', 'Leverantör', 'Organisationsnummer', 'Ramavtalsområde', 'Delområde', 'Giltig från', 'Giltig till', 'Max förl. till'];
  if (required.some(column => !headers.includes(column))) throw new Error('Avropas CSV har ändrat schema.');
  const data = rows.slice(headerIndex + 1);
  if (!data.length) throw new Error('Avropas CSV innehåller ingen avtalsdata.');
  const groups = new Map<string, { record: MarketRecord; areas: Set<string> }>();
  for (const row of data) {
    if (row.length !== headers.length) throw new Error('En avtalsrad i Avropas CSV har fel antal kolumner.');
    const get = (column: string) => row[headers.indexOf(column)] || '';
    const area = get('Ramavtalsområde'), sub = get('Delområde');
    if (!isItServiceText(`${area} ${sub}`)) continue;
    const contract = get('Avtalsnummer'), supplier = get('Leverantör'), org = get('Organisationsnummer').replace(/\s|-/g, '');
    if (!contract || !supplier) throw new Error('En IT-avtalsrad saknar avtalsnummer eller leverantör.');
    const start = isoSourceDate(get('Giltig från')), end = isoSourceDate(get('Giltig till')), maxEnd = isoSourceDate(get('Max förl. till'));
    // One agreement can occur for several allocation methods in the CSV. Preserve these as scopes,
    // not as additional wins. Different actual validity periods are not collapsed.
    const key = [contract, org || supplier, start || '', end || '', maxEnd || ''].join('|');
    const hit = groups.get(key);
    if (hit) { hit.areas.add(sub || area); continue; }
    groups.set(key, { areas: new Set([sub || area]), record: {
      id: stableId('avropa-frameworks', [key]), sourceId: 'avropa-frameworks', sourceLabel: 'Avropa · ramavtal',
      sourceUrl: PLANNING_URLS.avropaFrameworks, documentUrl: PLANNING_URLS.avropaCsv,
      title: area, description: '', kind: 'framework', buyer: 'Kammarkollegiet – Statens inköpscentral', buyerId: '',
      cpv: [], itEvidence: itEvidence(sub || area, area), startsAt: start, endsAt: end, maxEndsAt: maxEnd,
      dateNote: 'Giltighet enligt Avropas ramavtalsfil. Avtalets slut är en bevakningssignal, inte en bekräftad ny upphandling.',
      value: null, currency: '', valueScope: 'unknown', suppliers: [{ name: supplier, id: /^\d{10}$/.test(org) ? org : '' }],
      procurementId: contract, fetchedAt,
      details: details({ 'Avtalsnummer': contract, 'Leverantör': supplier, 'Organisationsnummer': org,
        'Giltig från': get('Giltig från'), 'Giltig till': get('Giltig till'), 'Maximal förlängning till': get('Max förl. till') }),
    } });
  }
  const items = [...groups.values()].map(({ record, areas }) => ({ ...record,
    description: [...areas].join('; ') + '. Avrop inom ramavtalet riktas till ramavtalsleverantörerna. CSV-filen anger inga kontraktsvärden eller kundspecifika köp.',
    details: [...(record.details || []), { label: 'Delområden och avropsmetoder', value: [...areas].join('; ') }],
  }));
  return { items, inspected: data.length, sourceUpdatedAt: rows[0]?.[0]?.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0] };
}

function parseXml(xml: string): XmlNode {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('XML med DTD eller egna entiteter importeras inte.');
  if (XMLValidator.validate(xml) !== true) throw new Error('Källan innehåller ogiltig XML.');
  return new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true,
    parseTagValue: false, parseAttributeValue: false, trimValues: false }).parse(xml) as XmlNode;
}
function xmlText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(xmlText).join('');
  const node = object(value);
  if ('t' in node) return xmlText(node.t);
  if ('r' in node) return xmlText(node.r);
  return string(node['#text']);
}
export function readPublicXlsx(bytes: Uint8Array): Workbook {
  let inflated = 0;
  const files = unzipSync(bytes, { filter(entry) {
    const selected = /^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/sheet\d+\.xml)$/.test(entry.name);
    if (selected) {
      inflated += entry.originalSize;
      if (entry.originalSize > 15 * 1024 * 1024 || inflated > 30 * 1024 * 1024) throw new Error('Excel-filen överskrider importens storleksgräns.');
    }
    return selected;
  } });
  if (!files['xl/workbook.xml']) throw new Error('Svaret är inte en giltig XLSX-arbetsbok.');
  const workbook = object(parseXml(strFromU8(files['xl/workbook.xml'])).workbook);
  const shared = files['xl/sharedStrings.xml'] ? object(parseXml(strFromU8(files['xl/sharedStrings.xml'])).sst) : {};
  const strings = array(shared.si).map(xmlText);
  const styles = files['xl/styles.xml'] ? object(parseXml(strFromU8(files['xl/styles.xml'])).styleSheet) : {};
  const formats = new Map<string, string>([['14', 'm/d/yy'], ['15', 'd-mmm-yy'], ['16', 'd-mmm'], ['17', 'mmm-yy'], ['22', 'm/d/yy h:mm']]);
  for (const value of array(object(styles.numFmts).numFmt)) {
    const format = object(value); formats.set(string(format['@_numFmtId']), string(format['@_formatCode']));
  }
  const cellStyles = array(object(styles.cellXfs).xf).map(value => formats.get(string(object(value)['@_numFmtId'])) || '');
  const relationships = files['xl/_rels/workbook.xml.rels'] ? object(parseXml(strFromU8(files['xl/_rels/workbook.xml.rels'])).Relationships) : {};
  const targets = new Map(array(relationships.Relationship).map(value => {
    const rel = object(value), raw = string(rel['@_Target']);
    return [string(rel['@_Id']), raw.startsWith('/') ? raw.slice(1) : `xl/${raw.replace(/^\.\//, '')}`];
  }));
  const metadata = array(object(workbook.sheets).sheet);
  const sheets: Sheet[] = [];
  for (const value of metadata) {
    const meta = object(value), target = targets.get(string(meta['@_id']));
    if (!target || !files[target]) continue;
    const worksheet = object(parseXml(strFromU8(files[target])).worksheet);
    const rows = array(object(worksheet.sheetData).row).map(value => {
      const row = object(value), cells: Record<string, string> = {}, formats: Record<string, string> = {};
      for (const value of array(row.c)) {
        const cell = object(value), column = string(cell['@_r']).replace(/\d+/g, '');
        if (!/^[A-Z]{1,3}$/.test(column)) continue;
        const type = string(cell['@_t']);
        const raw = type === 'inlineStr' ? xmlText(cell.is) : type === 's' ? strings[Number(string(cell.v))] : string(cell.v);
        if (typeof raw === 'string' && raw.trim()) {
          cells[column] = compact(raw);
          formats[column] = cellStyles[Number(string(cell['@_s'])) || 0] || '';
        }
      }
      return { number: Number(row['@_r']) || 0, cells, formats };
    }).filter(row => Object.keys(row.cells).length);
    if (rows.length > 20000) throw new Error('Excel-bladet har fler rader än importen stödjer.');
    sheets.push({ name: string(meta['@_name']), rows });
  }
  if (!sheets.length) throw new Error('Excel-filen saknar läsbara kalkylblad.');
  const origin = string(object(workbook.workbookPr)['@_date1904']);
  return { sheets, date1904: origin === '1' || origin === 'true' };
}

function tableRows(html: string): HtmlRow[][] {
  return [...html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)].map(table =>
    [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row => ({
      heading: /<th\b/i.test(row[1]),
      cells: [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell => ({ html: cell[1], text: htmlSourceText(cell[1]) })),
    })),
  );
}
function htmlTable(html: string, requiredHeaders: string[]): { headers: string[]; rows: HtmlRow[] } {
  for (const table of tableRows(html)) {
    const headerIndex = table.findIndex(row => requiredHeaders.every(header => row.cells.some(cell => foldSourceText(cell.text) === foldSourceText(header))));
    if (headerIndex >= 0) return { headers: table[headerIndex].cells.map(cell => cell.text), rows: table.slice(headerIndex + 1).filter(row => !row.heading && row.cells.length > 1) };
  }
  throw new Error('Den publika tabellen saknas eller har ändrat kolumnrubriker.');
}
export function parseAvropaPlans(html: string, rss: string | undefined, fetchedAt: string): ParsedSource {
  const table = htmlTable(html, ['Ramavtalsområde', 'Fas', 'Annonseringsperiod', 'Tilldelningsbeslut', 'Avtalsstart']);
  if (!table.rows.length) throw new Error('Avropas upphandlingstabell innehåller inga poster.');
  const feed = rss ? object(object(parseXml(rss).rss).channel) : {};
  const news = new Map(array(feed.item).map(value => {
    const item = object(value);
    return [string(item.link).toLowerCase().replace(/\/$/, ''), item];
  }));
  const items: MarketRecord[] = [];
  for (const row of table.rows) {
    const get = (name: string) => row.cells[table.headers.indexOf(name)]?.text || '';
    const title = get('Ramavtalsområde'), phase = get('Fas');
    if (/avbrut|utgatt|avslut|invantar avtalsstart|tilldelad/.test(foldSourceText(phase))) continue;
    const url = publicLinks(row.cells[0].html, PLANNING_URLS.avropaPlans).find(link => new URL(link.url).hostname === 'www.avropa.se')?.url;
    if (!url) continue;
    const entry = news.get(url.toLowerCase().replace(/\/$/, ''));
    const description = entry ? htmlSourceText(string(entry.description)) : '';
    if (!isItServiceText(title) && !isItServiceText(description)) continue;
    const evidence = isItServiceText(title) ? title : (description.match(/[^.!?]+[.!?]?/g) || []).filter(isItServiceText).join(' ').trim();
    const mixedStaffing = /bemanning/i.test(title) && /kontorstjanster/.test(foldSourceText(description));
    const scopeNote = mixedStaffing ? 'Blandad omfattning: bevakningen gäller den uttryckligen nämnda IT-delen. Planen berör även kontorstjänster; slutlig uppdelning behöver kontrolleras i den kommande annonsen.' : '';
    // No invented day for a source month such as "September 2027".
    const announcement = get('Annonseringsperiod'), award = get('Tilldelningsbeslut'), start = get('Avtalsstart');
    items.push({ id: stableId('avropa-plans', [url]), sourceId: 'avropa-plans', sourceLabel: 'Avropa · upphandlingsplan', sourceUrl: url,
      title, description: [description, `Källans fas: ${phase}.`].filter(Boolean).join(' '), scopeNote: scopeNote || undefined,
      kind: /\brfi\b|extern remiss/i.test(title) ? 'dialogue' : 'planned', buyer: 'Kammarkollegiet – Statens inköpscentral', buyerId: '',
      cpv: [], itEvidence: itEvidence(evidence), publishedAt: entry ? timeSourceDate(string(entry.pubDate)) : undefined,
      plannedAt: isoSourceDate(announcement), startsAt: isoSourceDate(start), plannedPeriod: monthSourcePeriod(announcement), startsPeriod: monthSourcePeriod(start),
      value: null, currency: '', valueScope: 'unknown',
      dateNote: [`Fas: ${phase}`, announcement && `Planerad annonseringsperiod: ${announcement}`, award && `Planerat tilldelningsbeslut: ${award}`, start && `Planerad avtalsstart: ${start}`, 'Sista anbudsdag är inte angiven i denna lista.'].filter(Boolean).join(' · '),
      details: details({ 'Fas': phase, 'IT-del enligt källan': mixedStaffing ? evidence : undefined, 'Omfattning': scopeNote,
        'Planerad annonseringsperiod': announcement, 'Planerat tilldelningsbeslut': award, 'Planerad avtalsstart': start,
        'RSS publicerad': entry ? string(entry.pubDate) : undefined, 'RSS uppdaterad': entry ? string(entry.updated) : undefined }), fetchedAt,
    });
  }
  const updated = [...news.values()].map(item => timeSourceDate(string(item.updated))).filter((date): date is string => Boolean(date)).sort().at(-1);
  return { items: unique(items), inspected: table.rows.length, sourceUpdatedAt: updated };
}

export function parseAddaPlans(html: string, fetchedAt: string): ParsedSource {
  const table = htmlTable(html, ['Upphandling', 'Status', 'Sista datum för anbud', 'Planerad avtalsstart']);
  if (!table.rows.length) throw new Error('Addas IT-tabell innehåller inga poster.');
  const items: MarketRecord[] = [];
  for (const row of table.rows) {
    const get = (name: string) => row.cells[table.headers.indexOf(name)]?.text.replace(/^[-–]$/, '') || '';
    const title = get('Upphandling'), phase = get('Status');
    if (!isItServiceText(title) || /avbruten|tilldelad/.test(foldSourceText(phase))) continue;
    const url = publicLinks(row.cells[0].html, PLANNING_URLS.addaPlans).find(link => new URL(link.url).hostname === 'www.adda.se')?.url;
    if (!url) continue;
    const activeDis = /aktivt dis/i.test(phase), advertised = /annonserad/i.test(phase);
    const deadline = activeDis || advertised ? isoSourceDate(get('Sista datum för anbud')) : undefined;
    if (deadline && deadline < fetchedAt.slice(0, 10)) continue;
    const start = get('Planerad avtalsstart');
    items.push({ id: stableId('adda-plans', [url]), sourceId: 'adda-plans', sourceLabel: 'Adda · IT-upphandlingar', sourceUrl: url,
      title, kind: activeDis ? 'qualification' : 'planned', buyer: 'Adda Inköpscentral', buyerId: '', cpv: [],
      itEvidence: itEvidence(title, 'Addas kategori IT-produkter och tjänster'),
      description: `Källans status: ${phase}. ${activeDis ? 'Aktivt dynamiskt inköpssystem. Kvalificering krävs innan leverantören bjuds in till de enskilda köpen.' : 'Planerings-/statusuppgift. Kontrollera originalannonsen innan anbudsarbete påbörjas.'}`,
      startsAt: isoSourceDate(start), deadline, value: null, currency: '', valueScope: 'unknown',
      dateNote: `Källans status: ${phase}. ${start ? `Tabellens planerade avtalsstart: ${start}. ` : ''}Datum kommer från Addas kategoritabell; kontrollera gällande datum i originalannonsen.`,
      details: details({ 'Status': phase, 'Tabellens sista datum för anbud': get('Sista datum för anbud'), 'Tabellens planerade avtalsstart': start }), fetchedAt,
    });
  }
  return { items: unique(items), inspected: table.rows.length };
}

function findSheet(workbook: Workbook, required: string[]) {
  for (const sheet of workbook.sheets) {
    const index = sheet.rows.findIndex(row => required.every(header => Object.values(row.cells).some(value => foldSourceText(value) === foldSourceText(header))));
    if (index >= 0) {
      const header = sheet.rows[index];
      const columns = new Map(Object.entries(header.cells).map(([column, name]) => [foldSourceText(name), column]));
      return { sheet, header, rows: sheet.rows.slice(index + 1),
        get: (row: Sheet['rows'][number], name: string) => row.cells[columns.get(foldSourceText(name)) || ''] || '',
        format: (row: Sheet['rows'][number], name: string) => row.formats[columns.get(foldSourceText(name)) || ''] || '',
      };
    }
  }
  throw new Error('Planfilen saknar förväntade rubriker; importen behöver anpassas till källans schema.');
}

export function parseStockholmPlans(bytes: Uint8Array, documentUrl: string, fetchedAt: string): ParsedSource {
  const workbook = readPublicXlsx(bytes);
  const table = findSheet(workbook, ['Inköpskategori', 'Beskrivning', 'Planerad start av upphandlingen', 'Avtalsstart', 'Uppskattat värde kr', 'Ansvarig Organisation']);
  // The document's scope comes from its own heading, never its filename or fetch
  // date. It must not make a specifically dated row match every year in the plan.
  const planPeriods = [...new Set(table.sheet.rows.filter(row => row.number < table.header.number).flatMap(row =>
    Object.values(row.cells).flatMap(text => {
      const match = foldSourceText(text).match(/\bplanerade\s+upphandlingar\s*:?\s*(20\d{2})(?:\s*[-–—]\s*(20\d{2}))?\b/);
      if (!match) return [];
      if (match[2] && Number(match[2]) < Number(match[1])) throw new Error('Stockholms planrubrik har en ogiltig årsperiod.');
      return [match[2] && match[2] !== match[1] ? `${match[1]}–${match[2]}` : match[1]];
    })))];
  if (planPeriods.length > 1) throw new Error('Stockholms planfil anger flera olika övergripande planperioder.');
  const planPeriod = planPeriods[0];
  const rows = table.rows.filter(row => table.get(row, 'Beskrivning'));
  if (!rows.length) throw new Error('Stockholms planfil innehåller inga upphandlingsrader.');
  const items: MarketRecord[] = [];
  for (const row of rows) {
    const get = (key: string) => table.get(row, key), title = get('Beskrivning'), category = get('Inköpskategori');
    if (!isItServiceText(title)) continue;
    const organization = get('Ansvarig Organisation');
    const announcement = formattedSourceDate(get('Planerad start av upphandlingen'), table.format(row, 'Planerad start av upphandlingen'), workbook.date1904);
    const start = formattedSourceDate(get('Avtalsstart'), table.format(row, 'Avtalsstart'), workbook.date1904);
    const value = parseSourceValue(get('Uppskattat värde kr'));
    const sourcePeriod = !announcement.label && !start.label ? planPeriod : undefined;
    const mixedSoftware = /\blicens/.test(foldSourceText(title)) && /\b(?:support|underhall|uppgradering)/.test(foldSourceText(title));
    // The file has no procurement ID. Published periods distinguish annual rows;
    // row order, contact details, amounts and document URL are not identities.
    items.push({ id: stableId('stockholm-plans', [organization, title, announcement.label, start.label, sourcePeriod || '']), sourceId: 'stockholm-plans', sourceLabel: 'Stockholms stad · IT-plan',
      sourceUrl: PLANNING_URLS.stockholmPlans, documentUrl, title, kind: 'planned',
      buyer: organization ? `${organization}, Stockholms stad` : 'Stockholms stad (ansvarig organisation saknas)', buyerId: '',
      cpv: [], itEvidence: itEvidence(title, category), plannedAt: announcement.exact, startsAt: start.exact,
      plannedPeriod: announcement.period, startsPeriod: start.period, sourcePeriod, ...value,
      currency: value.value !== null || value.valueMin !== undefined ? 'SEK' : '', valueScope: value.value !== null || value.valueMin !== undefined ? 'estimated' : 'unknown',
      description: `${category}. Planerad upphandling enligt stadens inköpsplan. ${organization ? `Ansvarig organisation: ${organization}. ` : ''}Tidpunkter och omfattning kan ändras.`,
      scopeNote: [
        'Uppskattat värde gäller hela planposten, inte garanterad omsättning eller en enskild leverantörs andel.',
        mixedSoftware ? 'Blandad leverans av programvara/licenser och tillhörande tjänster. Någon separat konsultandel eller tjänsteandel anges inte i källan.' : '',
        organization ? `Planposten avser ${organization}. Köparhistorik behöver matchas mot den ansvariga organisationen; planfilen anger inget verifierat organisationsnummer.` : '',
      ].filter(Boolean).join(' '),
      dateNote: 'Planerad start av upphandlingsarbetet och planerad avtalsstart. Detta är inte en annons eller en fastställd sista anbudsdag.'
        + (sourceDatePassed(announcement, fetchedAt) ? ' Källans planerade start har passerat; kontrollera aktuell status hos beställaren.' : ''),
      location: 'Stockholm', fetchedAt,
      details: details({ 'Planens omfattning': planPeriod, 'Inköpskategori': category, 'Ansvarig organisation': organization,
        'Planerad start av upphandlingen': announcement.label, 'Planerad avtalsstart': start.label,
        'Uppskattat värde (kr)': get('Uppskattat värde kr'), 'Kontakt enligt planfilen': get('Ansvarig upphandlare'), 'Källrad': `${table.sheet.name}, rad ${row.number}` }),
    });
  }
  return { items: unique(items), inspected: rows.length };
}

export function parseTrafikverketPlans(bytes: Uint8Array, documentUrl: string, fetchedAt: string): ParsedSource {
  const workbook = readPublicXlsx(bytes);
  const table = findSheet(workbook, ['JournalID', 'Benämning upphandling', 'Beskrivning upphandling', 'CPV kod', 'Planerad annonseringsstart', 'Planerad sista anbudsdag', 'Planerad avtalsstart']);
  const rows = table.rows.filter(row => table.get(row, 'JournalID') && table.get(row, 'Benämning upphandling'));
  if (!rows.length) throw new Error('Trafikverkets planfil innehåller inga upphandlingsrader.');
  const items: MarketRecord[] = [];
  for (const row of rows) {
    const get = (key: string) => table.get(row, key), title = get('Benämning upphandling'), description = get('Beskrivning upphandling');
    const cpv = [...new Set((get('CPV kod').match(/\b\d{8}(?:-\d)?\b/g) || []).map(code => code.slice(0, 8)))];
    const itCpv = cpv.filter(code => code.startsWith('72'));
    // Explicit non-IT classifications are not overridden by a generic mention of a "system".
    if (!itCpv.length && (cpv.length || !isItServiceText(title + ' ' + description))) continue;
    if (/utgatt|avbrut/i.test(foldSourceText(get('Information')))) continue;
    const planned = formattedSourceDate(get('Planerad annonseringsstart'), table.format(row, 'Planerad annonseringsstart'), workbook.date1904);
    const plannedDeadline = formattedSourceDate(get('Planerad sista anbudsdag'), table.format(row, 'Planerad sista anbudsdag'), workbook.date1904);
    const start = formattedSourceDate(get('Planerad avtalsstart'), table.format(row, 'Planerad avtalsstart'), workbook.date1904);
    const value = parseSourceValue(get('Bedömd kostnad, miljoner SEK'), 1000000);
    const certainty = get('Status på uppgifter, planering'), journal = get('JournalID');
    const mixedScope = itCpv.length > 0 && cpv.some(code => !code.startsWith('72'));
    const scopeNote = mixedScope ? 'Blandad omfattning: IT-tjänster ingår tillsammans med andra konsultområden. Kostnadsuppgiften gäller hela planposten; ett separat värde för IT-delen saknas.' : '';
    items.push({ id: stableId('trafikverket-plans', [journal]), sourceId: 'trafikverket-plans', sourceLabel: 'Trafikverket · inköpsplan',
      sourceUrl: PLANNING_URLS.trafikverketPlans, documentUrl, title, description, scopeNote: scopeNote || undefined, kind: 'planned', buyer: 'Trafikverket', buyerId: '', cpv,
      itEvidence: itCpv.length ? { kind: 'cpv', text: `Kolumnen ”CPV kod” innehåller ${itCpv.join(', ')}. Källan markerar ingen huvudkod; listans ursprungliga ordning är bevarad.${mixedScope ? ' Blandad omfattning med andra konsultområden.' : ''}` } : itEvidence(title),
      plannedAt: planned.exact, startsAt: start.exact, plannedPeriod: planned.period, startsPeriod: start.period, ...value,
      ...(mixedScope && value.valueText ? { valueText: `${value.valueText} · hela planposten` } : {}),
      currency: value.value !== null || value.valueMin !== undefined ? 'SEK' : '',
      valueScope: value.value !== null || value.valueMin !== undefined ? 'estimated' : 'unknown', procurementId: journal,
      dateNote: `Preliminär inköpsplan. Planeringens säkerhet: ${certainty || 'ej angiven'}. ${planned.label ? `Planerad annonsering: ${planned.label}. ` : ''}${plannedDeadline.label ? `Planerad sista anbudsdag${plannedDeadline.period ? ' (angiven som period)' : ''}: ${plannedDeadline.label}. ` : ''}${start.label ? `Planerad avtalsstart: ${start.label}. ` : ''}`
        + (/\bDIS\b|dynamiskt inkopssystem/i.test(foldSourceText(get('Upphandlingstyp/Avtalstyp'))) ? 'Planerat DIS innebär inte att kvalificeringen har öppnat. ' : '')
        + (sourceDatePassed(planned, fetchedAt) ? 'Källans planerade annonsering har passerat; kontrollera aktuell status hos beställaren.' : ''),
      location: get('Geografiskt område'), fetchedAt,
      details: details({ 'JournalID': journal, 'Upphandlingsområde': get('Upphandlingsområde'), 'Upphandlingstyp/Avtalstyp': get('Upphandlingstyp/Avtalstyp'),
        'Inköpskategori': get('Inköpskategori'), 'CPV enligt källan': get('CPV kod'), 'CPV-kolumnens innebörd': 'Källrubrik: CPV kod. Ingen huvudkod är uttryckligen markerad.',
        'Omfattning': scopeNote, 'Värdets omfattning': mixedScope ? 'Hela planposten. Separat uppskattat värde för IT-delen saknas.' : undefined,
        'Planerad annonseringsstart': planned.label, 'Planerad sista anbudsdag': plannedDeadline.label, 'Planerad avtalsstart': start.label,
        'Planeringens säkerhet': certainty, 'Bedömd kostnad, miljoner SEK': get('Bedömd kostnad, miljoner SEK'),
        'Bedömd kontraktstid, år': get('Bedömd Kontraktstid, år'), 'Information': get('Information'), 'Kontaktperson enligt planfilen': get('Kontaktperson'),
        'Källrad': `${table.sheet.name}, rad ${row.number}` }),
    });
  }
  const heading = table.sheet.rows.filter(row => row.number < table.header.number).map(row => Object.values(row.cells).join(' ')).join(' ');
  return { items: unique(items), inspected: rows.length, sourceUpdatedAt: heading.match(/Uppdateringsdatum[^\d]*(\d{4}-\d{2}-\d{2})/i)?.[1] };
}
