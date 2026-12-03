import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';

registerHooks({ resolve(specifier, context, nextResolve) {
  try { return nextResolve(specifier, context); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    throw error;
  }
} });
const {
  BOTKYRKA_MUNICIPAL_ADAPTERS, BOTKYRKA_PROCUREMENT_URL, botkyrkaPlanDocument,
  botkyrkaPlanRecords, decodeBotkyrkaTaggedPages, parseBotkyrkaPlan, readBotkyrkaPdfRows,
} = await import('../lib/data/municipal-botkyrka.ts');

const pdf = new Uint8Array(await readFile(new URL('./fixtures/botkyrka/upphandlingsplan-2026.pdf', import.meta.url)));
const file = 'https://www.botkyrka.se/download/18.1f2aa76619c47b5420029d70/1771311733946/Upphandlingsplan.pdf';
const fetched = '2026-12-03T08:00:00Z';
const sourceRows = await readBotkyrkaPdfRows(pdf.slice());

const headers = ['UPPHANDLING', 'UNDERKATEGORI', 'BESKRIVNING', 'BEF. AVTAL UPPHÖR INKL OPTIONER',
  'PLANERAD ANNONSERING KVARTAL & ÅR', 'POLI TISK INSY N', 'EK. VÄRDE', 'FÖRVALTNING'];

// Small synthetic PDF.js output exercises semantic associations independently of font
// extraction. Its split row and shuffled cells deliberately defeat positional parsing.
function taggedPages() {
  const fragments = [
    ['IT-konsulter', 'IT och telekom', 'Konsultstöd för', '', 'Q2 2027', '', '12 000 000 kr', 'Gemensam'],
    ['', '', 'systemutveckling', '2028-03-31', '', '', '', ''],
  ];
  return fragments.map((cells, index) => {
    const pageNumber = index + 1, items = [];
    const tagged = (value, id) => {
      if (!value) return [];
      items.push({ type: 'beginMarkedContentProps', id, tag: 'P' }, { str: value, hasEOL: false }, { type: 'endMarkedContent' });
      return [{ role: 'P', children: [{ type: 'content', id }] }];
    };
    const head = headers.map((header, column) => ({ role: 'TH', structId: `h${column}`, children: tagged(index ? '' : header, `p${pageNumber}h${column}`) }));
    const row = [7, 0, 3, 5, 1, 4, 6, 2].map(column => ({ role: 'TD', headers: [`h${column}`], children: tagged(cells[column], `p${pageNumber}c${column}`) }));
    // A non-data artifact must not leak into a table cell.
    items.push({ type: 'beginMarkedContent', tag: 'Artifact' }, { str: '999 999 999 kr' }, { type: 'endMarkedContent' });
    return { pageNumber, items, structure: { role: 'Root', children: [{ role: 'Table', children: [
      { role: 'THead', children: [{ role: 'TR', children: head }] },
      { role: 'TBody', children: [{ role: 'TR', children: row }] },
    ] }] } };
  });
}
const row = overrides => ({ key: 'test-row', pages: [1], cells: {
  title: 'IT-konsulter', category: 'IT och telekom', description: 'Systemutveckling',
  existingContractEnd: '2027-12-31', planned: 'Q2 2027', political: '', value: '12 000 000 kr', department: 'Gemensam',
  ...overrides,
} });

test('real five-page PDF decodes fonts and all 114 semantic rows without date/value column shifts', () => {
  assert.equal(sourceRows.length, 114);
  assert.equal(sourceRows.filter(row => row.cells.category.toLowerCase() === 'it och telekom').length, 23);
  assert.deepEqual([...new Set(sourceRows.flatMap(row => row.pages))], [1, 2, 3, 4, 5]);
  const consultants = sourceRows.find(row => row.cells.title === 'IT konsulttjänster');
  assert.equal(consultants.cells.planned, 'Q3 2026');
  assert.equal(consultants.cells.existingContractEnd, '2026-09-25');
  assert.equal(consultants.cells.value, '20 000 000 kr');
  const web = sourceRows.find(row => row.cells.title === 'Webbpartner');
  assert.equal(web.cells.existingContractEnd, '2027-03-31');
  assert.equal(web.cells.planned, 'Q3 2026');
  assert.equal(web.cells.value, '4 000 000 kr');
  assert.match(web.cells.description, /applikationsförvaltning, support.*CMS-verktyg och webbplatser/);
  assert.equal(sourceRows.find(row => row.cells.title === 'System för hantering av serviceärenden').cells.value, '');
  assert.equal(sourceRows.find(row => row.cells.title === 'System för interkommunala ersättningar i fritidsklubbar').cells.existingContractEnd, '');
});

