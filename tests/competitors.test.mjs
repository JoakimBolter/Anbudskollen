import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

// Test the actual source with Node's TypeScript erasure, resolving the existing
// extensionless cache/UHM imports without adding a test-only runtime dependency.
const js = async path => stripTypeScriptTypes(await readFile(new URL(path, import.meta.url), 'utf8'));
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const requestCacheUrl = moduleUrl(await js('../lib/data/request-cache.ts'));
const cacheUrl = moduleUrl((await js('../lib/data/cache.ts')).replace("from './request-cache'", `from '${requestCacheUrl}'`));
const uhmUrl = moduleUrl((await js('../lib/data/uhm.ts')).replace("from './cache'", `from '${cacheUrl}'`));
const source = (await js('../lib/data/competitors.ts')).replace("from './cache'", `from '${cacheUrl}'`).replace("from './uhm'", `from '${uhmUrl}'`);
const { validateUhmSource } = await import(moduleUrl((await js('../lib/data/uhm-source.ts')).replace("from './cache'", `from '${cacheUrl}'`)));
const {
  aggregateCompetitorMarket, aggregateCompetitorProfile, buildCompetitorAwardDetail,
  competitorProcurementKey, getCompetitorMarket, getCompetitorProfile, getCompetitorAwardDetail,
  parseCompetitorFilters, parseCompetitorAwardFilters,
} = await import(moduleUrl(source));
const WINNERS = '582c2145-af7d-4eb5-a02d-dffd60585ff0', VALUES = 'a616c14a-3068-407f-a591-f1e2f142e1d2', BIDS = '14137f50-c74a-4502-8814-75bf1dbe2a04';
const base = {
  'upphandlings-id': 'P1', 'anbudsområdes-id': 'L1', 'år': '2025', 'annonsdatabas': 'Testdatabas',
  'upphandlingens titel': 'IT-konsulter', 'huvudsaklig cpv-kod': '72200000-7 Programmering och rådgivning',
  'namn för köpare': 'Testmyndigheten', 'organisationsnummer för köpare': '202100-0000',
  'namn för leverantör': 'Konsult AB', 'organisationsnummer för leverantör': '556000-0001',
  'publiceringsdatum': '2025-03-04', 'typ av avtal': 'Ramavtal',
};
const row = changes => ({ ...base, ...changes });
const detailFilters = { procurementId: 'P1', buyerId: '2021000000', buyer: 'Testmyndigheten', year: '2025', database: 'Testdatabas' };
const payload = (rows, total = rows.length) => Response.json({ results: rows, resultCount: total });
const deps = fetcher => ({ fetcher, uncached: true });

test('one supplier win is one composite procurement, not duplicate lots or source rows', () => {
  const rows = [row(), row(), row({ 'anbudsområdes-id': 'L2' }), row({ 'organisationsnummer för leverantör': '5560000002', 'namn för leverantör': 'Andra AB' })];
  const market = aggregateCompetitorMarket(rows);
  assert.equal(market.uniqueProcurements, 1);
  assert.deepEqual(market.suppliers.map(x => x.wins), [1, 1]);
  assert.equal(market.suppliers.find(x => x.id === '5560000001').buyers, 1);
  const profile = aggregateCompetitorProfile(rows.slice(0, 3), { id: '5560000001' });
  assert.equal(profile.summary.wins, 1); assert.deepEqual(profile.awards[0].lotIds, ['L1', 'L2']);
  assert.equal(profile.summary.buyers, 1); assert.equal(profile.years[0].wins, 1); assert.equal(profile.competences[0].wins, 1);
  assert.equal(profile.awards[0].cpvLabel, 'Programmering och rådgivning');
});

test('procurement identity includes buyer, year and advertising database', () => {
  const rows = [row(), row({ 'år': '2024' }), row({ 'annonsdatabas': 'Annan' }), row({ 'organisationsnummer för köpare': '2021000001' })];
  assert.equal(new Set(rows.map(competitorProcurementKey)).size, 4);
  assert.equal(aggregateCompetitorMarket(rows).suppliers[0].wins, 4);
  assert.equal(competitorProcurementKey(row({ 'upphandlings-id': '' })), '');
});

