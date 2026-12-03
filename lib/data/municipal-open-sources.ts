import type { MarketRecord } from './integration-types';
import { decodeSourceText, foldSourceText, htmlSourceText, isoSourceDate, publicLinks } from './source-parsers';
import {
  fetchMunicipalText, municipalBatch, municipalItEvidence, municipalRecord,
  type MunicipalAdapter, type MunicipalMeta, type MunicipalParsed,
} from './municipal-core';

type PublicMunicipality = { id: string; name: string; buyerId?: string; officialUrl: string; url: string; phase: 'open' | 'planned'; provider: 'eavrop' | 'tendsign' };
type Cell = { html: string; text: string };
type Row = { html: string; cells: Cell[] };

// These routes are links observed on the municipality's own procurement page.
// No generated organisation path, private API, cookie or authenticated session is used.
export const OPEN_MUNICIPAL_CONFIGS: PublicMunicipality[] = [
  { id: 'lidingo', name: 'Lidingö stad', buyerId: '2120000191', officialUrl: 'https://lidingo.se/naringsliv-arbete/upphandling/', url: 'https://www.e-avrop.com/Lidingostad/e-Upphandling/Default.aspx', phase: 'open', provider: 'eavrop' },
  { id: 'vaxholm', name: 'Vaxholms stad', buyerId: '2120002908', officialUrl: 'https://www.vaxholm.se/naringsliv--arbete/upphandling-och-inkop/upphandling', url: 'https://www.e-avrop.com/vaxholm/e-Upphandling/Default.aspx', phase: 'open', provider: 'eavrop' },
  { id: 'huddinge', name: 'Huddinge kommun', buyerId: '2120000068', officialUrl: 'https://www.huddinge.se/upphandlingar', url: 'https://www.e-avrop.com/huddinge/e-Upphandling/Default.aspx', phase: 'open', provider: 'eavrop' },
  { id: 'ekero', name: 'Ekerö kommun', buyerId: '2120000050', officialUrl: 'https://www.ekero.se/jobb-foretagande/upphandling-och-inkop', url: 'https://www.e-avrop.com/ekero/e-Upphandling/Default.aspx', phase: 'open', provider: 'eavrop' },
  { id: 'ekero', name: 'Ekerö kommun', buyerId: '2120000050', officialUrl: 'https://www.ekero.se/jobb-foretagande/upphandling-och-inkop', url: 'https://www.e-avrop.com/ekero/e-Upphandling/planedComing.aspx', phase: 'planned', provider: 'eavrop' },
  { id: 'sigtuna', name: 'Sigtuna kommun', buyerId: '2120000225', officialUrl: 'https://www.sigtuna.se/foretag-och-foreningar/upphandling-och-inkop.html', url: 'https://www.e-avrop.com/sigtuna/e-Upphandling/Default.aspx', phase: 'open', provider: 'eavrop' },
  { id: 'sigtuna', name: 'Sigtuna kommun', buyerId: '2120000225', officialUrl: 'https://www.sigtuna.se/foretag-och-foreningar/upphandling-och-inkop.html', url: 'https://www.e-avrop.com/sigtuna/e-Upphandling/planedComing.aspx', phase: 'planned', provider: 'eavrop' },
  { id: 'taby', name: 'Täby kommun', buyerId: '2120000118', officialUrl: 'https://www.taby.se/naringsliv-och-arbete/etablera-utveckla-och-upphandla/inkop-och-upphandling/aktuella-och-planerade-upphandlingar', url: 'https://www.e-avrop.com/taby/e-Upphandling/Default.aspx', phase: 'open', provider: 'eavrop' },
  { id: 'norrtalje', name: 'Norrtälje kommun', buyerId: '2120000217', officialUrl: 'https://www.norrtalje.se/info/jobb-och-foretag/upphandling-och-inkop/', url: 'https://www.e-avrop.com/portaler/norrtaljeportalen/e-Upphandling/Default.aspx', phase: 'open', provider: 'eavrop' },
  { id: 'sundbyberg', name: 'Sundbybergs stad', buyerId: '2120000175', officialUrl: 'https://www.sundbyberg.se/jobb-och-foretagande/upphandling-och-inkop/upphandlingar', url: 'https://tendsign.com/public/list_public_publications.aspx?FromPublic=true&OrganizationID=100007163', phase: 'open', provider: 'tendsign' },
];

