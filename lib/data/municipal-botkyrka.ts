import { getDocumentProxy } from 'unpdf';
import {
  fetchMunicipalDocument, fetchMunicipalText, municipalBatch, municipalItEvidence,
  municipalRecord, municipalStableId,
  type MunicipalAdapter, type MunicipalMeta, type MunicipalParsed,
} from './municipal-core';
import { foldSourceText, parseSourceValue, publicLinks } from './source-parsers';

export const BOTKYRKA_PROCUREMENT_URL = 'https://www.botkyrka.se/naringsliv-och-foretag/upphandlingar-och-inkop';
const BOTKYRKA: MunicipalMeta = {
  id: 'municipal-botkyrka-planned', municipalityId: 'botkyrka', municipalityName: 'Botkyrka kommun',
  phase: 'planned', label: 'Botkyrka · kommunens upphandlingsplan', url: BOTKYRKA_PROCUREMENT_URL,
};
const HOSTS = ['www.botkyrka.se', 'botkyrka.se'];
const MAX_PDF_BYTES = 4 * 1024 * 1024;
const MAX_PAGES = 12;
const MAX_ROWS = 1500;
const MAX_TEXT_ITEMS = 25000;
const MAX_TEXT_CHARS = 500000;
const PARSE_TIMEOUT_MS = 15000;

// These are the PDF's semantic TH labels, not its visually overlapping x coordinates.
const COLUMNS = {
  title: 'UPPHANDLING', category: 'UNDERKATEGORI', description: 'BESKRIVNING',
  existingContractEnd: 'BEF. AVTAL UPPHÖR INKL OPTIONER', planned: 'PLANERAD ANNONSERING KVARTAL & ÅR',
  political: 'POLITISK INSYN', value: 'EK. VÄRDE', department: 'FÖRVALTNING',
} as const;
type Column = keyof typeof COLUMNS;
type PdfNode = {
  role?: string; type?: string; id?: string; structId?: string; headers?: string[];
  rowSpan?: number; colSpan?: number; children?: PdfNode[];
};
type PdfTextItem = { type?: string; id?: string; tag?: string; str?: string; hasEOL?: boolean };
export type BotkyrkaTaggedPage = { pageNumber: number; structure: PdfNode | null; items: PdfTextItem[] };
export type BotkyrkaPlanRow = { key: string; pages: number[]; cells: Record<Column, string> };

const compact = (value: string) => value.replace(/\s+/g, ' ').trim();
const headerKey = (value: string) => foldSourceText(value).replace(/[^a-z0-9]/g, '');
function schemaError(reason: string): never { throw new Error(`Botkyrkas PDF har ändrat tabellstruktur: ${reason}`); }

function officialPdfUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !HOSTS.includes(url.hostname) || url.username || url.password || url.port
    || !url.pathname.startsWith('/download/') || !/\.pdf$/i.test(url.pathname)) {
    throw new Error('Botkyrkas plan måste hämtas från en officiell PDF-länk.');
  }
  url.hash = '';
  return url.href;
}

/** Follow the municipality's current document; an old PDF URL is never the runtime fallback. */
export function botkyrkaPlanDocument(html: string): { url: string; label: string } {
  const matches = publicLinks(html, BOTKYRKA.url).flatMap(link => {
    if (!/\bupphandlingsplan\b/.test(foldSourceText(link.text))) return [];
    try { return [{ url: officialPdfUrl(link.url), label: link.text }]; } catch { return []; }
  });
  const unique = [...new Map(matches.map(link => [link.url, link])).values()];
  if (unique.length !== 1) throw new Error('Botkyrkas sida saknar en entydig länk till aktuell upphandlingsplan i PDF.');
  return unique[0];
}

function walk(node: PdfNode, visit: (node: PdfNode, path: string) => void, path = '0', budget = { count: 0 }, depth = 0): void {
  if (++budget.count > 30000 || depth > 30) schemaError('för omfattande struktur.');
  visit(node, path);
  for (const [index, child] of (node.children || []).entries()) walk(child, visit, `${path}.${index}`, budget, depth + 1);
}