test('exact supplier names with different legal identities require disambiguation', () => {
  const rows = [row(), row({ 'organisationsnummer för leverantör': '5560000002' }), row({ 'organisationsnummer för leverantör': '' })];
  const profile = aggregateCompetitorProfile(rows, { name: 'Konsult AB' });
  assert.equal(profile.candidates.length, 3); assert.equal(profile.awards.length, 0); assert.equal(profile.matchType, 'none');
  assert.equal(aggregateCompetitorMarket(rows).suppliers.length, 3);
  const foreign = aggregateCompetitorMarket([row({ 'organisationsnummer för leverantör': 'DK1111' }), row({ 'organisationsnummer för leverantör': 'DK2222' })]);
  assert.equal(foreign.suppliers.length, 2, 'Unrecognised foreign registration IDs must not merge by name');
});

test('date precision is verified and conflicting dates are withheld', () => {
  const profile = aggregateCompetitorProfile([row(), row({ 'publiceringsdatum': '2025-03-05' })], { id: '5560000001' });
  assert.equal(profile.awards[0].publicationDate, ''); assert.equal(profile.awards[0].dateConflict, true);
  for (const date of ['2025-02-31', '2025-03', 'Fri Nov 06']) {
    assert.equal(aggregateCompetitorProfile([row({ 'publiceringsdatum': date })], { id: '5560000001' }).awards[0].publicationDate, '');
  }
  assert.equal(aggregateCompetitorProfile([row({ 'publiceringsdatum': '2025-03-04T08:30:00Z' })], { id: '5560000001' }).awards[0].publicationDate, '2025-03-04');
});

test('CPV label variations do not erase the code and mixed numeric codes remain drillable', () => {
  const same = aggregateCompetitorProfile([row(), row({ 'huvudsaklig cpv-kod': '72200000 Annan etikett' })], { id: '5560000001' });
  assert.equal(same.awards[0].cpv, '72200000'); assert.deepEqual(same.awards[0].cpvs, ['72200000']);
  const mixed = aggregateCompetitorProfile([row(), row({ 'huvudsaklig cpv-kod': '72413000 Webbplatsutformning' })], { id: '5560000001' });
  assert.equal(mixed.awards[0].cpv, ''); assert.deepEqual(mixed.awards[0].cpvs, ['72200000', '72413000']);
  assert.equal(mixed.competences.length, 2); assert.equal(mixed.awards.length, 1);
});

test('customer and year aggregates cover all unique awards, regardless of lot repetitions', () => {
  const profile = aggregateCompetitorProfile([
    row(), row({ 'anbudsområdes-id': 'L2' }),
    row({ 'upphandlings-id': 'P2', 'år': '2024' }),
    row({ 'upphandlings-id': 'P3', 'organisationsnummer för köpare': '2021000001', 'namn för köpare': 'Annan köpare' }),
  ], { id: '5560000001' });
  assert.equal(profile.summary.wins, 3); assert.equal(profile.buyers[0].wins, 2);
  assert.equal(profile.buyers[0].share, 2 / 3 * 100);
  assert.deepEqual(profile.years, [{ year: 2024, wins: 1 }, { year: 2025, wins: 2 }]);
});

test('foreign buyer IDs remain separate and award buyerKey matches the aggregate drill key', () => {
  const rows = [row({ 'namn för köpare': 'Gemensamt   namn', 'organisationsnummer för köpare': 'DK1111' }), row({ 'namn för köpare': 'Gemensamt namn', 'organisationsnummer för köpare': 'DK2222' })];
  const profile = aggregateCompetitorProfile(rows, { id: '5560000001' });
  assert.equal(profile.buyers.length, 2); assert.equal(profile.summary.wins, 2);
  for (const buyer of profile.buyers) assert.equal(profile.awards.filter(a => a.buyerKey === buyer.key).length, 1);
  assert.equal(profile.awards[0].buyerId, ''); assert.ok(profile.awards[0].buyerRawId.startsWith('DK'));
  const detail = buildCompetitorAwardDetail(rows, [], [], { ...detailFilters, buyerId: '', buyer: 'Gemensamt namn' });
  assert.equal(detail.award, null, 'A name-only detail fetch cannot silently resolve distinct foreign identities');
});

