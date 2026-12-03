import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const js = async path => stripTypeScriptTypes(await readFile(new URL(path, import.meta.url), 'utf8'));
const parserUrl = new URL('../lib/data/source-parsers.ts', import.meta.url).href;
const filterUrl = new URL('../lib/data/market-filter.ts', import.meta.url).href;
const coreUrl = moduleUrl((await js('../lib/data/municipal-core.ts')).replace("from './source-parsers'", `from '${parserUrl}'`).replace("from './market-filter'", `from '${filterUrl}'`));
const source = (await js('../lib/data/municipal-mercell.ts')).replace("from './municipal-core'", `from '${coreUrl}'`).replace("from './source-parsers'", `from '${parserUrl}'`);
const { MERCELL_MUNICIPAL_CONFIGS, MERCELL_MUNICIPAL_ADAPTERS, parseMercellBuyerProfile, mercellMunicipalPageUrl, mercellMunicipalSourceUrl, parseMercellMunicipalPage, loadMercellMunicipality } = await import(moduleUrl(source));

const now = '2026-12-03T08:00:00.000Z';
const config = MERCELL_MUNICIPAL_CONFIGS.find(item => item.meta.municipalityId === 'danderyd');
const profile = { title: 'Danderyds kommun', registryNumbers: ['SE-2120000126'] };
const row = (id = 1, overrides = {}) => ({
  id: String(id), title: 'IT-konsulttjänster', description: '<p>Systemutveckling &amp; stöd</p>',
  authority: 'Danderyds kommun', authorityCountryCode: 'SE', authorityTown: 'Danderyd',
  cpvCodes: ['72000000', '72220000'], tenderStatus: 'Open', docTypeCode: 'Contract', boppCategory: 'Tenders',
  publicationDate: '2026-11-18T00:00:00Z', deadline: '2026-12-16T22:59:59Z', deadlineDate: null,
  deadlineTimeIsUnknown: false, variousTimeLimit: false, failedShards: 0,
  sourceId: 'TED', sourceNoticeId: '00801809-2026', value: 14400000, valueUnit: 'SEK',
  deliveryPlaceCodes: ['SE110'], deliveryPlaceNames: ['Stockholms län'], ...overrides,
});
const payload = (results, { page = 1, total = results.length, failedShards = 0 } = {}) => ({ results, numRes: total, page, pageSize: 200, failedShards });
const parse = results => parseMercellMunicipalPage(payload(results), config, now);

test('Public profile verification requires the exact published municipality name and registry ID', () => {
  assert.deepEqual(parseMercellBuyerProfile(profile, config), ['SE-2120000126']);
  assert.throws(() => parseMercellBuyerProfile({ ...profile, registryNumbers: ['SE-2120000118'] }, config), /organisationsnummer/);
  assert.throws(() => parseMercellBuyerProfile({ ...profile, title: 'Kommunalt Bolag AB' }, config), /organisationsprofil/);
  assert.throws(() => parseMercellBuyerProfile({ ...profile, registryNumbers: [...profile.registryNumbers, 'SE-2120000118'] }, config), /organisationsnummer/);
});

test('Every request uses the observed buyer filter; no unfiltered or guessed frontend fallback', () => {
  const url = new URL(mercellMunicipalPageUrl(['SE-2120000126'], 2));
  assert.equal(url.origin, 'https://search-service-api.discover.app.mercell.com');
  assert.equal(url.searchParams.get('filter'), 'buyer_organization_ids:SE-2120000126');
  assert.equal(url.searchParams.get('page'), '2');
  assert.equal(url.searchParams.get('pageSize'), '200');
  assert.throws(() => mercellMunicipalPageUrl([], 1), /köparurval/);
  assert.throws(() => mercellMunicipalPageUrl(['SE-2120000126,other'], 1), /köparurval/);
  assert.throws(() => mercellMunicipalPageUrl(['SE-2120000126'], 6), /köparurval/);
  const nacka = MERCELL_MUNICIPAL_CONFIGS.find(item => item.meta.municipalityId === 'nacka');
  assert.match(mercellMunicipalSourceUrl(nacka), /search-service-api/);
  assert.equal(mercellMunicipalSourceUrl(config), 'https://app.mercell.com/org/danderyds_kommun/');
  assert.equal(MERCELL_MUNICIPAL_ADAPTERS.length, 10);
  assert.ok(MERCELL_MUNICIPAL_ADAPTERS.every(adapter => adapter.phases.includes('planned')));
});