/** PDF.js decodes the PDF's font maps; marked-content IDs bind that text to real table cells. */
function markedText(items: PdfTextItem[]): Map<string, string> {
  if (items.length > MAX_TEXT_ITEMS) schemaError('för många textobjekt på en sida.');
  const texts = new Map<string, string>();
  const stack: { id?: string; artifact: boolean }[] = [];
  let characters = 0;
  for (const item of items) {
    if (item.type === 'beginMarkedContent' || item.type === 'beginMarkedContentProps') {
      if (stack.length > 30) schemaError('för djup textstruktur.');
      stack.push({ id: item.id, artifact: item.tag === 'Artifact' });
      if (item.id && !texts.has(item.id)) texts.set(item.id, '');
    } else if (item.type === 'endMarkedContent') {
      if (!stack.length) schemaError('obalanserad textmärkning.');
      stack.pop();
    } else if (typeof item.str === 'string') {
      characters += item.str.length;
      if (characters > MAX_TEXT_CHARS) schemaError('för stor textmängd.');
      if (stack.some(entry => entry.artifact)) continue;
      const active = stack.findLast(entry => entry.id)?.id;
      if (active) texts.set(active, `${texts.get(active) || ''}${item.str}${item.hasEOL ? '\n' : ''}`);
    }
  }
  if (stack.length) schemaError('oavslutad textmärkning.');
  return texts;
}

type MergedRow = { headers: string[]; cells: Map<string, string[]>; pages: Set<number> };

/**
 * Excel repeats the complete semantic table on every PDF page, but only includes that
 * page's content references. Merge identical TR paths and explicit TD.headers links.
 * Never infer a column from visual position, neighboring text or a document-wide regex.
 */
class BotkyrkaTableReader {
  private headerIds: string[] = [];
  private headers = new Map<string, Set<string>>();
  private rows = new Map<string, MergedRow>();
  private structureSignature = '';
  private pages = 0;

  addPage(page: BotkyrkaTaggedPage): void {
    if (!page.structure) schemaError('PDF-filen saknar läsbar tabellmärkning.');
    if (page.pageNumber !== this.pages + 1 || ++this.pages > MAX_PAGES) schemaError('ogiltig sidordning eller för många sidor.');
    const text = markedText(page.items);
    const tables: PdfNode[] = [];
    walk(page.structure, node => { if (node.role === 'Table') tables.push(node); });
    if (tables.length !== 1) schemaError('en entydig märkt tabell saknas.');
    const rows: { key: string; node: PdfNode }[] = [];
    walk(tables[0], (node, path) => { if (node.role === 'TR') rows.push({ key: path, node }); });
    if (rows.length < 2 || rows.length > MAX_ROWS + 1) schemaError('oväntat antal tabellrader.');
    const signature = rows.map(row => `${row.key}:${(row.node.children || []).map(cell => `${cell.role}:${cell.structId || ''}:${cell.headers?.join(',') || ''}`).join('|')}`).join(';');
    if (this.structureSignature && this.structureSignature !== signature) schemaError('tabellens cellkopplingar skiljer sig mellan sidorna.');
    this.structureSignature = signature;
    const headerRows = rows.filter(row => row.node.children?.every(cell => cell.role === 'TH'));
    if (headerRows.length !== 1) schemaError('en entydig rubrikrad saknas.');
    const headerCells = headerRows[0].node.children!;
    if (headerCells.length !== 8 || headerCells.some(cell => !cell.structId)) schemaError('de åtta kolumnrubrikerna saknar identitet.');
    this.headerIds = headerCells.map(cell => cell.structId!);
    if (new Set(this.headerIds).size !== 8) schemaError('kolumnrubrikerna har dubbla identiteter.');
    const usedContent = new Set<string>();
    const cellText = (cell: PdfNode): string => {
      if ((cell.colSpan ?? 1) !== 1 || (cell.rowSpan ?? 1) !== 1) schemaError('sammanslagna celler stöds inte.');
      const parts: string[] = [];
      walk(cell, node => {
        if (node.type !== 'content') return;
        if (!node.id || !text.has(node.id) || usedContent.has(node.id)) schemaError('texten kan inte entydigt kopplas till sin cell.');
        usedContent.add(node.id);
        parts.push(text.get(node.id)!);
      });
      return compact(parts.join(' '));
    };
    for (const cell of headerCells) {
      const value = cellText(cell);
      const values = this.headers.get(cell.structId!) || new Set<string>();
      if (value) values.add(value);
      this.headers.set(cell.structId!, values);
    }
    for (const row of rows.filter(row => row !== headerRows[0])) {
      const cells = row.node.children || [];
      if (cells.length !== 8 || cells.some(cell => cell.role !== 'TD' || cell.headers?.length !== 1 || !this.headerIds.includes(cell.headers[0]))) {
        schemaError('en datarad saknar åtta entydigt rubricerade celler.');
      }
      const associated = cells.map(cell => cell.headers![0]);
      if (new Set(associated).size !== 8) schemaError('en rad kopplar flera celler till samma kolumn.');
      const merged = this.rows.get(row.key) || { headers: associated, cells: new Map<string, string[]>(), pages: new Set<number>() };
      for (const cell of cells) {
        const value = cellText(cell), id = cell.headers![0];
        if (!value) continue;
        merged.cells.set(id, [...(merged.cells.get(id) || []), value]);
        merged.pages.add(page.pageNumber);
      }
      this.rows.set(row.key, merged);
    }
  }

