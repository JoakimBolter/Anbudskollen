import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';

const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const js = async path => stripTypeScriptTypes(await readFile(new URL(path, import.meta.url), 'utf8'));
const parserUrl = new URL('../lib/data/source-parsers.ts', import.meta.url).href;
const filterUrl = new URL('../lib/data/market-filter.ts', import.meta.url).href;
const coreUrl = moduleUrl((await js('../lib/data/municipal-core.ts')).replace("from './source-parsers'", `from '${parserUrl}'`).replace("from './market-filter'", `from '${filterUrl}'`));
const source = (await js('../lib/data/municipal-clira.ts')).replace("from './municipal-core'", `from '${coreUrl}'`).replace("from './source-parsers'", `from '${parserUrl}'`);
const { parseCliraPublicPage, cliraSelectionFromOfficialPage, cliraPublicPageUrl, loadCliraMunicipality, CLIRA_EXTERNAL_URL } = await import(moduleUrl(source));

const fetched = '2026-12-03T08:00:00.000Z';
const orgId = '019a5da5-d7ef-7358-bdc0-2aa664562a71';
const otherId = '019b0ca4-8e31-71c2-8e35-d3b734206a50';
const uuid = n => `01a1e825-377f-717e-87e2-${String(n).padStart(12, '0')}`;
const meta = { id: 'municipal-sollentuna-open', municipalityId: 'sollentuna', municipalityName: 'Sollentuna kommun', phase: 'open', label: 'Sollentuna · Clira-annonser', url: 'https://www.sollentuna.se/upphandling' };
const portalUrl = `https://public.clira.io/upphandling?organization_id=${orgId}%2C${otherId}`;
const selection = { portalUrl, organizationIds: [orgId, otherId] };
const config = { meta, officialHosts: ['www.sollentuna.se'] };
const official = `<a href="${portalUrl}">eSource</a>`;
const baseRow = (n = 1) => ({
  id: uuid(n), title: 'IT-drift och molntjänster', description: 'Konsultstöd', value: 60000000, currency: 'SEK', type: 'open', is_hidden: false,
  owner_specific_id: 'KS-2026/123', timezone: 'Europe/Stockholm', published_at: '2026-11-17T06:15:04.000000Z', end_date: '2026-12-17T22:59:00.000000Z',
  cpvs: [{ name: '72000000' }], procurement: { id: uuid(100 + n), status: 'active', procedure: 'open', type: 'services',
    bid_end_date: '2026-12-17T22:59:00.000000Z', request_end_date: null,
    organization: { id: orgId, name: 'Sollentuna Kommun', orgnr: '2120000134' } },
});
const payload = (rows, { page = 1, total = rows.length, perPage = Math.max(1, rows.length) } = {}) => ({ data: rows, meta: { current_page: page, last_page: Math.max(1, Math.ceil(total / perPage)), per_page: perPage, total, path: CLIRA_EXTERNAL_URL } });

test('Clira keeps buyer identity and individual source; untyped amount is never an estimated value', () => {
  const row = baseRow();
  row.procurement.organization = { id: otherId, name: 'Kommunalt Bolag AB', orgnr: '5590872452' };
  const result = parseCliraPublicPage(payload([row]), meta, selection, fetched);
  const item = result.items[0];
  assert.equal(item.buyer, 'Kommunalt Bolag AB');
  assert.equal(item.buyerId, '5590872452');
  assert.equal(item.noticeId, row.id);
  assert.equal(item.sourceUrl, `https://public.clira.io/upphandlingAd/${row.id}`);
  assert.equal(item.value, null);
  assert.equal(item.valueScope, 'unknown');
  assert.match(item.valueText, /60.*000.*000/);
  assert.match(item.valueText, /inte verifierad/);
  assert.equal(item.deadline, '2026-12-17T22:59:00.000Z');
  assert.equal(item.originalLinks[1].url, meta.url);
});