test('Coordinated purchases retain their actual buyer; TED notices retain a verified namespaced identity', () => {
  const items = parse([row(1), row(2, { authority: 'Täby Kommun', id: '-811676333' })]).items;
  assert.equal(items[0].buyerId, '2120000126');
  assert.equal(items[1].buyer, 'Täby Kommun');
  assert.equal(items[1].buyerId, '');
  assert.equal(items[1].municipalityId, 'danderyd');
  assert.equal(items[1].noticeId, 'ted:801809-2026');
  assert.equal(items[1].sourceUrl, 'https://app.mercell.com/tender/-811676333');
  assert.equal(items[1].discoveryUrl, config.meta.url);
  assert.ok(items[1].originalLinks.some(link => link.url === 'https://ted.europa.eu/sv/notice/-/detail/801809-2026'));
  assert.ok(items[1].details.some(detail => detail.value === '00801809-2026'));
  const nonTed = parse([row(3, { sourceId: 'Kom Lite' })]).items[0];
  assert.equal(nonTed.noticeId, 'mercell:3');
  assert.ok(!nonTed.originalLinks.some(link => link.url.includes('ted.europa.eu')));
});

test('Amounts and incidental supplier names are not promoted to estimated values or award facts', () => {
  const item = parse([row(1, { awardedSuppliers: ['Example AB'], lastContractAwardDatetime: '2025-06-03T22:00:00Z' })]).items[0];
  assert.equal(item.value, null);
  assert.equal(item.valueScope, 'unknown');
  assert.match(item.valueText, /14.*400.*000.*SEK/);
  assert.match(item.valueText, /inte verifierad/);
  assert.equal(item.suppliers, undefined);
  assert.equal(item.awardedAt, undefined);
  assert.equal(item.description, 'Systemutveckling & stöd');
});

test('Live tender, DIS admission, authorization, dialogue and planning retain their distinct phases', () => {
  const result = parse([
    row(1), row(2, { title: 'Dynamiskt inköpssystem - IT-konsulttjänster', tenderStatus: 'OpenNotAllLots' }),
    row(3, { title: 'Auktorisationssystem parkeringappar' }),
    row(4, { docTypeCode: 'RequestForInformation', boppCategory: 'UpcomingTenders' }),
    row(5, { docTypeCode: 'PriorInformation', boppCategory: 'UpcomingTenders', deadline: null, expectedPublicationDate: '2027-03-15' }),
    row(6, { tenderStatus: 'Cancelled' }), row(7, { tenderStatus: 'DeadlinePassed' }),
    row(8, { docTypeCode: 'ContractAward' }), row(9, { docTypeCode: 'Modification' }),
    row(10, { publicationDate: '2027-01-03T00:00:00Z' }), row(11, { deadline: '2026-12-02T22:00:00Z' }),
  ]);
  assert.deepEqual(result.items.map(item => item.kind), ['open', 'qualification', 'qualification', 'dialogue', 'planned']);
  assert.match(result.items[1].dateNote, /vissa delområden/);
  assert.equal(result.items[4].plannedAt, '2027-03-15');
  assert.equal(result.items[4].deadline, undefined);
  assert.equal(result.partial, false);
});

test('Date-only and multiple-lot deadlines never acquire invented time precision', () => {
  const result = parse([
    row(1, { deadlineTimeIsUnknown: true, deadlineDate: '2026-12-03', deadline: '2026-12-03T00:00:00Z' }),
    row(2, { variousTimeLimit: true, deadline: '2026-12-02T00:00:00Z' }),
    row(3, { deadlineTimeIsUnknown: true, deadlineDate: null }),
    row(4, { deadline: '2026-02-31T12:00:00Z' }),
    row(5, { docTypeCode: 'NewUnknownType' }),
  ]);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0].deadline, '2026-12-03');
  assert.equal(result.items[1].deadline, undefined);
  assert.match(result.items[1].dateNote, /Olika delområden/);
  assert.equal(result.items[2].deadline, undefined);
  assert.equal(result.partial, true);
  assert.match(result.warnings[0], /2 relevanta/);
});