  finish(): BotkyrkaPlanRow[] {
    if (!this.pages) schemaError('inga sidor kunde läsas.');
    const columns = new Map<string, Column>();
    for (const id of this.headerIds) {
      const labels = this.headers.get(id) || new Set<string>();
      const keys = [...new Set([...labels].map(headerKey))];
      const name = (Object.keys(COLUMNS) as Column[]).find(column => headerKey(COLUMNS[column]) === keys[0]);
      if (keys.length !== 1 || !name || [...columns.values()].includes(name)) schemaError('kolumnrubrikerna matchar inte upphandlingsplanens schema.');
      columns.set(id, name);
    }
    const result = [...this.rows].map(([key, row]) => {
      const cells = Object.fromEntries([...columns].map(([id, name]) => [name, compact((row.cells.get(id) || []).join(' '))])) as Record<Column, string>;
      if (!cells.title || !cells.category || !row.pages.size) schemaError('en källrad saknar titel, kategori eller läsbar sida.');
      return { key, pages: [...row.pages], cells };
    });
    if (!result.length) schemaError('tabellen saknar datarader.');
    return result;
  }
}

/** Pure semantic decoder, also used to verify schema changes without a live source. */
export function decodeBotkyrkaTaggedPages(pages: BotkyrkaTaggedPage[]): BotkyrkaPlanRow[] {
  const reader = new BotkyrkaTableReader();
  for (const page of pages) reader.addPage(page);
  return reader.finish();
}

export async function readBotkyrkaPdfRows(bytes: Uint8Array): Promise<BotkyrkaPlanRow[]> {
  if (bytes.byteLength > MAX_PDF_BYTES || bytes.byteLength < 20 || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-') {
    throw new Error('Botkyrkas underlag är inte en PDF inom den tillåtna storleken.');
  }
  let expired = false;
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      void pdf?.loadingTask.destroy().catch(() => undefined);
      reject(new Error('Botkyrkas PDF kunde inte läsas inom tidsgränsen.'));
    }, PARSE_TIMEOUT_MS);
  });
  const operation = (async () => {
    try {
      pdf = await getDocumentProxy(bytes, {
        disableFontFace: true, useSystemFonts: false, useWorkerFetch: false,
        useWasm: false, stopAtErrors: true, maxImageSize: 1000000,
        isOffscreenCanvasSupported: false, isImageDecoderSupported: false,
        disableRange: true, disableStream: true, disableAutoFetch: true,
      });
      if (expired) throw new Error('PDF-läsningen avbröts.');
      if (!Number.isInteger(pdf.numPages) || pdf.numPages < 1 || pdf.numPages > MAX_PAGES) throw new Error('Botkyrkas PDF överskrider den stödda sidgränsen.');
      const reader = new BotkyrkaTableReader();
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
        if (expired) throw new Error('PDF-läsningen avbröts.');
        const page = await pdf.getPage(pageNumber);
        try {
          const text = await page.getTextContent({ includeMarkedContent: true });
          const structure = await page.getStructTree();
          reader.addPage({ pageNumber, structure, items: text.items });
        } finally { page.cleanup(); }
      }
      return reader.finish();
    } finally { await pdf?.loadingTask.destroy(); }
  })();
  try { return await Promise.race([operation, timeout]); }
  finally { if (timer !== undefined) clearTimeout(timer); }
}

