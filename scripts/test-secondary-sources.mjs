import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { loadLicitera, loadOpenTender, loadPabliq, normalizeLiciteraFiles, normalizePabliqFeed, parseLiciteraCsv, validatePabliqFeedUrl } from '../lib/data/secondary-sources.ts';

const now = new Date('2026-12-03T12:00:00Z');
const procurementHeaders = ['Internt id', 'Källreferens', 'Titel', 'Köpare', 'Köparens org.nr', 'CPV-koder', 'Huvud-CPV', 'Status', 'Publicerad', 'Sista anbudsdag', 'Uppskattat värde', 'Kontrakterat värde', 'Valuta', 'Avtalsstart', 'Avtalsslut', 'Källa', 'Länk'];
const awardHeaders = ['Internt id', 'Upphandling-id', 'Leverantör', 'Leverantörens org.nr', 'Belopp (kr)', 'Datum'];
function csv(headers, rows) {
  const cell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
  return '\uFEFF# Period: 2026-11\r\n# CC BY 4.0\r\n# Source: Licitera\r\n# Generated: 2026-12-01\r\n' + [headers, ...rows.map(row => headers.map(header => row[header]))].map(row => row.map(cell).join(';')).join('\r\n');
}
const base = { 'Internt id': 'it-1', 'Källreferens': '123456-2026', Titel: 'Systemutveckling; "Integration"', Köpare: 'Testmyndighet', 'Köparens org.nr': '202100-0000', 'CPV-koder': '72200000 72220000', 'Huvud-CPV': '72200000', Status: 'awarded', Publicerad: '2026-11-02', 'Kontrakterat värde': '100000000', Valuta: 'SEK', Källa: 'ted', Länk: 'https://licitera.se/upphandlingar/it-1' };
const procurementText = csv(procurementHeaders, [
  base,
  { ...base, 'Internt id': 'non-it', Titel: 'Programvara med IT-konsulter', 'CPV-koder': '48000000 72200000', 'Huvud-CPV': '48000000' },
  { ...base, 'Internt id': 'expired', Status: 'open', 'Sista anbudsdag': '2026-12-02' },
  { ...base, 'Internt id': 'cancelled', Status: 'cancelled' },
  { ...base, 'Internt id': 'text-it', Titel: 'IT-konsulter till systemutveckling', 'CPV-koder': '', 'Huvud-CPV': '', Status: 'open', 'Sista anbudsdag': '2026-12-03', 'Uppskattat värde': '1 234 567,89' },
  { ...base, 'Internt id': 'generic', Titel: 'Konsulter för verksamhetsstöd', 'CPV-koder': '', 'Huvud-CPV': '' },
]);
const awardText = csv(awardHeaders, [
  { 'Internt id': 'award-1', 'Upphandling-id': 'it-1', Leverantör: 'Vinnare Ett AB', 'Leverantörens org.nr': '556000-0001', 'Belopp (kr)': '', Datum: '2026-11-20' },
  { 'Internt id': 'award-2', 'Upphandling-id': 'it-1', Leverantör: 'Vinnare Två AB', 'Leverantörens org.nr': '556000-0002', 'Belopp (kr)': '2 500 000,50', Datum: '2026-11-21' },
]);

const parsed = parseLiciteraCsv(procurementText);
assert.equal(parsed.rows[0].Titel, 'Systemutveckling; "Integration"');
assert.equal(parsed.metadata.length, 4);
assert.equal(parseLiciteraCsv('a;b\n"multiline\ntext";2').rows[0].a, 'multiline\ntext');
assert.throws(() => parseLiciteraCsv('a;b\n"unclosed;2'), /citerat fält/);
assert.throws(() => parseLiciteraCsv('a;b\n1;2;3'), /kolumner/);
assert.throws(() => parseLiciteraCsv('a;a\n1;2'), /kolumnrad/);
assert.equal(parseLiciteraCsv('a;b\n1;2\n3;4\n5;6', 1).truncated, true);