test('detail joins value and bids by the full composite key and exposes all winners', () => {
  const detail = buildCompetitorAwardDetail(
    [row(), row({ 'namn för leverantör': 'Andra AB', 'organisationsnummer för leverantör': '5560000002', 'anbudsområdes-id': 'L2' })],
    [row({ 'kontrakterat värde': '12 000 000,50' }), row({ 'år': '2024', 'kontrakterat värde': '900000' }), row({ 'annonsdatabas': 'Annan', 'kontrakterat värde': '42' })],
    [row({ 'antal anbud': '3' }), row({ 'anbudsområdes-id': 'L2', 'antal anbud': '5' }), row({ 'år': '2024', 'antal anbud': '99' })], detailFilters,
  );
  assert.equal(detail.contractValue, 12000000.5); assert.equal(detail.valueScope, 'procurement');
  assert.equal(detail.valueStatus, 'known'); assert.equal(detail.winners.length, 2);
  assert.deepEqual(detail.lots.map(x => x.bids), [3, 5]);
  assert.equal(detail.winners[1].contractValue, undefined, 'Never allocate procurement total to supplier');
});

test('conflicting values and lot bid counts stay unknown; zero is a known value', () => {
  const conflict = buildCompetitorAwardDetail([row()], [row({ 'kontrakterat värde': '100' }), row({ 'kontrakterat värde': '200' })], [row({ 'antal anbud': '2' }), row({ 'antal anbud': '3' })], detailFilters);
  assert.equal(conflict.contractValue, null); assert.equal(conflict.valueStatus, 'conflict'); assert.equal(conflict.lots[0].bids, null);
  const zero = buildCompetitorAwardDetail([row()], [row({ 'kontrakterat värde': '0' })], [], detailFilters);
  assert.equal(zero.contractValue, 0); assert.equal(zero.valueStatus, 'known');
  const empty = buildCompetitorAwardDetail([row()], [row({ 'kontrakterat värde': '' })], [], detailFilters);
  assert.equal(empty.contractValue, null); assert.equal(empty.valueStatus, 'missing');
});

test('ambiguous buyer name never joins separate organisations into one award', () => {
  const detail = buildCompetitorAwardDetail([row(), row({ 'organisationsnummer för köpare': '2021000001' })], [], [], { ...detailFilters, buyerId: '' });
  assert.equal(detail.award, null); assert.equal(detail.winners.length, 0); assert.match(detail.warnings[0], /flera organisationsnummer/);
});

test('input filters reject out-of-scope CPV, unavailable years, bad IDs and oversize text', () => {
  for (const query of ['cpv=48', 'year=2026', 'id=oops', `query=${'a'.repeat(181)}`, 'values=1']) assert.throws(() => parseCompetitorFilters(new URLSearchParams(query)));
  assert.equal(parseCompetitorFilters(new URLSearchParams()).year, '2025');
  assert.equal(parseCompetitorFilters(new URLSearchParams('name=Konsult+AB'), true).year, '');
  assert.equal(parseCompetitorFilters(new URLSearchParams('cpv=72200000')).cpv, '722');
  assert.throws(() => parseCompetitorAwardFilters(new URLSearchParams('procurementId=P1&year=2025')));
});

test('bounded market scan exposes the 2000-row cap and uses offset pages', async () => {
  const offsets = [], result = await getCompetitorMarket({ year: '2025', cpv: '72' }, deps(async url => {
    const offset = Number(new URL(url).searchParams.get('_offset')); offsets.push(offset);
    return payload(Array.from({ length: 500 }, (_, i) => row({ 'upphandlings-id': `P${offset + i}` })), 2500);
  }));
  assert.deepEqual(offsets.sort((a, b) => a - b), [0, 500, 1000, 1500]);
  assert.equal(result.inspectedRows, 2000); assert.equal(result.totalRows, 2500); assert.equal(result.partial, true);
  assert.equal(result.suppliers[0].wins, 2000); assert.match(result.warnings.join(' '), /delurval|högst/);
});

test('a later page failure preserves usable rows and partial state', async () => {
  const result = await getCompetitorMarket({ year: '2025' }, deps(async url => {
    const offset = Number(new URL(url).searchParams.get('_offset'));
    if (offset > 0) throw new TypeError('secret-upstream-details');
    return payload(Array.from({ length: 500 }, (_, i) => row({ 'upphandlings-id': `P${i}` })), 1000);
  }));
  assert.equal(result.partial, true); assert.equal(result.inspectedRows, 500);
  assert.equal(JSON.stringify(result).includes('secret-upstream-details'), false);
});

test('network results are rechecked for CPV and exact identity, not trusted as query matches', async () => {
  const result = await getCompetitorProfile({ id: '5560000001', year: '2025' }, deps(async () => payload([
    row(), row({ 'huvudsaklig cpv-kod': '48000000' }), row({ 'organisationsnummer för leverantör': '5560000002' }), row({ 'år': '2024' }),
  ])));
  assert.equal(result.awards.length, 1); assert.equal(result.summary.wins, 1); assert.equal(result.partial, true);
  assert.equal(result.valueCoverage.status, 'not-requested');
});