export function botkyrkaPlanRecords(rows: BotkyrkaPlanRow[], documentUrl: string, fetchedAt: string, documentLabel = 'Kommunens upphandlingsplan'): MunicipalParsed {
  const file = officialPdfUrl(documentUrl);
  const items = rows.flatMap(row => {
    const cell = row.cells;
    if (foldSourceText(cell.category) !== 'it och telekom') return [];
    const evidence = municipalItEvidence(`${cell.title}. ${cell.description}`);
    if (!evidence) return [];
    const quarter = cell.planned.match(/^Q([1-4])\s+(20\d{2})$/i);
    if (cell.planned && !quarter) throw new Error('Botkyrkas plan anger en annonseringsperiod som inte säkert kan tolkas som kvartal och år.');
    const plannedPeriod = quarter ? `${quarter[2]}-Q${quarter[1]}` : undefined;
    const value = parseSourceValue(cell.value);
    if (cell.value && (!/\b(?:kr|sek)\s*$/i.test(cell.value) || (value.value === null && value.valueMin === undefined))) {
      throw new Error('Botkyrkas ekonomiska värde kan inte tolkas säkert.');
    }
    const now = new Date(fetchedAt);
    const currentQuarter = `${now.getUTCFullYear()}-Q${Math.floor(now.getUTCMonth() / 3) + 1}`;
    const passed = plannedPeriod && plannedPeriod < currentQuarter;
    const pageUrl = `${file}#page=${row.pages[0]}`;
    return [municipalRecord(BOTKYRKA, fetchedAt, {
      id: municipalStableId(BOTKYRKA.id, [file, row.key]),
      title: cell.title, description: cell.description, kind: 'planned', buyerId: '2120002882',
      sourceUrl: pageUrl, documentUrl: file, plannedPeriod,
      itEvidence: { kind: 'publisher-category', text: `Kommunens underkategori ${cell.category}. ${evidence.text}` },
      // The publisher calls this "Ek. värde" without defining an estimated contract
      // value, term or ceiling. Preserve the figure without entering estimate filters.
      value: null, valueText: cell.value || undefined, currency: cell.value ? 'SEK' : '', valueScope: 'unknown',
      dateNote: `${quarter ? `Planerad annonsering enligt källan: ${cell.planned}.` : 'Planerad annonseringsperiod anges inte i källan.'} Ingen exakt annonseringsdag eller anbudsfrist anges.${passed ? ' Planens annonseringskvartal har passerat; kontrollera aktuell status hos kommunen.' : ''}${cell.existingContractEnd ? ` Befintligt avtal upphör inklusive optioner: ${cell.existingContractEnd}. Detta gäller föregående avtal.` : ''}`,
      scopeNote: 'Planpost med uttryckligt IT-tjänsteinnehåll. Ek. värde är källans rubrik; beloppet är inte verifierat som uppskattat kontraktsvärde eller takvolym. Planerad annonsering, även en planerad DIS, bekräftar ingen öppen anbudstävling.',
      details: [
        { label: 'Underkategori', value: cell.category },
        { label: 'Beskrivning i källan', value: cell.description || 'Ej angiven' },
        { label: 'Befintligt avtal upphör inklusive optioner', value: cell.existingContractEnd || 'Ej angivet' },
        { label: 'Planerad annonsering, kvartal och år', value: cell.planned || 'Ej angivet' },
        { label: 'Politisk insyn', value: cell.political || 'Ej angivet' },
        { label: 'Ek. värde (källans rubrik)', value: cell.value || 'Ej angivet' },
        { label: 'Förvaltning', value: cell.department || 'Ej angiven' },
        { label: 'Dokument', value: documentLabel },
        { label: 'Sida i originaldokumentet', value: row.pages.join(', ') },
      ],
      originalLinks: [
        { label: `Upphandlingsplan · PDF, sida ${row.pages[0]}`, url: pageUrl },
        { label: 'Kommunens upphandlingssida och aktuella dokument', url: BOTKYRKA.url },
        { label: 'Kommunens anvisade aktuella annonser · Kommers', url: 'https://www.kommersannons.se/eLite/Notice/NoticeList.aspx?ProcuringEntityId=342' },
      ],
    })];
  });
  return {
    items, inspected: rows.length,
    warnings: ['Botkyrkas PDF omfattar flera inköpsområden. Endast uttryckliga IT-tjänster importeras; generiska system, licensköp och utrustning räcker inte. Äldre planperioder behålls som planering med tydlig statusreservation.'],
  };
}

export async function parseBotkyrkaPlan(bytes: Uint8Array, documentUrl: string, fetchedAt: string, documentLabel?: string): Promise<MunicipalParsed> {
  officialPdfUrl(documentUrl);
  return botkyrkaPlanRecords(await readBotkyrkaPdfRows(bytes), documentUrl, fetchedAt, documentLabel);
}

export const BOTKYRKA_MUNICIPAL_ADAPTERS: MunicipalAdapter[] = [{
  ...BOTKYRKA,
  load: () => municipalBatch(BOTKYRKA, async () => {
    const html = await fetchMunicipalText(BOTKYRKA.url, HOSTS);
    const link = botkyrkaPlanDocument(html);
    const document = await fetchMunicipalDocument(link.url, HOSTS, 'application/pdf');
    if (document.contentType && !/(?:application\/pdf|application\/octet-stream)/i.test(document.contentType)) throw new Error('Botkyrkas dokumentlänk svarade inte med PDF.');
    return parseBotkyrkaPlan(document.bytes, document.url, new Date().toISOString(), link.label);
  }),
}];