test('Zero IT matches require a valid list; CPV order does not invent a main classification', () => {
  const nonIt = row(1, { cpvCodes: ['77300000'], title: 'Parkskötsel', description: '' });
  const zero = parse([nonIt]);
  assert.equal(zero.inspected, 1); assert.equal(zero.items.length, 0); assert.equal(zero.partial, false);
  assert.equal(parse([row(2, { cpvCodes: ['48000000', '72220000'] })]).items.length, 1);
  assert.equal(parse([row(3, { cpvCodes: ['48000000', '72220000'], documentCategory: 'Supplies' })]).items.length, 0);
  assert.throws(() => parseMercellMunicipalPage({}, config, now), /annonslista/);
  assert.throws(() => parseMercellMunicipalPage(payload([nonIt], { total: 2 }), config, now), /annonsantal/);
  assert.throws(() => parse([row(1), row(1)]), /upprepade/);
  assert.throws(() => parse([row(1, { authorityCountryCode: 'NO' })]), /svenska köparurval/);
  assert.throws(() => parse([row(1, { cpvCodes: ['garbled'] })]), /CPV-format/);
  assert.equal(parseMercellMunicipalPage(payload([], { failedShards: 1 }), config, now).partial, true);
});

test('Pagination remains scoped and detects repeated pages and inconsistent totals', async () => {
  const requests = [];
  const firstRows = Array.from({ length: 200 }, (_, index) => row(index + 1, { cpvCodes: ['77300000'], title: 'Parkskötsel', description: '' }));
  const reader = async (url, hosts) => {
    requests.push(url);
    if (url.includes('/buyer-page/')) { assert.deepEqual(hosts, ['user-service.discover.app.mercell.com']); return JSON.stringify(profile); }
    assert.deepEqual(hosts, ['search-service-api.discover.app.mercell.com']);
    const query = new URL(url);
    assert.equal(query.searchParams.get('filter'), 'buyer_organization_ids:SE-2120000126');
    const page = Number(query.searchParams.get('page'));
    return JSON.stringify(payload(page === 1 ? firstRows : [row(201)], { page, total: 201 }));
  };
  const result = await loadMercellMunicipality(config, { fetchText: reader, now });
  assert.equal(result.source.status, 'ok'); assert.equal(result.source.inspected, 201); assert.equal(result.items.length, 1);
  assert.equal(requests.length, 3);
  const repeated = await loadMercellMunicipality(config, { now, fetchText: async url => url.includes('/buyer-page/') ? JSON.stringify(profile)
    : JSON.stringify(payload(new URL(url).searchParams.get('page') === '1' ? firstRows : [row(1)], { page: Number(new URL(url).searchParams.get('page')), total: 201 })) });
  assert.equal(repeated.source.status, 'error'); assert.match(repeated.source.message, /flera sidor/);
});

test('Secondary feeds remain explicitly partial even when the valid municipality list has zero IT results', async () => {
  const nacka = MERCELL_MUNICIPAL_CONFIGS.find(item => item.meta.municipalityId === 'nacka');
  let requests = 0;
  const result = await loadMercellMunicipality(nacka, { now, fetchText: async url => {
    requests++;
    assert.equal(new URL(url).searchParams.get('filter'), 'buyer_organization_ids:SE-2120000167');
    return JSON.stringify(payload([]));
  } });
  assert.equal(requests, 1); assert.equal(result.source.status, 'partial'); assert.equal(result.source.inspected, 0);
  assert.ok(result.warnings.some(warning => /ingen direkt Kommers-import/.test(warning)));
  assert.ok(result.warnings.some(warning => /bevisar inte/.test(warning)));
});

test('A changed organization profile fails closed before any notice search is issued', async () => {
  const requests = [];
  const result = await loadMercellMunicipality(config, { now, fetchText: async url => { requests.push(url); return JSON.stringify({ ...profile, registryNumbers: ['SE-2120000118'] }); } });
  assert.equal(result.source.status, 'error'); assert.equal(requests.length, 1);
  assert.equal(result.source.fetchedAt, undefined); assert.ok(result.source.lastAttemptAt);
});