function metaFor(config: PublicMunicipality): MunicipalMeta {
  return { id: `municipal-${config.id}-${config.phase}`, municipalityId: config.id, municipalityName: config.name,
    phase: config.phase, label: `${config.name} · ${config.phase === 'planned' ? 'planerade' : 'pågående'} · ${config.provider === 'eavrop' ? 'e-Avrop' : 'TendSign'}`, url: config.url };
}
function attribute(tag: string, name: string): string {
  return decodeSourceText(tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i'))?.[1] || '');
}

/** Preserve nested plan descriptions without treating their inner tables as new rows. */
function publicTable(html: string, tableId: string): Row[] {
  const opening = [...html.matchAll(/<table\b[^>]*>/gi)].find(match => attribute(match[0], 'id') === tableId);
  if (!opening || opening.index === undefined) throw new Error('Den publika annonslistan saknar förväntad tabell. Inga tomma resultat kan verifieras.');
  const content = html.slice(opening.index);
  let depth = 0, rowStart = -1, cellStart = -1;
  const rows: Row[] = []; let cells: Cell[] = [];
  for (const token of content.matchAll(/<\/?(?:table|tr|td|th)\b[^>]*>/gi)) {
    const tag = token[0].toLowerCase(), index = token.index!;
    if (/^<table\b/.test(tag)) { depth++; continue; }
    if (/^<\/table\b/.test(tag)) { depth--; if (depth === 0) return rows; continue; }
    if (depth !== 1) continue;
    if (/^<tr\b/.test(tag)) { rowStart = index + tag.length; cells = []; }
    else if (/^<\/tr\b/.test(tag) && rowStart >= 0) {
      rows.push({ html: content.slice(rowStart, index), cells }); rowStart = -1;
    } else if (/^<t[dh]\b/.test(tag)) cellStart = index + tag.length;
    else if (/^<\/t[dh]\b/.test(tag) && cellStart >= 0) {
      const cell = content.slice(cellStart, index); cells.push({ html: cell, text: htmlSourceText(cell) }); cellStart = -1;
    }
  }
  throw new Error('Den publika annonslistans tabell är ofullständig.');
}
function cpvCodes(text: string): string[] { return [...new Set(text.match(/\b\d{8}(?=[\s:;,-]|$)/g) || [])]; }
function exactDate(text: string) { return isoSourceDate(text.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0] || ''); }
function localDay(fetchedAt: string) { return new Date(fetchedAt).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' }); }
export function municipalPlanPeriod(text: string): string | undefined {
  const value = foldSourceText(text).trim();
  const quarter = value.match(/(?:kvartal|quarter)\s*([1-4])\s*(\d{4})/) || value.match(/q([1-4])\s*(\d{4})/);
  if (quarter) return `${quarter[2]}-Q${quarter[1]}`;
  const reverse = value.match(/^(\d{4})\s*q([1-4])$/);
  if (reverse) return `${reverse[1]}-Q${reverse[2]}`;
  return /^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/.test(value) ? value : undefined;
}
export function municipalPlanPassed(period: string | undefined, exact: string | undefined, fetchedAt: string): boolean {
  const day = localDay(fetchedAt);
  if (exact) return exact < day;
  if (!period) return false;
  const quarter = period.match(/^(\d{4})-Q([1-4])$/);
  if (quarter) return `${quarter[1]}-${quarter[2]}` < `${day.slice(0, 4)}-${Math.ceil(Number(day.slice(5, 7)) / 3)}`;
  return period < day.slice(0, period.length);
}
function evidenceFor(title: string, description: string, cpv: string[]) {
  // When CPV is supplied, non-IT classifications must not be overridden by vague wording.
  return cpv.length && !cpv.some(code => code.startsWith('72')) ? null : municipalItEvidence(`${title}${description ? `. ${description}` : ''}`, cpv);
}
function recordLinks(config: PublicMunicipality, original: string) {
  return [{ label: 'Originalunderlag hos kommunens annonsleverantör', url: original }, { label: 'Kommunens inköpssida', url: config.officialUrl }];
}
function buyerIdentity(config: PublicMunicipality, buyer: string) {
  const normalized = foldSourceText(buyer).replace(/\b(?:stad|stads|kommun|kommuns)\b/g, '').replace(/\s+/g, '').trim();
  const expected = foldSourceText(config.name).replace(/\b(?:stad|stads|kommun|kommuns)\b/g, '').replace(/\s+/g, '').trim();
  return normalized === expected ? config.buyerId || '' : '';
}

export function parseEAvropMunicipal(html: string, config: PublicMunicipality, fetchedAt: string): MunicipalParsed {
  const rows = publicTable(html, 'mainContent_tenderGridView');
  const header = rows.find(row => row.cells.some(cell => /^(?:rubrik|title)$/i.test(foldSourceText(cell.text))));
  if (!header) throw new Error('e-Avrops kolumnrubriker kunde inte verifieras.');
  const headings = header.cells.map(cell => foldSourceText(cell.text));
  const titleIndex = headings.findIndex(value => /^(?:rubrik|title)$/.test(value));
  const cpvIndex = headings.findIndex(value => /^(?:cpv-kod|cpv|omrade|area)$/.test(value));
  const publishedIndex = headings.findIndex(value => /^(?:publicerad|published)$/.test(value));
  const buyerIndex = headings.findIndex(value => /^(?:organisation|organization)$/.test(value));
  const dateIndex = headings.findIndex(value => config.phase === 'planned' ? /^(?:planerad|planned)$/.test(value) : /anbud|ansokning|tender|deadline/i.test(value));
  if (titleIndex < 0 || cpvIndex < 0 || dateIndex < 0 || config.phase === 'open' && publishedIndex < 0) throw new Error('e-Avrops kolumner har ändrats.');
  const meta = metaFor(config), items: MarketRecord[] = [];
  let inspected = 0;
  for (const row of rows.slice(rows.indexOf(header) + 1)) {
    if (row.cells.length !== headings.length) continue; // Pager and empty-row notices are not procurements.
    if (row.cells.every(cell => !cell.text)) continue; // e-Avrop renders an empty footer with one cell per column.
    const titleCell = row.cells[titleIndex];
    const title = config.phase === 'planned'
      ? htmlSourceText(titleCell.html.match(/<span\b[^>]*class\s*=\s*["'][^"']*\blink\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i)?.[1] || '')
      : publicLinks(titleCell.html, config.url)[0]?.text || '';
    if (!title) throw new Error('En e-Avrop-post saknar identifierbar rubrik/originallänk.');
    inspected++;
    const cpv = cpvCodes(row.cells[cpvIndex].text);
    const description = config.phase === 'planned' ? htmlSourceText(titleCell.html.match(/class\s*=\s*["']dialogueBody["'][^>]*>[\s\S]*?<td\b[^>]*>([\s\S]*?)<\/td>/i)?.[1] || '') : '';
    const itEvidence = evidenceFor(title, description, cpv);
    if (!itEvidence) continue;
    const original = config.phase === 'planned' ? config.url : publicLinks(titleCell.html, config.url).find(link => new URL(link.url).hostname === 'www.e-avrop.com')?.url;
    if (!original) throw new Error('e-Avrop-posten saknar en verifierad originallänk.');
    const dateText = row.cells[dateIndex].text;
    const date = exactDate(dateText);
    if (config.phase === 'open' && date && date < localDay(fetchedAt)) continue;
    const plannedPeriod = config.phase === 'planned' ? municipalPlanPeriod(dateText) : undefined;
    const mixed = cpv.some(code => !code.startsWith('72'));
    const buyer = buyerIndex >= 0 ? row.cells[buyerIndex].text : config.name;
    const kind = config.phase === 'planned' ? 'planned' : /\brfi\b|request for information|marknadsdialog|extern remiss/i.test(`${original} ${title}`) ? 'dialogue'
      : /\bdis\b|dynamisk[ta]? inkopssystem|\blov\b|auktorisationssystem/i.test(foldSourceText(title)) ? 'qualification' : 'open';
    const planId = titleCell.html.match(/\bid=["']des_(\d+)["']/)?.[1];
    const sourceNoticeId = config.phase === 'planned' ? planId : new URL(original).searchParams.get('id');
    items.push(municipalRecord(meta, fetchedAt, {
      title, description, kind, sourceUrl: original, discoveryUrl: config.officialUrl, originalLinks: recordLinks(config, original), buyer, buyerId: buyerIdentity(config, buyer), cpv, itEvidence,
      noticeId: sourceNoticeId ? `e-avrop:${config.phase === 'planned' ? 'plan' : kind === 'dialogue' ? 'rfi' : 'notice'}:${sourceNoticeId}` : undefined,
      publishedAt: publishedIndex >= 0 ? exactDate(row.cells[publishedIndex].text) : undefined,
      deadline: config.phase === 'open' ? date : undefined,
      plannedAt: config.phase === 'planned' ? date : undefined, plannedPeriod,
      scopeNote: mixed ? 'Källan innehåller både IT-koder och andra CPV-koder. Ingen huvudkod är markerad; posten kan ha blandad omfattning.' : undefined,
      dateNote: config.phase === 'planned'
        ? `Källans planerade period: ${dateText || 'saknas'}. Ingen bekräftad anbudsfrist.${municipalPlanPassed(plannedPeriod, date, fetchedAt) ? ' Planperioden har passerat; aktuell status måste kontrolleras.' : ''}`
        : `${kind === 'dialogue' ? 'RFI/dialog: datumet avser sista svarsdag.' : kind === 'qualification' ? 'Kvalificering/ansökan till system; inte en enskild avropsaffär.' : 'Anbuds-/ansökningsdag enligt originalets lista.'} ${dateText}${date ? ' Klockslag saknas i listan.' : ''}`,
      details: [
        { label: 'CPV enligt annonslistan', value: cpv.join(', ') || 'Saknas' },
        { label: 'Datumetikett i original', value: dateText || 'Saknas' },
        { label: 'Dokument och tilldelningsbeslut', value: config.phase === 'planned' ? 'Öppna kommunens inköpssida och kontakta upphandlingsfunktionen med planpostens titel. En plan är inte ett tilldelningsbeslut.' : 'Öppna originalannonsen hos e-Avrop för publicerade dokument. Konto kan krävas för frågor, anbud och vissa handlingar. Begär eventuellt saknat tilldelningsbeslut från den upphandlande organisationen och ange annonsens ID/titel.' },
      ],
    }));
  }
  const additionalPages = [...html.matchAll(/Page\$(\d+)/gi)].some(match => Number(match[1]) > 1);
  return { items, inspected, partial: additionalPages, warnings: additionalPages ? ['Annonslistan har flera sidor. Importen är begränsad till den verifierade hämtade sidan; fler annonser kan finnas i originalet.'] : [] };
}

export function parseTendSignMunicipal(html: string, config: PublicMunicipality, fetchedAt: string): MunicipalParsed {
  const rows = publicTable(html, 'ctl00_Body_Publications_dgrd_Publications');
  const header = rows.find(row => row.cells.length === 4 && foldSourceText(row.cells[0].text) === 'titel' && /upphandlande/.test(foldSourceText(row.cells[1].text)));
  if (!header || !/annonserings/.test(foldSourceText(header.cells[2].text)) || !/sista datum/.test(foldSourceText(header.cells[3].text))) throw new Error('TendSigns publika tabell har ändrat kolumner.');
  const meta = metaFor(config), items: MarketRecord[] = []; let inspected = 0;
  for (const row of rows.slice(rows.indexOf(header) + 1)) {
    if (row.cells.length !== 4) continue;
    if (row.cells.every(cell => !cell.text)) continue;
    const [titleCell, buyerCell, publishedCell, deadlineCell] = row.cells;
    const title = titleCell.text, buyer = buyerCell.text;
    if (!title || !buyer) throw new Error('TendSign-posten saknar titel eller upphandlande enhet.');
    inspected++;
    const itEvidence = municipalItEvidence(title); if (!itEvidence) continue;
    const deadline = exactDate(deadlineCell.text); if (deadline && deadline < localDay(fetchedAt)) continue;
    const kind = /\brfi\b|request for information|extern remiss/i.test(title) ? 'dialogue' : /\bdis\b|dynamisk[ta]? inkopssystem|\blov\b|auktorisation/i.test(foldSourceText(title)) ? 'qualification' : 'open';
    const direct = publicLinks(titleCell.html, config.url).find(link => new URL(link.url).hostname === 'tendsign.com')?.url;
    const sourceUrl = direct || config.url;
    items.push(municipalRecord(meta, fetchedAt, {
      title, buyer, buyerId: buyerIdentity(config, buyer), kind, itEvidence, cpv: [], sourceUrl, discoveryUrl: config.officialUrl, originalLinks: recordLinks(config, sourceUrl),
      publishedAt: exactDate(publishedCell.text), deadline,
      dateNote: `${kind === 'dialogue' ? 'Sista svarsdag för dialog/RFI' : 'Källans datumetikett'}: ${deadlineCell.text || 'saknas'}. Klockslag och tidszon är inte angivna i listan.`,
      details: [
        { label: 'Källformat', value: 'Publik annonslista. CPV-kod, värde och diarienummer saknas i tabellen.' },
        { label: 'Öppna originalannons', value: direct ? 'Följ originallänken för annons och dokument.' : `Öppna originallistan och klicka på ”${title}”. Källan använder en formulärlänk utan beständig direktadress i listan.` },
        { label: 'Dokument och tilldelningsbeslut', value: 'Klicka annonsens titel i TendSign för inbjudan och upphandlingsdokument. Konto kan krävas för frågor och anbud. Begär saknat tilldelningsbeslut från den upphandlande organisationen med titel och publiceringsdatum.' },
      ],
    }));
  }
  const totalPages = Number(htmlSourceText(html).match(/Sida\s+\d+\s+av\s+(\d+)/i)?.[1] || 1);
  return { items, inspected, partial: totalPages > 1, warnings: totalPages > 1 ? [`TendSign visar ${totalPages} sidor. Importen omfattar den första publika sidan; ytterligare annonser kan saknas.`] : [] };
}

/** ASP.NET's displayed pager is a read-only list navigation, not a bidding operation. */
async function eAvropNextPage(html: string, config: PublicMunicipality, page: number): Promise<string> {
  if (new URL(config.url).hostname !== 'www.e-avrop.com' || !Number.isInteger(page) || page < 2 || page > 4) throw new Error('Sidnavigeringen ligger utanför den verifierade publika listan.');
  const pager = [...decodeSourceText(html).matchAll(/__doPostBack\('([^']+)','Page\$(\d+)'\)/g)]
    .find(match => Number(match[2]) === page && match[1] === 'ctl00$mainContent$tenderGridView');
  if (!pager) throw new Error('Nästa sida saknar verifierad publik sidlänk.');
  const fields = new URLSearchParams();
  for (const match of html.matchAll(/<input\b[^>]*>/gi)) {
    if (attribute(match[0], 'type').toLowerCase() !== 'hidden') continue;
    const name = attribute(match[0], 'name'); if (name) fields.set(name, attribute(match[0], 'value'));
  }
  // Some e-Avrop lists add __EVENTTARGET client-side; the displayed pager supplies its exact value.
  if (!fields.has('__VIEWSTATE')) throw new Error('Annonslistans sidformulär kunde inte verifieras.');
  fields.set('__EVENTTARGET', pager[1]); fields.set('__EVENTARGUMENT', `Page$${page}`);
  const response = await fetch(config.url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(18000),
    headers: { Accept: 'text/html', 'Content-Type': 'application/x-www-form-urlencoded' }, body: fields.toString() });
  if (!response.ok || response.status >= 300 || !response.body) throw new Error(`Annonslistans nästa sida kunde inte läsas (HTTP ${response.status}).`);
  if (!/text\/html/i.test(response.headers.get('content-type') || '')) throw new Error('Sidnavigeringen svarade med ett oväntat format.');
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) { await reader.cancel(); throw new Error('Annonslistans sida är för stor.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

export async function loadEAvropMunicipal(config: PublicMunicipality, fetchedAt: string): Promise<MunicipalParsed> {
  const firstHtml = await fetchMunicipalText(config.url, ['www.e-avrop.com']);
  const first = parseEAvropMunicipal(firstHtml, config, fetchedAt);
  const result: MunicipalParsed = { items: [...first.items], inspected: first.inspected, warnings: [], partial: false };
  const fingerprints = new Set([publicTable(firstHtml, 'mainContent_tenderGridView').map(row => row.cells.map(cell => cell.text).join('|')).join('\n')]);
  let html = firstHtml; const visited = new Set([1]);
  while (true) {
    const pages = [...new Set([...decodeSourceText(html).matchAll(/Page\$(\d+)/gi)].map(match => Number(match[1])))].filter(page => !visited.has(page));
    const page = pages.find(number => number >= 2 && number <= 4);
    if (!page) {
      if (pages.length) { result.partial = true; result.warnings!.push('Listan innehåller fler än fyra sidor. Endast de verifierade fyra första sidorna importeras; fler annonser kan finnas.'); }
      break;
    }
    try {
      const next = await eAvropNextPage(html, config, page);
      const parsed = parseEAvropMunicipal(next, config, fetchedAt);
      const fingerprint = publicTable(next, 'mainContent_tenderGridView').map(row => row.cells.map(cell => cell.text).join('|')).join('\n');
      if (fingerprints.has(fingerprint)) throw new Error('Källan upprepade redan hämtad sida.');
      fingerprints.add(fingerprint); visited.add(page); html = next;
      result.items.push(...parsed.items); result.inspected += parsed.inspected;
    } catch (error) {
      result.partial = true;
      result.warnings!.push(`En efterföljande sida kunde inte verifieras: ${error instanceof Error ? error.message : 'okänt fel'} Fler annonser kan finnas i originalet.`);
      break;
    }
  }
  result.items = [...new Map(result.items.map(item => [item.id, item])).values()];
  return result;
}

export const OPEN_MUNICIPAL_ADAPTERS: MunicipalAdapter[] = OPEN_MUNICIPAL_CONFIGS.map(config => {
  const meta = metaFor(config);
  return { ...meta, load: () => municipalBatch(meta, async () => {
    const fetchedAt = new Date().toISOString();
    if (config.provider === 'eavrop') return loadEAvropMunicipal(config, fetchedAt);
    const html = await fetchMunicipalText(config.url, ['tendsign.com', 'www.tendsign.com']);
    return parseTendSignMunicipal(html, config, fetchedAt);
  }, ['Kommunens egen publicerade lista används. Annonsfrister, handlingar och ändringar ska kontrolleras i originalet. Listan ersätter inte TED och täcker inte automatiskt alla kommunala bolag.']) };
});
