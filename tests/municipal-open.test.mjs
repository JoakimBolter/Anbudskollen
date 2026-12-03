import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, nextResolve) {
  try { return nextResolve(specifier, context); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    throw error;
  }
} });
const { parseEAvropMunicipal, parseTendSignMunicipal, loadEAvropMunicipal, OPEN_MUNICIPAL_CONFIGS } = await import('../lib/data/municipal-open-sources.ts');
const fetched = '2026-12-03T10:00:00Z';
const config = id => OPEN_MUNICIPAL_CONFIGS.find(row => row.id === id && row.phase === 'open');
const title = (text, id = 1, type = 'upphandling') => `<a href="/Lidingostad/visa/${type}.aspx?id=${id}">${text}</a>`;
const table = (headers, rows, extra = '') => `<table id="mainContent_tenderGridView"><tr>${headers.map(s => `<th>${s}</th>`).join('')}</tr>${rows.map(row => `<tr>${row.map(s => `<td>${s}</td>`).join('')}</tr>`).join('')}${extra}</table>`;
const openHeaders = ['Rubrik', 'Publicerad', 'Område', 'Anbud-/Ansökningsdag'];
const planCell = (text, id, description = '') => `<span class="link">${text}</span><div id="des_${id}" class="dialogue"><div class="dialogueHeader">${text}</div><div class="dialogueBody"><table><tr><td>${description}</td></tr><tr><td>Skicka mig ett e-mail <input type="submit" value="Ja tack" /></td></tr></table></div></div>`;

test('eAvrop preserves RFI, DIS, original links and declared unordered mixed CPV', () => {
  const parsed = parseEAvropMunicipal(table(openHeaders, [
    [title('Verksamhetssystem för avfall och VA', 4746, 'RFI'), '2026-11-25', '72000000: IT-tjänster', '2026-12-09'],
    [title('Planerings- och ruttoptimeringssystem', 75345), '2026-11-15', '30196000: Planeringssystem</br>72000000: IT-tjänster', '2026-12-15'],
    [title('DIS specialistkonsulter IT', 44), '2026-02-04', '72000000: IT-tjänster', 'anbud kan<br>lämnas löpande'],
    [title('Nätverksprodukter', 55), '2026-11-11', '32420000: Nätutrustning', '2027-01-11'],
    [title('IT-konsulttjänster', 56), '2026-01-01', '72000000: IT-tjänster', '2026-11-30'],
  ]), config('lidingo'), fetched);
  assert.equal(parsed.inspected, 5); assert.equal(parsed.items.length, 3);
  assert.equal(parsed.items[0].kind, 'dialogue');
  assert.equal(parsed.items[0].sourceUrl, 'https://www.e-avrop.com/Lidingostad/visa/RFI.aspx?id=4746');
  assert.equal(parsed.items[0].discoveryUrl, config('lidingo').officialUrl);
  assert.equal(parsed.items[0].deadline, '2026-12-09');
  assert.match(parsed.items[0].dateNote, /sista svarsdag/);
  assert.deepEqual(parsed.items[1].cpv, ['30196000', '72000000']);
  assert.match(parsed.items[1].scopeNote, /Ingen huvudkod/);
  assert.equal(parsed.items[1].value, null); assert.equal(parsed.items[1].currency, '');
  assert.equal(parsed.items[2].kind, 'qualification'); assert.equal(parsed.items[2].deadline, undefined);
  assert.equal(parsed.items[1].buyerId, '2120000191');
  assert.equal(parsed.items[1].originalLinks[1].url, config('lidingo').officialUrl);
});

test('eAvrop nested plan tables preserve description and quarter; old plans are flagged', () => {
  const planned = OPEN_MUNICIPAL_CONFIGS.find(row => row.id === 'sigtuna' && row.phase === 'planned');
  const parsed = parseEAvropMunicipal(table(['Rubrik', 'cpv-kod', 'Planerad'], [
    [planCell('Verksamhetssystem för social omsorg', 100, 'Systemstöd med support och underhåll'), '72000000: IT-tjänster', 'Kvartal 1 2027'],
    [planCell('Fastighetssystem', 101), '48421000: Fastighetssystem; 72212420: Systemtjänster', 'Quarter 2 2026'],
    [planCell('Vattenledningar', 102), '45232150: Byggnation', 'Kvartal 1 2027'],
  ]), planned, fetched);
  assert.equal(parsed.inspected, 3); assert.equal(parsed.items.length, 2);
  const [future, previous] = parsed.items;
  assert.equal(future.title, 'Verksamhetssystem för social omsorg');
  assert.equal(future.description, 'Systemstöd med support och underhåll');
  assert.equal(future.plannedPeriod, '2027-Q1'); assert.equal(future.plannedAt, undefined);
  assert.equal(future.deadline, undefined); assert.equal(future.kind, 'planned');
  assert.equal(future.noticeId, 'e-avrop:plan:100');
  assert.equal(previous.plannedPeriod, '2026-Q2'); assert.match(previous.dateNote, /har passerat/);
  assert.doesNotMatch(future.description, /Skicka mig/);
});