test('exactly four explicit IT services preserve plan precision and source economic values without estimating', () => {
  const parsed = botkyrkaPlanRecords(sourceRows, file, fetched, 'Botkyrka kommuns upphandlingsplan 2026');
  assert.equal(parsed.inspected, 114);
  assert.deepEqual(parsed.items.map(item => item.title), ['IT konsulttjänster', 'Upphandlingssystem', 'Webbpubliceringsverktyg & drift av webbplatser', 'Webbpartner']);
  assert.deepEqual(parsed.items.map(item => item.valueText), ['20 000 000 kr', '1 000 000 kr', '2 000 000 kr', '4 000 000 kr']);
  assert.deepEqual(parsed.items.map(item => item.plannedPeriod), ['2026-Q3', '2026-Q3', '2026-Q2', '2026-Q3']);
  for (const item of parsed.items) {
    assert.equal(item.kind, 'planned', 'a planned DIS does not become an active qualification system');
    assert.equal(item.buyerId, '2120002882');
    assert.equal(item.municipalityId, 'botkyrka');
    assert.equal(item.itEvidence.kind, 'publisher-category');
    assert.equal(item.value, null);
    assert.equal(item.currency, 'SEK');
    assert.equal(item.valueScope, 'unknown');
    assert.deepEqual(item.cpv, []);
    assert.deepEqual(item.sourceYears, [2026]);
    for (const field of ['plannedAt', 'publishedAt', 'deadline', 'startsAt', 'endsAt', 'maxEndsAt', 'sourcePeriod', 'suppliers']) assert.equal(item[field], undefined, field);
    assert.match(item.dateNote, /annonseringskvartal har passerat/);
    assert.match(item.dateNote, /föregående avtal/);
    assert.equal(item.documentUrl, file);
    assert.match(item.sourceUrl, /\.pdf#page=[12]$/);
    assert.equal(item.discoveryUrl, BOTKYRKA_PROCUREMENT_URL);
    assert(item.originalLinks.some(link => link.url === item.sourceUrl));
    assert(item.details.some(detail => detail.label === 'Befintligt avtal upphör inklusive optioner'));
  }
});

test('split rows merge by TR path and explicit header ID even with shuffled cell order and artifacts', () => {
  const decoded = decodeBotkyrkaTaggedPages(taggedPages());
  assert.equal(decoded.length, 1);
  assert.deepEqual(decoded[0].pages, [1, 2]);
  assert.equal(decoded[0].cells.description, 'Konsultstöd för systemutveckling');
  assert.equal(decoded[0].cells.existingContractEnd, '2028-03-31');
  assert.equal(decoded[0].cells.planned, 'Q2 2027');
  assert.equal(decoded[0].cells.value, '12 000 000 kr');
  const item = botkyrkaPlanRecords(decoded, file, fetched).items[0];
  assert.equal(item.plannedPeriod, '2027-Q2');
  assert.deepEqual(item.sourceYears, [2027]);
  assert.doesNotMatch(item.dateNote, /har passerat/);
});

test('ambiguous tags, lost header associations, missing text and schema drift fail closed', () => {
  const noTags = taggedPages(); noTags[0].structure = null;
  assert.throws(() => decodeBotkyrkaTaggedPages(noTags), /tabellmärkning/);
  const renamed = taggedPages(); renamed[0].items.find(item => item.str === headers[4]).str = 'Avtalets startdatum';
  assert.throws(() => decodeBotkyrkaTaggedPages(renamed), /kolumnrubrikerna/);
  const duplicate = taggedPages();
  for (const page of duplicate) page.structure.children[0].children[1].children[0].children[0].headers = ['h0'];
  assert.throws(() => decodeBotkyrkaTaggedPages(duplicate), /samma kolumn/);
  const changedAcrossPages = taggedPages();
  changedAcrossPages[1].structure.children[0].children[1].children[0].children.reverse();
  assert.throws(() => decodeBotkyrkaTaggedPages(changedAcrossPages), /skiljer sig mellan sidorna/);
  const missingText = taggedPages();
  missingText[0].structure.children[0].children[1].children[0].children[0].children[0].children[0].id = 'missing-id';
  assert.throws(() => decodeBotkyrkaTaggedPages(missingText), /entydigt kopplas/);
  const merged = taggedPages(); merged[0].structure.children[0].children[1].children[0].children[0].colSpan = 2;
  assert.throws(() => decodeBotkyrkaTaggedPages(merged), /sammanslagna celler/);
});

test('unknown periods/values do not turn into fabricated precise fields or false zero results', async () => {
  assert.throws(() => botkyrkaPlanRecords([row({ planned: '2027-12-31' })], file, fetched), /annonseringsperiod/);
  assert.throws(() => botkyrkaPlanRecords([row({ value: '12 miljoner EUR' })], file, fetched), /ekonomiska värde/);
  const empty = botkyrkaPlanRecords([row({ planned: '', value: '', existingContractEnd: '' })], file, fetched).items[0];
  assert.equal(empty.plannedPeriod, undefined);
  assert.equal(empty.value, null);
  assert.equal(empty.valueText, undefined);
  assert.equal(empty.currency, '');
  const outOfScope = botkyrkaPlanRecords([row({ title: 'Licenspartner', description: 'Ramavtal för licens- och mjukvaruköp.' })], file, fetched);
  assert.equal(outOfScope.inspected, 1);
  assert.equal(outOfScope.items.length, 0);
  await assert.rejects(() => readBotkyrkaPdfRows(new TextEncoder().encode('<html>Maintenance</html>')), /inte en PDF/);
  await assert.rejects(() => readBotkyrkaPdfRows(new Uint8Array(4 * 1024 * 1024 + 1)), /tillåtna storleken/);
  await assert.rejects(() => parseBotkyrkaPlan(pdf.slice(), 'https://other.example/plan.pdf', fetched), /officiell PDF/);
});

test('current-plan discovery refuses missing, ambiguous or nonofficial document links', () => {
  const html = `<a href="${file}">Botkyrka kommuns upphandlingsplan 2026</a>`;
  assert.equal(botkyrkaPlanDocument(html).url, file);
  assert.equal(botkyrkaPlanDocument(html + html).url, file, 'duplicate navigation links to the same file are harmless');
  assert.throws(() => botkyrkaPlanDocument('<a href="https://other.example/plan.pdf">Upphandlingsplan</a>'), /entydig/);
  assert.throws(() => botkyrkaPlanDocument('<a href="https://user:pass@www.botkyrka.se/download/plan.pdf">Upphandlingsplan</a>'), /entydig/);
  assert.throws(() => botkyrkaPlanDocument(html + '<a href="/download/new/plan.pdf">Upphandlingsplan 2027</a>'), /entydig/);
});

test('loader follows the live-page link, preserves individual PDF pages and reports unreadable PDF as an error', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const nextFile = 'https://www.botkyrka.se/download/next/Upphandlingsplan.pdf';
  let blocked = false;
  globalThis.fetch = async (input, init) => {
    const url = String(input); calls.push(url);
    assert.equal(init.redirect, 'manual');
    if (url === BOTKYRKA_PROCUREMENT_URL) return new Response(`<a href="${nextFile}">Upphandlingsplan 2027</a>`, { headers: { 'Content-Type': 'text/html' } });
    assert.equal(url, nextFile, 'no static fallback PDF is requested');
    return blocked ? new Response('<html>Temporarily unavailable</html>', { headers: { 'Content-Type': 'text/html' } })
      : new Response(pdf.slice(), { headers: { 'Content-Type': 'application/pdf' } });
  };
  try {
    const batch = await BOTKYRKA_MUNICIPAL_ADAPTERS[0].load();
    assert.equal(batch.source.status, 'ok', batch.source.message);
    assert.equal(batch.source.inspected, 114);
    assert.equal(batch.items.length, 4);
    assert(batch.items.every(item => item.documentUrl === nextFile));
    assert(batch.items.every(item => item.plannedPeriod.startsWith('2026-')), 'document title cannot override the individual published quarter');
    assert.deepEqual(calls, [BOTKYRKA_PROCUREMENT_URL, nextFile]);
    blocked = true;
    const failed = await BOTKYRKA_MUNICIPAL_ADAPTERS[0].load();
    assert.equal(failed.source.status, 'error');
    assert.equal(failed.items.length, 0);
    assert.match(failed.warnings[0], /betyder inte/);
  } finally { globalThis.fetch = originalFetch; }
});
