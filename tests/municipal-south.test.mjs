import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { zipSync, strToU8 } from 'fflate';

// App modules use the bundler's extensionless relative TypeScript imports.
registerHooks({ resolve(specifier, context, nextResolve) {
  try { return nextResolve(specifier, context); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    throw error;
  }
} });
const { parseHuddingePlans, parseNynashamnRegister, nynashamnWorkbookLink, SOUTH_MUNICIPAL_ADAPTERS } = await import('../lib/data/municipal-south.ts');

const fetched = '2026-12-03T10:00:00Z';
const file = 'https://nynashamn.se/download/public/Avtalslista%202026-10.xlsx';
const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function register(rows, format = '') {
  return zipSync({
    'xl/workbook.xml': strToU8('<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Fordon, varor, IT &amp; Livsmedel" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/styles.xml': strToU8(`<styleSheet><numFmts><numFmt numFmtId="164" formatCode="${xml(format)}"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>`),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${rows.map((row, i) => `<row r="${i + 1}">${row.map((cell, j) => {
      const ref = `${String.fromCharCode(65 + j)}${i + 1}`;
      return typeof cell === 'number' ? `<c r="${ref}" s="1"><v>${cell}</v></c>` : `<c r="${ref}" t="inlineStr"><is><t>${xml(cell ?? '')}</t></is></c>`;
    }).join('')}</row>`).join('')}</sheetData></worksheet>`),
  });
}
const headers = ['Uppgiftens namn', 'Etiketter', 'Startdatum', 'Förfallodatum', 'Status'];
const huddinge = titles => `<h3><a href="#it">IT och telekom</a></h3><div><h4>Planerade upphandlingar 2026–2027</h4><ul>${titles.map(title => `<li><span>${xml(title)}</span></li>`).join('')}</ul></div><h3>Livsmedel</h3><h4>Planerade upphandlingar 2026–2027</h4><ul><li>IT-konsulter som felaktigt ligger i en annan lista</li></ul>`;

test('Huddinge keeps the category period, direct source links and only service evidence', () => {
  const parsed = parseHuddingePlans(huddinge(['Elektronisk signeringstjänst', 'AI-plattform', 'Kassasystem', 'Kommunikation- och säkerhetsprodukter', 'IT-konsulttjänster']), fetched);
  assert.equal(parsed.inspected, 5);
  assert.deepEqual(parsed.items.map(item => item.title), ['Elektronisk signeringstjänst', 'IT-konsulttjänster']);
  const record = parsed.items[0];
  assert.equal(record.kind, 'planned');
  assert.equal(record.plannedPeriod, '2026–2027');
  assert.equal(record.plannedAt, undefined);
  assert.equal(record.deadline, undefined);
  assert.equal(record.value, null);
  assert.deepEqual(record.cpv, []);
  assert.equal(record.sourceUrl, 'https://www.huddinge.se/upphandlingar#it');
  assert.equal(record.buyerId, '2120000068');
  assert.equal(record.itEvidence.kind, 'publisher-category');
});

test('Huddinge schema failure is distinct from a correctly parsed list with no IT services', () => {
  assert.throws(() => parseHuddingePlans('<html>Maintenance</html>', fetched), /rubriken/);
  assert.throws(() => parseHuddingePlans(huddinge(['IT-konsulter']).replace('2026–2027', 'okänd'), fetched), /planperiod/);
  assert.throws(() => parseHuddingePlans(huddinge([]), fetched), /tom lista/);
  const parsed = parseHuddingePlans(huddinge(['Kassasystem', 'AI-plattform']), fetched);
  assert.equal(parsed.inspected, 2);
  assert.equal(parsed.items.length, 0);
});

test('Nynäshamn generic task dates and status never become an open tender or an expiry date', () => {
  const parsed = parseNynashamnRegister(register([
    headers,
    ['Digital Plattform - IT-drift, förvaltning och support', 'KONTRAKT', '2027-01-02', '2028-01-02', 'Ej påbörjat'],
    ['IT-tjänst säkra meddelanden och säkra möten', 'DIREKTUPPHANDLING', '', '', 'Pågår'],
    ['IT-konsulttjänster', '', '', '', 'Slutförd'],
    ['Rekonditionerade datorer', 'RAMAVTAL', '', '', 'Ej påbörjat'],
  ]), file, fetched);
  assert.equal(parsed.inspected, 4);
  assert.equal(parsed.items.length, 2);
  for (const record of parsed.items) {
    assert.equal(record.kind, 'signal');
    for (const key of ['plannedAt', 'plannedPeriod', 'deadline', 'startsAt', 'endsAt', 'awardedAt', 'publishedAt', 'suppliers']) assert.equal(record[key], undefined, key);
    assert.equal(record.value, null);
    assert.equal(record.sourcePeriod, '2026-10');
    assert.deepEqual(record.cpv, []);
    assert.equal(record.documentUrl, file);
  }
  const details = parsed.items[0].details;
  assert.equal(details.find(row => row.label === 'Startdatum (källfält)').value, '2027-01-02');
  assert.equal(details.find(row => row.label === 'Förfallodatum (källfält)').value, '2028-01-02');
  assert.equal(details.find(row => row.label === 'Status (uppgift i källan)').value, 'Ej påbörjat');
});

test('Nynäshamn supports explicit technical consultancy and SaaS, not broad category membership', () => {
  const titles = ['Konsultstöd knutet till Unit4 ERP med tillhörande integrationer', 'Löne- och PA-system som tjänst',
    'HR- och lönesystem som tjänst', 'Förvaltning, support och vidareutveckling av extern- och internwebb i sitevisionmiljö',
    'Konferensrum som tjänst', 'Fastighetssystem', 'FME-licenser', 'Dataskyddsombud som tjänst'];
  const parsed = parseNynashamnRegister(register([headers, ...titles.map(title => [title, '', '', '', 'Ej påbörjat'])]), file, fetched);
  assert.deepEqual(parsed.items.map(item => item.title), titles.slice(0, 4));
});

test('Nynäshamn displayed month precision survives Excel serial dates', () => {
  const serial = (Date.parse('2027-01-01T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000;
  const record = parseNynashamnRegister(register([headers, ['IT-drift', 'KONTRAKT', serial, serial, 'Ej påbörjat']], 'yyyy-mm'), file, fetched).items[0];
  assert.equal(record.details.find(row => row.label === 'Startdatum (källfält)').value, '2027-01');
  assert.equal(record.plannedAt, undefined);
});

test('Nynäshamn refuses unrecognized schema/status, files and ambiguous download links', () => {
  assert.throws(() => parseNynashamnRegister(register([['new format']]), file, fetched), /kolumnrubriker/);
  assert.throws(() => parseNynashamnRegister(register([headers, ['IT-drift', '', '', '', 'NEW']]), file, fetched), /status/);
  assert.throws(() => parseNynashamnRegister(strToU8('<html>Blocked</html>'), file, fetched));
  assert.throws(() => parseNynashamnRegister(register([headers]), 'https://evil.example/Avtalslista.xlsx', fetched), /officiell/);
  assert.throws(() => nynashamnWorkbookLink('<a href="https://evil.example/Avtalslista.xlsx">Befintliga avtal</a>'), /entydig/);
  assert.throws(() => nynashamnWorkbookLink('<a href="/download/a.xlsx">Befintliga avtal</a><a href="/download/b.xlsx">Befintliga avtal</a>'), /entydig/);
  assert.equal(nynashamnWorkbookLink(`<a href="${file}">Aktuella och kommande upphandlingar samt befintliga avtal</a>`), file);
});

test('Nynäshamn loader follows the file currently linked by the municipal page', async () => {
  const originalFetch = globalThis.fetch;
  const nextFile = 'https://nynashamn.se/download/new/Avtalslista%202027-01.xlsx';
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    assert.equal(init.redirect, 'manual');
    if (String(url).endsWith('/upphandling-och-inkop')) return new Response(`<a href="${nextFile}">Aktuella och kommande upphandlingar samt befintliga avtal</a>`, { headers: { 'Content-Type': 'text/html' } });
    assert.equal(String(url), nextFile);
    return new Response(register([headers, ['IT-drift', 'KONTRAKT', '', '', 'Ej påbörjat']]));
  };
  try {
    const batch = await SOUTH_MUNICIPAL_ADAPTERS.find(adapter => adapter.municipalityId === 'nynashamn').load();
    assert.equal(calls.length, 2);
    assert.equal(batch.source.status, 'ok');
    assert.equal(batch.items[0].sourcePeriod, '2027-01');
    assert.match(batch.source.message, /upphandlingsfas oklar/);
  } finally { globalThis.fetch = originalFetch; }
});