test('RFI and first-step application retain their meaning; inactive, expired, goods and unopen phases are excluded', () => {
  const rfi = baseRow(1); rfi.type = 'rfi'; rfi.procurement.procedure = 'rfi'; rfi.value = 10;
  const firstStep = baseRow(2); firstStep.procurement.procedure = 'neg-w-call-step-1'; firstStep.procurement.request_end_date = '2026-12-12T22:59:00Z';
  const expired = baseRow(3); expired.procurement.bid_end_date = '2026-12-02T22:59:00Z';
  const closed = baseRow(4); closed.procurement.status = 'cancelled';
  const goods = baseRow(5); goods.procurement.type = 'goods';
  const callOff = baseRow(6); callOff.procurement.procedure = 'call-off';
  const result = parseCliraPublicPage(payload([rfi, firstStep, expired, closed, goods, callOff]), meta, selection, fetched);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].kind, 'dialogue');
  assert.equal(result.items[0].value, null);
  assert.match(result.items[0].dateNote, /RFI/);
  assert.equal(result.items[1].kind, 'open');
  assert.equal(result.items[1].deadline, '2026-12-12T22:59:00.000Z');
  assert.match(result.items[1].dateNote, /Ansökningsfas/);
  assert.equal(result.partial, false);
});

test('An official text search alone cannot attribute a different buyer to the municipality', () => {
  assert.throws(() => cliraSelectionFromOfficialPage('<a href="https://public.clira.io/upphandling?search=Sollentuna">Annonser</a>', config), /organisationsurval/);
  assert.throws(() => cliraSelectionFromOfficialPage('<a href="https://public.clira.io.evil.example/upphandling">Annonser</a>', config), /Clira-länk/);
  const exact = { ...selection, organizationIds: [orgId], expectedOrgNr: '2120000134' };
  const wrongBuyer = baseRow(); wrongBuyer.procurement.organization.orgnr = '5590872452';
  assert.throws(() => parseCliraPublicPage(payload([wrongBuyer]), meta, exact, fetched), /organisationsnummer/);
  const wrongId = baseRow(); wrongId.procurement.organization.id = otherId;
  assert.throws(() => parseCliraPublicPage(payload([wrongId]), meta, exact, fetched), /organisationsurval/);
});

test('Zero matches require valid source schema; malformed pagination, dates and repeated IDs are not silently accepted', () => {
  const nonIt = baseRow(); nonIt.title = 'Parkskötsel'; nonIt.description = ''; nonIt.cpvs = [{ name: '77300000' }];
  const result = parseCliraPublicPage(payload([nonIt]), meta, selection, fetched);
  assert.equal(result.inspected, 1); assert.equal(result.items.length, 0); assert.equal(result.partial, false);
  assert.throws(() => parseCliraPublicPage({}, meta, selection, fetched), /annonslista/);
  assert.throws(() => parseCliraPublicPage(payload([baseRow()], { total: 2, perPage: 2 }), meta, selection, fetched), /annonsantal/);
  assert.throws(() => parseCliraPublicPage(payload([baseRow(), baseRow()]), meta, selection, fetched), /upprepade/);
  const invalidDate = baseRow(); invalidDate.procurement.bid_end_date = '2026-02-31T12:00:00Z';
  const invalid = parseCliraPublicPage(payload([invalidDate]), meta, selection, fetched);
  assert.equal(invalid.items.length, 0); assert.equal(invalid.partial, true);
});

test('Clira loader preserves the verified organization filter on every page and reports repeated pages as an error', async () => {
  const requests = [];
  const reader = async (url, hosts) => {
    requests.push(url);
    if (url === meta.url) return official;
    assert.deepEqual(hosts, ['api.clira.io']);
    const query = new URL(url);
    assert.equal(query.searchParams.get('organization_id'), `${orgId},${otherId}`);
    const page = Number(query.searchParams.get('page'));
    return JSON.stringify(payload([baseRow(page)], { page, total: 2, perPage: 1 }));
  };
  const result = await loadCliraMunicipality(config, { fetchText: reader, now: fetched });
  assert.equal(result.source.status, 'ok'); assert.equal(result.source.inspected, 2); assert.equal(result.items.length, 2);
  assert.equal(requests.length, 3);
  assert.equal(new URL(cliraPublicPageUrl(selection, 2)).pathname, '/api/procurements/externals');
  const bad = await loadCliraMunicipality(config, { now: fetched, fetchText: async url => url === meta.url ? official : JSON.stringify(payload([baseRow()], { page: Number(new URL(url).searchParams.get('page')), total: 2, perPage: 1 })) });
  assert.equal(bad.source.status, 'error'); assert.match(bad.source.message, /flera sidor/);
});