const batch = normalizeLiciteraFiles(parsed, parseLiciteraCsv(awardText), now);
assert.equal(batch.items.length, 3);
const missingValue = batch.items.find(x => x.id === 'licitera:award:award-1');
assert.equal(missingValue.value, null, 'Never allocate the 100m procurement total to an individual supplier');
assert.equal(missingValue.publishedAt, '2026-11-02');
assert.equal(missingValue.awardedAt, '2026-11-20');
assert.equal(batch.items.find(x => x.id === 'licitera:award:award-2').value, 2500000.5);
const textIt = batch.items.find(x => x.id === 'licitera:text-it');
assert.equal(textIt.value, 1234567.89);
assert.deepEqual(textIt.cpv, [], 'Text matching must not fabricate a CPV');
assert.equal(textIt.itEvidence.kind, 'text');
assert.equal(batch.source.status, 'partial', 'A monthly file is never a complete live feed');
assert.match(batch.source.message, /2026-11/);
const brokenDates = parseLiciteraCsv(csv(procurementHeaders, [
  { ...base, 'Internt id': 'broken-open', Publicerad: 'Fri Nov 06', Status: 'open', 'Sista anbudsdag': 'Fri Dec 04' },
  { ...base, 'Internt id': 'broken-history', Publicerad: 'Fri Nov 06' },
]).replace('# Period: 2026-11', '# Bara 2026-11: upphandlingar publicerade under månaden').replace('# Generated: 2026-12-01', '# Uttag: 2026-12-01 04:15:05 UTC'));
const brokenBatch = normalizeLiciteraFiles(brokenDates, undefined, now);
assert.equal(brokenBatch.items.length, 1, 'A yearless deadline must not become a current opportunity');
assert.equal(brokenBatch.items[0].publishedAt, undefined, 'Do not manufacture the missing year');
assert.ok(brokenBatch.items[0].details.some(x => x.value === 'Fri Nov 06'));
assert.equal(brokenBatch.source.sourceUpdatedAt, '2026-12-01T04:15:05Z');
assert.equal(brokenBatch.items[0].sourcePeriod, '2026-11');
assert.match(brokenBatch.source.message, /2026-11/);
assert.ok(brokenBatch.warnings.some(x => x.includes('uteslutits')));

const gzipFetcher = async (url, init) => {
  // Match Workers compatibility 2026-05-15: redirect:error throws before I/O.
  if (init.redirect === 'error') throw new TypeError('Invalid redirect value');
  assert.equal(init.redirect, 'manual');
  return new Response(gzipSync(url.includes('tilldelningar') ? awardText : procurementText), { status: 200 });
};
const compressed = await loadLicitera({ fetcher: gzipFetcher, now });
assert.equal(compressed.items.length, 3);
assert.equal(compressed.source.status, 'partial');
const blocked = await loadLicitera({ fetcher: async () => new Response('Access denied', { status: 403 }), now });
assert.equal(blocked.source.status, 'error');
assert.equal(blocked.source.fetchedAt, undefined);
assert.equal(blocked.source.lastAttemptAt, now.toISOString());
assert.equal(blocked.items.length, 0);
assert.match(blocked.source.message, /403/);
const oversized = await loadLicitera({ fetcher: async () => new Response('x', { status: 200, headers: { 'content-length': '999999999' } }), now });
assert.equal(oversized.source.status, 'error');
const redirectedLicitera = await loadLicitera({ fetcher: async (_url, init) => {
  assert.equal(init.redirect, 'manual');
  return new Response(null, { status: 302, headers: { Location: 'https://unapproved.example/' } });
}, now });
assert.equal(redirectedLicitera.source.status, 'error');
assert.match(redirectedLicitera.source.message, /omdirigering/);
assert.equal(JSON.stringify(redirectedLicitera).includes('unapproved.example'), false);
const networkFailure = await loadLicitera({ fetcher: async () => { throw new TypeError('provider-secret-body-and-headers'); }, now });
assert.match(networkFailure.source.message, /L-FETCH:TypeError/);
assert.equal(JSON.stringify(networkFailure).includes('provider-secret'), false);
const corruptGzip = await loadLicitera({ fetcher: async () => new Response(new Uint8Array([0x1f, 0x8b, 0, 0])), now });
assert.match(corruptGzip.source.message, /L-GZIP/);