test('Norrtälje portal keeps the actual procuring entity without assigning municipal orgnr to its companies', () => {
  const headers = ['Rubrik', 'Publicerad', 'Organisation', 'Område', 'Anbud-/Ansökningsdag'];
  const parsed = parseEAvropMunicipal(table(headers, [
    [title('IT-drift', 10), '2026-12-01', 'Norrtälje vatten och avfall AB', '72000000: IT', '2027-01-12'],
    [title('IT-drift', 11), '2026-12-01', 'Norrtälje kommun', '72000000: IT', '2027-01-12'],
  ]), config('norrtalje'), fetched);
  assert.equal(parsed.items[0].buyer, 'Norrtälje vatten och avfall AB'); assert.equal(parsed.items[0].buyerId, '');
  assert.equal(parsed.items[1].buyerId, '2120000217');
  assert.notEqual(parsed.items[0].id, parsed.items[1].id);
});

test('A readable non-IT list is zero; missing/challenged schema is a failure', () => {
  assert.equal(parseEAvropMunicipal(table(openHeaders, [[title('LOV Hemtjänst'), '2020-03-19', '85310000: Socialt arbete', 'anbud kan lämnas löpande']], '<tr class="footerNeutral"><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td><td>&nbsp;</td></tr>'), config('vaxholm'), fetched).items.length, 0);
  assert.throws(() => parseEAvropMunicipal('<html>Verify browser</html>', config('vaxholm'), fetched), /tabell/);
  assert.throws(() => parseEAvropMunicipal(table(['New schema'], [['IT-drift']]), config('vaxholm'), fetched), /kolumnrubriker/);
});

test('TendSign text evidence is explicit and original list navigation is disclosed', () => {
  const html = `<table id="ctl00_Body_Publications_dgrd_Publications"><tr><td colspan="4">Sida 1 av 1 Totalt antal träffar: 2</td></tr><tr><td>Titel</td><td>Upphandlande enhet</td><td>Annonserings datum</td><td>Sista datum</td></tr>
    <tr><td><a href="javascript:__doPostBack('title','')">IT-Säkerhetsövervakningstjänst</a></td><td>Sundbybergs kommun</td><td>2026-11-16</td><td>Fredag 2026-12-18</td></tr>
    <tr><td>Auktorisation Digitala parkeringstjänster</td><td>Sundbybergs kommun</td><td>2024-02-07</td><td>Ansökan kan lämnas löpande</td></tr></table>`;
  const parsed = parseTendSignMunicipal(html, config('sundbyberg'), fetched);
  assert.equal(parsed.inspected, 2); assert.equal(parsed.items.length, 1);
  const record = parsed.items[0];
  assert.deepEqual(record.cpv, []); assert.equal(record.itEvidence.kind, 'text');
  assert.equal(record.sourceUrl, config('sundbyberg').url); assert.equal(record.buyerId, '2120000175');
  assert.equal(record.discoveryUrl, config('sundbyberg').officialUrl);
  assert.equal(record.deadline, '2026-12-18'); assert.equal(record.value, null);
  assert.match(record.details.find(row => row.label === 'Öppna originalannons').value, /klicka/);
  assert.equal(parsed.partial, false);
  assert.throws(() => parseTendSignMunicipal('<html>Sign in</html>', config('sundbyberg'), fetched), /tabell/);
});

test('eAvrop follows only displayed read-only pagination and keeps a partial result on failure', async () => {
  const pager = '<tr><td colspan="4"><span>1</span><a href="javascript:__doPostBack(\'ctl00$mainContent$tenderGridView\',\'Page$2\')">2</a></td></tr>';
  const first = '<input type="hidden" name="__VIEWSTATE" value="public-page-state"/>' + table(openHeaders, [[title('IT-drift', 1), '2026-12-01', '72000000: IT', '2027-01-12']], pager);
  const second = table(openHeaders, [[title('IT-konsulttjänster', 2), '2026-12-01', '72000000: IT', '2027-01-12']]);
  const originalFetch = globalThis.fetch; let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    assert.equal(String(url), config('lidingo').url); assert.equal(init.redirect, 'manual');
    if (init.method === 'POST') { const data = new URLSearchParams(init.body); assert.equal(data.get('__EVENTARGUMENT'), 'Page$2'); assert.equal(data.get('__EVENTTARGET'), 'ctl00$mainContent$tenderGridView'); }
    return new Response(init.method === 'POST' ? second : first, { headers: { 'Content-Type': 'text/html' } });
  };
  try {
    const parsed = await loadEAvropMunicipal(config('lidingo'), fetched);
    assert.equal(calls, 2); assert.equal(parsed.items.length, 2); assert.equal(parsed.inspected, 2); assert.equal(parsed.partial, false);
    globalThis.fetch = async (url, init) => init.method === 'POST' ? new Response('Blocked', { status: 403 }) : new Response(first, { headers: { 'Content-Type': 'text/html' } });
    const partial = await loadEAvropMunicipal(config('lidingo'), fetched);
    assert.equal(partial.items.length, 1); assert.equal(partial.partial, true); assert.match(partial.warnings[0], /Fler annonser/);
  } finally { globalThis.fetch = originalFetch; }
});
