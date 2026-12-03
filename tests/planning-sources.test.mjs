import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import {
  parsePublicCsv, parseAvropaFrameworks, parseAvropaPlans, parseAddaPlans,
  parseStockholmPlans, parseTrafikverketPlans, isItServiceText, isoSourceDate,
  parseSourceValue, publicLinks, readPublicXlsx,
} from '../lib/data/source-parsers.ts';

const fetched = '2026-12-03T08:00:00.000Z';
const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const column = index => index < 26 ? String.fromCharCode(65 + index) : `A${String.fromCharCode(65 + index - 26)}`;

// Small, in-memory OOXML fixtures exercise shared strings, inline strings and numeric dates.
function workbook(rows, { date1904 = false, shared = false, dateFormat = '' } = {}) {
  const strings = [];
  const sheet = rows.map((row, i) => `<row r="${i + 1}">${row.map((value, j) => {
    if (value === undefined || value === null || value === '') return '';
    const ref = `${column(j)}${i + 1}`;
    if (typeof value === 'number') return `<c r="${ref}"${dateFormat ? ' s="1"' : ''}><v>${value}</v></c>`;
    if (shared) { strings.push(String(value)); return `<c r="${ref}" t="s"><v>${strings.length - 1}</v></c>`; }
    return `<c r="${ref}" t="inlineStr"><is><t>${xml(value)}</t></is></c>`;
  }).join('')}</row>`).join('');
  return zipSync({
    'xl/workbook.xml': strToU8(`<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="${date1904 ? 1 : 0}"/><sheets><sheet name="Plan" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${sheet}</sheetData></worksheet>`),
    'xl/sharedStrings.xml': strToU8(`<sst>${strings.map(value => `<si><r><t>${xml(value)}</t></r></si>`).join('')}</sst>`),
    'xl/styles.xml': strToU8(`<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="${xml(dateFormat)}"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`),
  });
}
const serial = (date, date1904 = false) => (Date.parse(`${date}T00:00:00Z`) - Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30)) / 86400000;
function htmlTable(headers, rows) {
  return `<table><thead><tr>${headers.map(s => `<th>${s}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(s => `<td>${s}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

test('CSV preserves quoted commas, newlines and escaped quotes; malformed records fail', () => {
  assert.deepEqual(parsePublicCsv('\uFEFF"a","b"\r\n"A, B","Line 1\nLine ""2"""\r\n'), [['a', 'b'], ['A, B', 'Line 1\nLine "2"']]);
  assert.throws(() => parsePublicCsv('"open'), /oavslutad/);
  assert.throws(() => parseAvropaFrameworks('error,html', fetched), /kolumnrubriker/);
});

test('Avropa merges allocation-method rows without inventing CPV, awards or value', () => {
  const headers = ['Avtalsnummer', 'Leverantör', 'Organisationsnummer', 'Ramavtalsområde', 'Delområde', 'Giltig från', 'Giltig till', 'Max förl. till'];
  const rows = [
    ['Giltiga ramavtal 2026-12-03'], headers,
    ['A1', 'Konsult AB', '556000-0001  ', 'IT-konsulttjänster', 'IT-konsulttjänster / Förnyad konkurrensutsättning', '2026-01-01', '2028-01-01', '2030-01-01'],
    ['A1', 'Konsult AB', '5560000001', 'IT-konsulttjänster', 'IT-konsulttjänster / Fördelningsnyckel', '2026-01-01', '2028-01-01', '2030-01-01'],
    ['A2', 'Licens AB', '5560000002', 'Programvaror och tjänster', 'Licenser och licenstjänster', '2026-01-01', '2028-01-01', ''],
  ];
  const csv = rows.map(row => row.map(s => `"${s}"`).join(',')).join('\n');
  const result = parseAvropaFrameworks(csv, fetched);
  assert.equal(result.inspected, 3); assert.equal(result.items.length, 1);
  const record = result.items[0];
  assert.equal(record.value, null); assert.equal(record.awardedAt, undefined);
  assert.deepEqual(record.cpv, []); assert.equal(record.suppliers[0].id, '5560000001');
  assert.equal(record.endsAt, '2028-01-01'); assert.equal(record.maxEndsAt, '2030-01-01');
  assert.match(record.details.find(x => x.label === 'Delområden och avropsmetoder').value, /Fördelningsnyckel/);
});

test('IT text excludes hardware, licensing, civil-engineering and generic physical systems', () => {
  for (const text of ['Licenser och licenstjänster', 'AV-produkter och tjänster', 'IT-kringutrustning',
    'Trafikutrustning drift och underhåll av intelligenta transportsystem',
    'Underhåll av spår och befästningssystem', 'Byggledning, diverse system för belysningsanläggningar']) assert.equal(isItServiceText(text), false, text);
  for (const text of ['IT-konsulttjänster', 'IT-drift', 'Systemutveckling', 'Omvärlds- och IT-analystjänster',
    'Öppen programvara med tillhörande konsulttjänster', 'IT-säkerhet - Incidenthantering',
    'Vidareutveckling, support och underhåll för IT-system Vera']) assert.equal(isItServiceText(text), true, text);
});

test('Avropa months remain source labels; tender/award dates are not fabricated', () => {
  const html = htmlTable(['Ramavtalsområde', 'Fas', 'Annonseringsperiod', 'Tilldelningsbeslut', 'Avtalsstart'], [
    ['<a href="/upphandlingar/systemutveckling/">Systemutveckling</a>', 'F&#xF6;rberedelser', 'Januari 2027', 'November 2027', 'November 2027'],
    ['<a href="/upphandlingar/old/">IT-konsulttjänster</a>', 'Inväntar avtalsstart', '', '', 'December 2026'],
  ]);
  const result = parseAvropaPlans(html, undefined, fetched);
  assert.equal(result.items.length, 1); assert.equal(result.items[0].plannedAt, undefined);
  assert.equal(result.items[0].plannedPeriod, '2027-01'); assert.equal(result.items[0].startsPeriod, '2027-11');
  assert.equal(result.items[0].deadline, undefined); assert.equal(result.items[0].awardedAt, undefined);
  assert.match(result.items[0].dateNote, /Januari 2027/); assert.equal(result.items[0].kind, 'planned');
  assert.throws(() => parseAvropaPlans('<html>Maintenance</html>', undefined, fetched), /tabellen/);
});

test('Adda active DIS is qualification, not an open individual call-off', () => {
  const html = htmlTable(['Upphandling', 'Status', 'Sista datum för anbud', 'Planerad avtalsstart'], [
    ['<a href="/it-sakerhet/">IT-säkerhet Incidenthantering</a>', 'Aktivt DIS', '2040-11-30', '2024-12-07'],
    ['<a href="/av/">AV-produkter och tjänster</a>', 'Förstudie', '-', '2028-01-01'],
    ['<a href="/expired/">IT-konsulttjänster</a>', 'Aktivt DIS', '2020-01-01', '2018-01-01'],
  ]);
  const result = parseAddaPlans(html, fetched);
  assert.equal(result.items.length, 1); assert.equal(result.items[0].kind, 'qualification');
  assert.equal(result.items[0].deadline, '2040-11-30'); assert.deepEqual(result.items[0].cpv, []);
});

test('Value ranges never turn into upper-bound or midpoint exact values', () => {
  assert.deepEqual(parseSourceValue('50 - 100 Mkr', 1000000), { value: null, valueMin: 50000000, valueMax: 100000000, valueText: '50 - 100 Mkr' });
  assert.deepEqual(parseSourceValue('1,5 – 2,5 Mkr'), { value: null, valueMin: 1500000, valueMax: 2500000, valueText: '1,5 – 2,5 Mkr' });
  assert.equal(parseSourceValue('').value, null); assert.equal(parseSourceValue('ej fastställt').value, null);
  assert.equal(parseSourceValue('0').value, 0); assert.equal(parseSourceValue('6000000').value, 6000000);
});

test('Excel supports both date systems and rejects impossible ISO dates', () => {
  assert.equal(isoSourceDate(String(serial('2027-01-01'))), '2027-01-01');
  assert.equal(isoSourceDate(String(serial('2027-01-01', true)), true), '2027-01-01');
  assert.equal(isoSourceDate('2026-02-31'), undefined); assert.equal(isoSourceDate('Januari 2027'), undefined);
});

test('Stockholm parses publisher columns and retains estimates without fake deadlines', () => {
  const bytes = workbook([
    ['Planerade upphandlingar 2026-2028'], [],
    ['Inköpskategori', 'Beskrivning', 'Planerad start av upphandlingen', 'Avtalsstart', 'Uppskattat värde kr', 'Ansvarig Organisation', 'Ansvarig upphandlare'],
    ['IT & Kommunikation', 'IT-konsulttjänster', '2027-01-01', '2027-06-01', 6000000, 'Serviceförvaltningen', 'inkop@example.se'],
    ['IT & Kommunikation', 'IT-kringutrustning', '2027-01-01', '2027-06-01', 9000000, 'Serviceförvaltningen', ''],
  ], { shared: true });
  const result = parseStockholmPlans(bytes, 'https://upphandling.stockholm/plan.xlsx', fetched);
  assert.equal(result.inspected, 2); assert.equal(result.items.length, 1);
  const record = result.items[0];
  assert.equal(record.value, 6000000); assert.equal(record.currency, 'SEK'); assert.equal(record.plannedAt, '2027-01-01');
  assert.equal(record.buyer, 'Serviceförvaltningen, Stockholms stad'); assert.equal(record.buyerId, '');
  assert.equal(record.deadline, undefined); assert.equal(record.publishedAt, undefined); assert.equal(record.itEvidence.kind, 'publisher-category');
  assert.equal(record.sourcePeriod, undefined, 'The document scope must not override a dated row');
  assert.equal(record.details.find(detail => detail.label === 'Planens omfattning').value, '2026–2028');
  assert.match(record.scopeNote, /Serviceförvaltningen.*Köparhistorik.*ansvariga organisationen/);
  assert.deepEqual(record.cpv, []);
});

test('Stockholm preserves separate annual/contract periods and stable IDs across reordering and amount changes', () => {
  const headers = ['Inköpskategori', 'Beskrivning', 'Planerad start av upphandlingen', 'Avtalsstart', 'Uppskattat värde kr', 'Ansvarig Organisation'];
  const rows = [
    ['IT & Kommunikation', 'IT-konsulttjänster', '2026-01-01', '2026-06-01', 6000000, 'Serviceförvaltningen'],
    ['IT & Kommunikation', 'IT-konsulttjänster', '2027-01-01', '2027-06-01', 7000000, 'Serviceförvaltningen'],
    ['IT & Kommunikation', 'IT-konsulttjänster', '2027-01-01', '2028-06-01', 8000000, 'Serviceförvaltningen'],
  ];
  const first = parseStockholmPlans(workbook([['Planerade upphandlingar 2026–2028'], headers, ...rows, [...rows[0]]]), 'https://upphandling.stockholm/IT_2026.xlsx', fetched);
  assert.equal(first.inspected, 4);
  assert.equal(first.items.length, 3, 'Only the exact duplicate is collapsed; annual and contract periods stay separate');
  assert.equal(new Set(first.items.map(item => item.id)).size, 3);
  const reordered = rows.slice().reverse().map(row => row.map((value, index) => index === 4 ? value + 1000000 : value));
  const second = parseStockholmPlans(workbook([['Planerade upphandlingar 2026–2028'], [], [], headers, ...reordered]), 'https://upphandling.stockholm/renamed.xlsx', fetched);
  assert.deepEqual(first.items.map(item => item.id).sort(), second.items.map(item => item.id).sort());
  for (const item of second.items) {
    assert.equal(item.buyerId, '');
    assert.equal(item.valueScope, 'estimated');
    assert.equal(item.currency, 'SEK');
    assert.equal(item.publishedAt, undefined);
    assert.equal(item.deadline, undefined);
    assert.deepEqual(item.cpv, []);
  }
});

test('Stockholm keeps month precision, missing estimates, and the heading as a fallback only for undated rows', () => {
  const headers = ['Inköpskategori', 'Beskrivning', 'Planerad start av upphandlingen', 'Avtalsstart', 'Uppskattat värde kr', 'Ansvarig Organisation'];
  const dated = parseStockholmPlans(workbook([
    ['Planerade upphandlingar 2026-2028'], headers,
    ['IT & Kommunikation', 'IT-konsulttjänster', serial('2027-01-15'), serial('2027-06-20'), '', 'Serviceförvaltningen'],
  ], { dateFormat: 'yyyy-mm' }), 'https://upphandling.stockholm/IT_2026.xlsx', fetched).items[0];
  assert.equal(dated.plannedPeriod, '2027-01'); assert.equal(dated.startsPeriod, '2027-06');
  assert.equal(dated.plannedAt, undefined); assert.equal(dated.startsAt, undefined); assert.equal(dated.sourcePeriod, undefined);
  assert.equal(dated.value, null); assert.equal(dated.valueText, undefined); assert.equal(dated.currency, ''); assert.equal(dated.valueScope, 'unknown');
  const undatedRows = [headers, ['IT & Kommunikation', 'IT-konsulttjänster', '', '', '', 'Serviceförvaltningen']];
  const undated = parseStockholmPlans(workbook([['Planerade upphandlingar 2026-2028'], ...undatedRows]), 'https://upphandling.stockholm/IT_2026.xlsx', fetched).items[0];
  assert.equal(undated.sourcePeriod, '2026–2028');
  assert.equal(undated.plannedAt, undefined); assert.equal(undated.startsAt, undefined); assert.equal(undated.plannedPeriod, undefined);
  assert.equal(undated.publishedAt, undefined); assert.equal(undated.deadline, undefined); assert.deepEqual(undated.cpv, []);
  const noHeading = parseStockholmPlans(workbook(undatedRows), 'https://upphandling.stockholm/IT_2026.xlsx', fetched).items[0];
  assert.equal(noHeading.sourcePeriod, undefined, 'A year in the filename or fetchedAt is not plan metadata');
});

test('Stockholm document scope 2026–2028 never makes a specifically dated 2026 row match the 2028 filter', async () => {
  const { marketRecordYears, filterMarketRecords } = await import('../lib/data/market-filter.ts');
  const result = parseStockholmPlans(workbook([
    ['Planerade upphandlingar 2026-2028'],
    ['Inköpskategori', 'Beskrivning', 'Planerad start av upphandlingen', 'Avtalsstart', 'Uppskattat värde kr', 'Ansvarig Organisation'],
    ['IT & Kommunikation', 'IT-konsulttjänster', '2026-04-14', '2026-05-29', 6000000, 'Serviceförvaltningen'],
  ]), 'https://upphandling.stockholm/IT_2026.xlsx', fetched);
  assert.deepEqual(marketRecordYears(result.items[0]), [2026]);
  const filters = { query: '', source: 'all', kind: 'all', year: '2028', cpv: '72', minValue: '', maxValue: '', includeUnknown: true, includeUnclassified: true };
  assert.equal(filterMarketRecords(result.items, filters).length, 0);
  assert.equal(filterMarketRecords(result.items, { ...filters, year: '2026' }).length, 1);
});

test('Stockholm mixed software/service estimates retain their whole-row scope without inventing a consulting share', () => {
  const record = parseStockholmPlans(workbook([
    ['Planerade upphandlingar 2026-2028'],
    ['Inköpskategori', 'Beskrivning', 'Planerad start av upphandlingen', 'Avtalsstart', 'Uppskattat värde kr', 'Ansvarig Organisation'],
    ['IT & Kommunikation', 'ILS-webb - programvara gällande licenser, support, underhåll och uppgraderingar', '2027-06-01', '2028-06-01', 16500000, 'Stadsledningskontoret'],
  ]), 'https://upphandling.stockholm/IT_2026.xlsx', fetched).items[0];
  assert.equal(record.value, 16500000); assert.equal(record.valueScope, 'estimated'); assert.equal(record.currency, 'SEK');
  assert.match(record.scopeNote, /hela planposten.*enskild leverantörs andel/);
  assert.match(record.scopeNote, /Blandad leverans.*separat konsultandel eller tjänsteandel anges inte/);
  assert.match(record.dateNote, /inte en annons eller en fastställd sista anbudsdag/);
  assert.equal(record.details.find(detail => detail.label === 'Källrad').value, 'Plan, rad 3');
  assert.equal(record.buyerId, ''); assert.deepEqual(record.cpv, []);
});

test('Trafikverket retains declared CPV, intervals and planned deadlines, excluding withdrawn/non-IT rows', () => {
  const headers = ['JournalID', 'Benämning upphandling', 'Beskrivning upphandling', 'CPV kod', 'Planerad annonseringsstart', 'Planerad sista anbudsdag', 'Planerad avtalsstart', 'Bedömd kostnad, miljoner SEK', 'Status på uppgifter, planering', 'Information', 'Upphandlingstyp/Avtalstyp'];
  const bytes = workbook([
    ['Inköpstidsplan Uppdateringsdatum: 2026-11-30'], headers,
    ['42', 'Planerat DIS för tekniska konsulter', 'Blandat konsultuppdrag', '71311200-3 Konsulter, 72000000-5 IT-tjänster', serial('2027-01-01'), serial('2027-02-01'), serial('2027-02-01'), '50 - 100 Mkr', 'Osäker', '', 'Dynamiskt inköpssystem - DIS'],
    ['43', 'IT-konsulttjänster', '', '72000000-5', 46388, 46419, 46419, '10 - 25 Mkr', 'Säker', 'Utgått', ''],
    ['44', 'Underhåll av trafiksystem', 'Stöd för diverse system', '45262600-7', 46388, 46419, 46419, '25 - 50 Mkr', 'Säker', '', ''],
  ]);
  const result = parseTrafikverketPlans(bytes, 'https://bransch.trafikverket.se/plan.xlsx', fetched);
  assert.equal(result.inspected, 3); assert.equal(result.items.length, 1); assert.equal(result.sourceUpdatedAt, '2026-11-30');
  const record = result.items[0];
  assert.equal(record.kind, 'planned'); assert.equal(record.deadline, undefined); assert.equal(record.plannedAt, '2027-01-01');
  assert.equal(record.value, null); assert.equal(record.valueMin, 50000000); assert.equal(record.valueMax, 100000000);
  assert.deepEqual(record.cpv, ['71311200', '72000000']); assert.equal(record.itEvidence.kind, 'cpv');
  assert.match(record.scopeNote, /hela planposten/); assert.match(record.valueText, /hela planposten/);
  assert.equal(record.details.find(x => x.label === 'Planerad sista anbudsdag').value, '2027-02-01');
});

test('Trafikverket month-formatted Excel cells retain month precision, not the serial first day', () => {
  const bytes = workbook([
    ['JournalID', 'Benämning upphandling', 'Beskrivning upphandling', 'CPV kod', 'Planerad annonseringsstart', 'Planerad sista anbudsdag', 'Planerad avtalsstart'],
    ['42', 'IT-konsulttjänster', '', '72000000-5 IT-tjänster', serial('2027-01-01'), serial('2027-02-01'), serial('2027-03-01')],
  ], { dateFormat: '[$-10409]yyyy\\-mm' });
  const record = parseTrafikverketPlans(bytes, 'https://bransch.trafikverket.se/plan.xlsx', fetched).items[0];
  assert.equal(record.plannedAt, undefined); assert.equal(record.startsAt, undefined); assert.equal(record.deadline, undefined);
  assert.equal(record.plannedPeriod, '2027-01'); assert.equal(record.startsPeriod, '2027-03');
  assert.equal(record.details.find(x => x.label === 'Planerad sista anbudsdag').value, '2027-02');
});

test('Avropa staffing requires an explicit IT part and identifies the mixed scope', () => {
  const html = htmlTable(['Ramavtalsområde', 'Fas', 'Annonseringsperiod', 'Tilldelningsbeslut', 'Avtalsstart'], [
    ['<a href="/upphandlingar/bemanning/">Bemanningstjänster</a>', 'Planerad', '', '', ''],
  ]);
  assert.equal(parseAvropaPlans(html, undefined, fetched).items.length, 0);
  const rss = '<rss><channel><item><link>https://www.avropa.se/upphandlingar/bemanning/</link><description>Nuvarande delområde IT-tjänster upp till 1000 timmar löper ut 2029. Nuvarande delområde Kontorstjänster löper ut 2029.</description></item></channel></rss>';
  const record = parseAvropaPlans(html, rss, fetched).items[0];
  assert.match(record.itEvidence.text, /IT-tjänster/); assert.doesNotMatch(record.itEvidence.text, /Kontorstjänster/);
  assert.match(record.scopeNote, /även kontorstjänster/); assert.deepEqual(record.cpv, []);
});

test('Malformed XLSX/schema errors cannot masquerade as zero matching procurements', () => {
  assert.throws(() => readPublicXlsx(strToU8('<html>Blocked</html>')));
  assert.throws(() => parseStockholmPlans(workbook([['changed headings']]), 'https://example.se/a.xlsx', fetched), /rubriker/);
  assert.deepEqual(publicLinks('<a href="javascript:alert(1)">bad</a><a href="/file.xlsx?a=1&amp;b=2">Plan</a>', 'https://example.se/'), [{ url: 'https://example.se/file.xlsx?a=1&b=2', text: 'Plan' }]);
});