for (const url of [
  'https://evil.example/api/procurement-feed/v1',
  'https://pabliq.se.evil.example/api/procurement-feed/v1',
  'https://127.0.0.1/api/procurement-feed/v1',
  'http://app.pabliq.se/api/procurement-feed/v1',
  'https://user:password@app.pabliq.se/api/procurement-feed/v1',
  'https://app.pabliq.se/api/other',
  'https://app.pabliq.se/api/procurement-feed/v1?access_token=secret',
]) assert.throws(() => validatePabliqFeedUrl(url));
assert.equal(validatePabliqFeedUrl('https://app.pabliq.se/api/procurement-feed/v1'), 'https://app.pabliq.se/api/procurement-feed/v1');

let calls = 0;
const unconfigured = await loadPabliq({ config: {}, fetcher: async () => { calls++; throw Error('must not fetch'); }, now });
assert.equal(unconfigured.source.status, 'requires-access');
assert.equal(calls, 0);
const secret = 'fixture-token-never-output';
const accessError = await loadPabliq({ config: { feedUrl: 'https://app.pabliq.se/api/procurement-feed/v1', apiToken: secret }, fetcher: async (_url, init) => {
  assert.equal(init.redirect, 'manual');
  assert.equal(init.headers.Authorization, `Bearer ${secret}`);
  return new Response(`provider body ${secret}`, { status: 401 });
}, now });
assert.equal(accessError.source.status, 'error');
assert.equal(JSON.stringify(accessError).includes(secret), false);
const redirectError = await loadPabliq({ config: { feedUrl: 'https://app.pabliq.se/api/procurement-feed/v1', apiToken: secret }, fetcher: async (_url, init) => {
  assert.equal(init.redirect, 'manual');
  return new Response(null, { status: 307, headers: { Location: `https://unapproved.example/${secret}` } });
}, now });
assert.equal(redirectError.source.status, 'error');
assert.match(redirectError.source.message, /omdirigering/);
assert.equal(JSON.stringify(redirectError).includes(secret), false);