test('profile optional value enrichment keeps scope and safely normalizes CSV BOM keys', async () => {
  const requests = [], result = await getCompetitorProfile({ id: '5560000001', values: true }, deps(async url => {
    requests.push(url);
    if (url.includes(VALUES)) {
      const { 'upphandlings-id': procurementId, ...rest } = row({ 'kontrakterat värde': '1500' });
      return payload([{ '\uFEFFupphandlings-id': procurementId, ...rest }]);
    }
    return payload([row()]);
  }));
  assert.equal(requests.length, 2); assert.equal(result.awards[0].contractValue, 1500); assert.equal(result.awards[0].valueScope, 'procurement');
  assert.equal(result.valueCoverage.knownValues, 1); assert.equal(result.valueCoverage.status, 'ok');
  assert.equal(result.summary.value, undefined); assert.equal(result.summary.revenue, undefined);
});

test('incomplete value pages never turn an unverified first amount into a unique value', async () => {
  const result = await getCompetitorProfile({ id: '5560000001', values: true }, deps(async url => url.includes(VALUES)
    ? payload([row({ 'kontrakterat värde': '1500' })], 600) : payload([row()])));
  assert.equal(result.awards[0].contractValue, null); assert.equal(result.valueCoverage.status, 'partial');
});

test('detail keeps winners when an independent value source fails', async () => {
  const result = await getCompetitorAwardDetail(detailFilters, deps(async url => {
    if (url.includes(VALUES)) return new Response('unavailable', { status: 503 });
    if (url.includes(BIDS)) return payload([row({ 'antal anbud': '3' })]);
    return payload([row()]);
  }));
  assert.equal(result.winners.length, 1); assert.equal(result.valueStatus, 'error'); assert.equal(result.partial, true);
  assert.equal(result.lots[0].bids, 3); assert.equal(result.sources.find(x => x.id === 'uhm-values').status, 'error');
});

test('source query escapes literal supplier input and URL is fixed to official Rowstore', async () => {
  let actual;
  await getCompetitorMarket({ query: 'A.*(B)', year: '2025' }, deps(async url => { actual = new URL(url); return payload([]); }));
  assert.equal(actual.origin, 'https://catalog.upphandlingsmyndigheten.se');
  assert.equal(actual.searchParams.get('namn för leverantör'), '(?i)A\\.\\*\\(B\\)');
});

test('every generated source link can round-trip through the formatted UHM reader', async () => {
  const fake = deps(async url => payload([row(url.includes(VALUES) ? { 'kontrakterat värde': '1500' } : url.includes(BIDS) ? { 'antal anbud': '2' } : {})]));
  const profile = await getCompetitorProfile({ id: '5560000001', year: '2025', values: true }, fake);
  const market = await getCompetitorMarket({ query: '5560000001', year: '2025' }, fake);
  const detail = await getCompetitorAwardDetail(detailFilters, fake);
  const urls = [profile.sourceUrl, market.sourceUrl, ...profile.awards.flatMap(a => [a.sourceUrl, a.valueSourceUrl]), ...profile.sources.map(s => s.url), ...detail.sources.map(s => s.url)];
  for (const url of urls) assert.ok(validateUhmSource(url).sourceUrl, url);
  const awardUrl = new URL(profile.awards[0].sourceUrl);
  assert.equal(awardUrl.searchParams.get('organisationsnummer för köpare'), '^202100-0000$', 'Award evidence preserves the original exact source spelling');
});

test('formatted source reader permits only the known equivalent orgnr expression', () => {
  const url = new URL(`https://catalog.upphandlingsmyndigheten.se/rowstore/dataset/${WINNERS}/json`);
  url.searchParams.set('organisationsnummer för leverantör', '^(?:5560000001|556000-0001|SE5560000001|SE556000000101|165560000001)$');
  assert.ok(validateUhmSource(url.href));
  for (const value of ['^(?:5560000001|5560000002)$', '^(?:5560000001|.*)$', '^(?:5560000001|556000-0001|SE5560000001|SE556000000101|165560000002)$']) {
    url.searchParams.set('organisationsnummer för leverantör', value); assert.throws(() => validateUhmSource(url.href));
  }
});
