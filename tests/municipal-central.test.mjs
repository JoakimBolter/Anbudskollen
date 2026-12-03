import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { zipSync, strToU8 } from 'fflate';
registerHooks({ resolve(specifier, context, nextResolve) {
  try { return nextResolve(specifier, context); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    throw error;
  }
} });
const { parseOsterakerPlans, CENTRAL_MUNICIPAL_ADAPTERS, OSTERAKER_PLAN_URL } = await import('../lib/data/municipal-central.ts');
const fetched = '2026-12-03T10:00:00Z';
const documentUrl = 'https://www.osteraker.se/download/public/Inkoppsplan.xlsx';
const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function workbook(rows, format = '') {
  return zipSync({
    'xl/workbook.xml': strToU8('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Plan" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/styles.xml': strToU8(`<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${xml(format)}"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${rows.map((row, i) => `<row r="${i + 1}">${row.map((cell, j) => {
      const ref = `${String.fromCharCode(65 + j)}${i + 1}`;
      return typeof cell === 'number' ? `<c r="${ref}" s="1"><v>${cell}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${xml(cell ?? '')}</t></is></c>`;
    }).join('')}</row>`).join('')}</sheetData></worksheet>`),
  });
}
const headers = ['Nämnd', 'Upphandling', 'Startdatum', 'Upphandlingstyp'];

test('Österåker preserves source quarter and flags old plans; generic system purchases remain unclassified', () => {
  const parsed = parseOsterakerPlans(workbook([
    ['Upphandling- och inköpsplan 2025-2026'], headers,
    ['KSF Kommunikation', 'Webbyrå', '2025Q4', 'Direktupphandling'],
    ['KSF IT', 'IT-konsulttjänster', '2027 Q1', 'Upphandling'],
    ['VON', 'Verksamhetssystem Vård och omsorg', '2025Q3', 'Upphandling'],
    ['KSF HR', 'Rekryteringssystem', '2026', 'Direktupphandling'],
    ['KSF IT', 'Uppgradera tekniken i Fullmäktige Salen', '2025Q3', 'Direktupphandling'],
  ]), documentUrl, fetched);
  assert.equal(parsed.inspected, 5); assert.equal(parsed.items.length, 2);
  const [old, upcoming] = parsed.items;
  assert.equal(old.title, 'Webbyrå'); assert.equal(old.kind, 'planned'); assert.equal(old.plannedPeriod, '2025-Q4');
  assert.match(old.dateNote, /har passerat/); assert.equal(old.plannedAt, undefined); assert.equal(old.deadline, undefined);
  assert.equal(old.sourceUrl, OSTERAKER_PLAN_URL); assert.equal(old.documentUrl, documentUrl);
  assert.equal(old.buyerId, '2120002890'); assert.equal(old.value, null); assert.deepEqual(old.cpv, []);
  assert.equal(old.itEvidence.kind, 'text'); assert.equal(upcoming.plannedPeriod, '2027-Q1');
  assert.doesNotMatch(upcoming.dateNote, /har passerat/);
});

test('Österåker numeric Excel dates respect publisher month precision and schema errors fail', () => {
  const serial = (Date.parse('2027-02-01T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000;
  const record = parseOsterakerPlans(workbook([headers, ['IT', 'IT-drift', serial, 'Upphandling']], 'yyyy-mm'), documentUrl, fetched).items[0];
  assert.equal(record.plannedAt, undefined); assert.equal(record.plannedPeriod, '2027-02');
  assert.throws(() => parseOsterakerPlans(workbook([['changed']]), documentUrl, fetched), /kolumner/);
  assert.throws(() => parseOsterakerPlans(strToU8('<html>Challenge</html>'), documentUrl, fetched));
  assert.equal(parseOsterakerPlans(workbook([headers, ['IT', 'Rekryteringssystem', '2026', 'Upphandling']]), documentUrl, fetched).items.length, 0);
});

test('Österåker follows the current officially linked file and rejects ambiguous replacement files', async () => {
  const originalFetch = globalThis.fetch, calls = [];
  const file = 'https://www.osteraker.se/download/new/INK%C3%96PSPLAN%202027.xlsx';
  globalThis.fetch = async (url, init) => {
    calls.push(String(url)); assert.equal(init.redirect, 'manual');
    return String(url) === OSTERAKER_PLAN_URL
      ? new Response(`<a href="${file}">Upphandling- och inköpsplan 2027</a>`, { headers: { 'Content-Type': 'text/html' } })
      : new Response(workbook([headers, ['IT', 'IT-konsulttjänster', '2027', 'Upphandling']]));
  };
  try {
    const batch = await CENTRAL_MUNICIPAL_ADAPTERS[0].load();
    assert.equal(batch.source.status, 'ok'); assert.deepEqual(calls, [OSTERAKER_PLAN_URL, file]); assert.equal(batch.items[0].documentUrl, file);
    globalThis.fetch = async () => new Response(`<a href="${file}">Inköpsplan</a><a href="https://www.osteraker.se/another.xlsx">Inköpsplan</a>`, { headers: { 'Content-Type': 'text/html' } });
    const failed = await CENTRAL_MUNICIPAL_ADAPTERS[0].load();
    assert.equal(failed.source.status, 'error'); assert.equal(failed.items.length, 0); assert.match(failed.source.message, /entydigt/);
  } finally { globalThis.fetch = originalFetch; }
});
