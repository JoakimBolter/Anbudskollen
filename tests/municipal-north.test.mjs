import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const js = async path => stripTypeScriptTypes(await readFile(new URL(path, import.meta.url), 'utf8'));
const parserUrl = new URL('../lib/data/source-parsers.ts', import.meta.url).href;
const filterUrl = new URL('../lib/data/market-filter.ts', import.meta.url).href;
const coreUrl = moduleUrl((await js('../lib/data/municipal-core.ts')).replace("from './source-parsers'", `from '${parserUrl}'`).replace("from './market-filter'", `from '${filterUrl}'`));
const { marketRecordYears } = await import(filterUrl);
const source = (await js('../lib/data/municipal-north.ts')).replace("from './municipal-core'", `from '${coreUrl}'`).replace("from './source-parsers'", `from '${parserUrl}'`);
const { parseSollentunaPlans, parseTabyPlans, parseVallentunaPlans, NORTH_PLAN_URLS } = await import(moduleUrl(source));

const fetched = '2026-12-03T08:00:00.000Z';
const table = rows => `<table><tbody><tr><td><strong>Upphandling</strong></td><td>Planerad annonsering</td></tr>${rows.map(([title, period]) => `<tr><td>${title}</td><td>${period}</td></tr>`).join('')}</tbody></table>`;
const taby = rows => `<h1>Aktuella och planerade upphandlingar</h1><h2>Planerade upphandlingar</h2><h3>IT och kommunikation</h3>${table(rows)}<h2>Tips och checklistor</h2>`;

test('Sollentuna preserves multi-year planning precision and original source without invented CPV or value', () => {
  const html = `<nav><ul><li>IT-konsulter i navigationen</li></ul></nav><h1>Planerade upphandlingar 2026/2027</h1><h2>Bygg- och anläggningsprojekt</h2><ul><li>Byggkonsulter</li></ul><h2>IT och tekniska tj&auml;nster</h2><ul><li>Serverdrift.</li></ul><h2>Vård och omsorg</h2><ul><li>Äldreboende</li></ul><span>Sidan uppdaterades</span><time datetime="2026-11-02">2 november 2026</time>`;
  const result = parseSollentunaPlans(html, fetched);
  assert.equal(result.inspected, 1);
  assert.equal(result.items.length, 1);
  assert.equal(result.sourceUpdatedAt, '2026-11-02');
  const row = result.items[0];
  assert.equal(row.title, 'Serverdrift.');
  assert.equal(row.buyerId, '2120000134');
  assert.equal(row.sourceUrl, NORTH_PLAN_URLS.sollentuna);
  assert.equal(row.originalLinks[0].url, NORTH_PLAN_URLS.sollentuna);
  assert.equal(row.value, null);
  assert.deepEqual(row.cpv, []);
  assert.equal(row.sourcePeriod, undefined);
  assert.equal(row.plannedPeriod, '2026/2027');
  assert.deepEqual(marketRecordYears(row), [2026, 2027]);
  assert.equal(row.plannedAt, undefined);
  assert.equal(row.deadline, undefined);
  assert.match(row.dateNote, /2026\/2027/);
});

test('Täby excludes ambiguous system and hardware purchases while validating the plan tables', () => {
  const result = parseTabyPlans(taby([
    ['IT-system för elevhälsan', 'Q3 2026'], ['Server och nät', 'Q3 2026'],
    ['Verksamhetsystem till avfallsverksamheten', 'Q3 2026'], ['Skrivarpartern', 'Q4 2026'],
  ]), fetched);
  assert.equal(result.inspected, 4);
  assert.equal(result.items.length, 0);
});

test('A dated service plan retains its quarter and year without becoming an open tender', () => {
  const result = parseTabyPlans(taby([['IT-drift och systemutveckling', 'Q3 2026']]), fetched);
  const row = result.items[0];
  assert.equal(row.kind, 'planned');
  assert.equal(row.sourcePeriod, '2026');
  assert.equal(row.plannedPeriod, 'Q3 2026');
  assert.deepEqual(marketRecordYears(row), [2026]);
  assert.equal(row.plannedAt, undefined);
  assert.equal(row.publishedAt, undefined);
  assert.equal(row.deadline, undefined);
  assert.match(row.dateNote, /Q3 2026/);
  assert.equal(row.buyerId, '2120000118');
  assert.equal(row.sourceUrl, NORTH_PLAN_URLS.taby);
});

test('Vallentuna accepts a verified zero-IT list and rejects missing or changed source markup', () => {
  const result = parseVallentunaPlans('<h1>Planerade upphandlingar</h1><h2>Planerade upphandlingar</h2><ul><li>Vassklippning</li><li>Skogsvård</li></ul><h2>Kontakt</h2><ul><li>IT-konsulttjänster i sidfoten</li></ul>', fetched);
  assert.equal(result.inspected, 2);
  assert.equal(result.items.length, 0);
  assert.throws(() => parseVallentunaPlans('<h1>Planerade upphandlingar</h1><h2>Planerade upphandlingar</h2><p>Tillfälligt avbrott</p>', fetched), /planlista saknas/);
  assert.throws(() => parseVallentunaPlans('<h1>Service unavailable</h1>', fetched), /planrubrik/);
  assert.throws(() => parseTabyPlans(taby([['IT-konsulttjänster', '2027']]).replace('Planerad annonsering', 'Budget'), fetched), /kolumnrubriker/);
  assert.throws(() => parseSollentunaPlans('<h1>Planerade upphandlingar 2027</h1><h2>IT och tekniska tjänster</h2><ul></ul>', fetched), /läsbara rader/);
});

test('Undated Vallentuna services carry no inferred year or deadline and IDs remain stable', () => {
  const html = '<h1>Planerade upphandlingar</h1><h2>Planerade upphandlingar</h2><ul><li>IT-konsulttjänster</li></ul>';
  const first = parseVallentunaPlans(html, fetched).items[0];
  const later = parseVallentunaPlans(html, '2027-01-03T08:00:00.000Z').items[0];
  assert.equal(first.id, later.id);
  assert.equal(first.sourcePeriod, undefined);
  assert.equal(first.plannedAt, undefined);
  assert.equal(first.deadline, undefined);
  assert.equal(first.kind, 'planned');
  assert.equal(first.buyerId, '2120000027');
  assert.equal(first.originalLinks[0].url, NORTH_PLAN_URLS.vallentuna);
});