const pabliqRow = { pabliqProcurementId: 'd7169191-0837-47cc-b895-352fd5776e0d', title: 'IT-konsulter', description: 'Utveckling', procurer: { name: 'Svensk myndighet', organizationNumber: '202100-0000', country: 'SE' }, cpvCodes: [{ code: '72200000' }], sourceUrl: 'https://www.e-avrop.com/example', noticeTypes: ['CN'], timeTable: { publishedUtc: '2026-11-30T12:00:00Z', deadlineUtc: '2026-12-20T12:00:00Z' }, procurementValue: { minValue: 1000000, maxValue: 3000000, currency: 'SEK' } };
const pabliq = normalizePabliqFeed({ results: [pabliqRow, { ...pabliqRow, pabliqProcurementId: 'd7169191-0837-47cc-b895-352fd5776e0f', cpvCodes: [{ code: '48000000' }, { code: '72200000' }] }], totalHits: 3 }, now);
assert.equal(pabliq.items.length, 1);
assert.equal(pabliq.items[0].value, null, 'Do not silently turn a value range into an exact price');
assert.equal(pabliq.items[0].valueMin, 1000000);
assert.equal(pabliq.items[0].valueMax, 3000000);
assert.equal(pabliq.source.status, 'partial');
assert.ok(pabliq.warnings.some(x => x.includes('fler träffar')));
assert.throws(() => normalizePabliqFeed({ wrong: [] }, now), /results/);
const evolved = normalizePabliqFeed({ results: [
  { ...pabliqRow, noticeTypes: ['PIN', 'CN'] },
  { ...pabliqRow, pabliqProcurementId: 'd7169191-0837-47cc-b895-352fd5776e0f', isCancelled: true },
], totalHits: 2 }, now);
assert.equal(evolved.items.length, 1);
assert.equal(evolved.items[0].kind, 'open', 'A later CN supersedes PIN in an aggregated procurement');
assert.equal(normalizePabliqFeed({ results: [
  { ...pabliqRow, lastUpdatedAtUtc: '2026-12-01T10:00:00Z' },
  { ...pabliqRow, lastUpdatedAtUtc: '2026-12-02T10:00:00Z', isCancelled: true },
], totalHits: 2 }, now).items.length, 0, 'A newer cancellation overrides an older open version of the same ID');
const awarded = normalizePabliqFeed({ results: [{ ...pabliqRow, noticeTypes: ['CN', 'CAN'], isFrameworkAgreement: true, awards: [
  { contractNum: 'A', lotNum: '1', name: 'Vinnare Ett', orgNum: '556000-0001', awardedStatus: 'Awarded', totValue: '9000000', currency: 'SEK', awardedDateUtc: '2026-11-20T12:00:00Z' },
  { contractNum: 'A', lotNum: '1', name: 'Vinnare Två', orgNum: '556000-0002', awardedStatus: 'Direct', totValue: '9000000', currency: 'SEK', awardedDateUtc: '2026-11-20T12:00:00Z' },
  { contractNum: 'A', lotNum: '1', name: 'Förloraren', awardedStatus: 'Unsuccessful', totValue: '9000000', currency: 'SEK' },
] }], totalHits: 1 }, now);
assert.equal(awarded.items.length, 1, 'Shared lot values must not produce one full-value row per supplier');
assert.equal(awarded.items[0].suppliers.length, 2);
assert.equal(awarded.items[0].value, 9000000);
assert.equal(awarded.items[0].valueScope, 'contract');
assert.match(awarded.items[0].valueText, /inte om det är ett tak/);
assert.equal(awarded.items[0].awardedAt, '2026-11-20T12:00:00Z');

let pageCalls = 0;
const paged = await loadPabliq({ config: { feedUrl: 'https://app.pabliq.se/api/procurement-feed/v1', apiToken: secret }, now, fetcher: async address => {
  pageCalls++;
  const url = new URL(address);
  assert.equal(url.searchParams.get('includeFetched'), 'true');
  assert.equal(url.searchParams.get('pageSize'), '100');
  assert.equal(url.searchParams.get('pageNumber'), String(pageCalls));
  assert.equal(url.searchParams.get('from'), '2026-06-06T12:00:00Z');
  assert.equal(url.searchParams.get('to'), '2026-12-03T12:00:00Z');
  return Response.json({ results: [{ ...pabliqRow, pabliqProcurementId: `d7169191-0837-47cc-b895-352fd5776e0${pageCalls}` }], totalHits: 9 });
} });
assert.equal(pageCalls, 4, 'Respect the bounded request budget');
assert.equal(paged.items.length, 4);
assert.equal(paged.source.status, 'partial');
assert.ok(paged.warnings.some(x => x.includes('Sidgränsen')));
const replacement = await loadPabliq({ config: { feedUrl: 'https://app.pabliq.se/api/procurement-feed/v1', apiToken: secret }, now, fetcher: async () => Response.json({ results: [{ ...pabliqRow, isCancelled: true }], totalHits: 1 }) });
assert.equal(replacement.items.length, 0, 'A complete replay snapshot must remove cancelled opportunities');
const repeatedPage = await loadPabliq({ config: { feedUrl: 'https://app.pabliq.se/api/procurement-feed/v1', apiToken: secret }, now, fetcher: async () => Response.json({ results: [pabliqRow], totalHits: 9 }) });
assert.equal(repeatedPage.source.status, 'error');
assert.match(repeatedPage.source.message, /samma sida/);

const openTender = await loadOpenTender();
assert.equal(openTender.source.status, 'requires-access');
assert.equal(openTender.items.length, 0);
assert.match(openTender.source.license, /NC/);

console.log('Secondary source checks passed: CSV/gzip/schema, IT scope, expiry, award-value provenance, safe API configuration, limits, and honest connection statuses.');
