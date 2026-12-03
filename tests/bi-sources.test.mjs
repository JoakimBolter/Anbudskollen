import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { XMLBuilder, XMLParser } from 'fast-xml-parser';

registerHooks({ resolve(specifier, context, nextResolve) {
  try { return nextResolve(specifier, context); }
  catch (error) {
    if (error.code === 'ERR_MODULE_NOT_FOUND' && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    throw error;
  }
} });
const { parseBiTedNoticeXml, loadBiTedContractPage, biAvropaContracts } = await import('../lib/data/bi-sources.ts');
const { parseAvropaFrameworks } = await import('../lib/data/source-parsers.ts');
const { runWithRequestCache } = await import('../lib/data/request-cache.ts');
const fetchedAt = '2026-12-03T11:00:00Z';
const ids = ['840042-2026', '840622-2026', '840183-2026', '842296-2026'];
const fixtures = Object.fromEntries(await Promise.all(ids.map(async id => [id, await readFile(new URL(`./fixtures/bi/ted-${id}.xml`, import.meta.url), 'utf8')])));
const parse = (id, xml = fixtures[id]) => parseBiTedNoticeXml(xml, { noticeId: id, fetchedAt });
const xmlOptions = { ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false, parseAttributeValue: false };
const parser = new XMLParser(xmlOptions), builder = new XMLBuilder(xmlOptions);
function alter(id, change) { const data = parser.parse(fixtures[id]); change(data.ContractAwardNotice); return builder.build(data); }

test('real Huddinge result follows the settled-contract winning tender, never the first or losing tender', () => {
  const parsed = parse('840622-2026');
  assert.equal(parsed.contracts.length, 1);
  const row = parsed.contracts[0];
  assert.deepEqual(row.suppliers, [{ name: 'Nexer AB', id: '5564519345' }]);
  assert.equal(row.buyerId, '2120000068');
  assert.equal(row.value, 325000);
  assert.equal(row.currency, 'SEK');
  assert.match(row.fieldEvidence.suppliers.text, /CON-0001 → TEN-0002/);
  assert.equal(row.signedAt, '2026-12-01');
  assert.equal(row.awardedAt, '2026-11-20');
  assert.equal(row.publishedAt, '2026-12-03');
  assert.equal(row.startAt, undefined);
  assert.equal(row.endAt, undefined);
  assert.equal(row.duration, undefined);
  assert.match(row.warnings.join(' '), /Signeringsdatum/);
});

test('real eleven-tender SSBF result keeps only Knowit and uses the exact lot dates', () => {
  const row = parse('840183-2026').contracts[0];
  assert.deepEqual(row.suppliers, [{ name: 'Knowit Experience Sverige AB', id: '5564329679' }]);
  assert.equal(row.buyerId, '2220000356');
  assert.equal(row.lotId, 'LOT-0000');
  assert.match(row.fieldEvidence.suppliers.text, /TEN-0010/);
  assert.equal(row.startAt, '2026-11-02');
  assert.equal(row.endAt, '2028-11-01');
  assert.equal(row.signedAt, '2026-11-26');
  assert.equal(row.awardedAt, '2026-11-02');
  assert.equal(row.value, 3500000);
  assert.match(row.renewalText, /12 månader/);
  assert.equal(row.maxEndAt, undefined, 'Free renewal prose must not be added to a published period');
});

test('real Moodle and frontend contracts retain source dates and winning values without procedure estimates or dummy dates', () => {
  const moodle = parse('840042-2026').contracts[0];
  assert.deepEqual(moodle.suppliers, [{ name: 'NetSapiensis Aktiebolag', id: '5566897194' }]);
  assert.equal(moodle.startAt, '2026-11-26');
  assert.equal(moodle.endAt, '2029-11-25');
  assert.equal(moodle.value, 4000000);
  assert.equal(moodle.maxEndAt, undefined);
  const frontend = parse('842296-2026').contracts[0];
  assert.deepEqual(frontend.suppliers, [{ name: 'Data Ductus AB', id: '5565042941' }]);
  assert.equal(frontend.value, 600000, 'Procedure estimate is 6M but actual winning tender is 600k');
  assert.equal(frontend.startAt, '2026-12-01');
  assert.equal(frontend.endAt, undefined);
  assert.equal(frontend.signedAt, '2026-11-30');
  assert.equal(frontend.awardedAt, '2026-11-23', 'Ignore the root-level dummy TenderResult date 2000-01-01');
  assert.equal(frontend.duration, undefined, 'Four nine-month options do not establish a base duration');
});

test('raw XML is an audit source, while only exact-lot safe tender-document references become document links', () => {
  const unchanged = parse('842296-2026').contracts[0];
  assert.equal(unchanged.rawSourceUrl, 'https://ted.europa.eu/en/notice/842296-2026/xml');
  assert.equal(unchanged.documentUrl, undefined);
  const addDocument = url => alter('842296-2026', root => {
    root['cac:ProcurementProjectLot']['cac:TenderingTerms']['cac:CallForTendersDocumentReference'] = {
      'cbc:ID': 'DOCUMENT-1', 'cac:Attachment': { 'cac:ExternalReference': { 'cbc:URI': url } },
    };
  });
  const linked = parse('842296-2026', addDocument('https://documents.example/tender/123')).contracts[0];
  assert.equal(linked.documentUrl, 'https://documents.example/tender/123');
  assert.match(linked.fieldEvidence.documents.text, /DOCUMENT|publicerade länkar/);
  assert.equal(parse('842296-2026', addDocument('javascript:alert(1)')).contracts[0].documentUrl, undefined);
  assert.equal(parse('842296-2026', addDocument('https://name:secret@documents.example/tender')).contracts[0].documentUrl, undefined);
});

test('numeric BT-36 is option-inclusive and unanchored or contradictory periods never gain invented start/end dates', () => {
  const withDuration = other => alter('842296-2026', root => {
    const project = root['cac:ProcurementProjectLot']['cac:ProcurementProject'];
    project['cac:PlannedPeriod']['cbc:DurationMeasure'] = { '@_unitCode': 'MONTH', '#text': '48' };
    if (other) project['cac:PlannedPeriod']['cbc:DescriptionCode'] = other;
  });
  const row = parse('842296-2026', withDuration()).contracts[0];
  assert.deepEqual(row.duration, { amount: 48, unit: 'months', includesOptions: true });
  assert.equal(row.endAt, undefined);
  assert.equal(row.maxEndAt, undefined);
  assert.match(row.fieldEvidence.duration.text, /inklusive optioner/);
  for (const other of ['UNKNOWN', 'UNLIMITED']) {
    const conflicting = parse('842296-2026', withDuration(other)).contracts[0];
    assert.equal(conflicting.duration, undefined);
    assert.match(conflicting.warnings.join(' '), /numerisk löptid/);
  }
  const missingStart = alter('840622-2026', root => {
    root['cac:ProcurementProjectLot']['cac:ProcurementProject']['cac:PlannedPeriod'] = { 'cbc:DurationMeasure': { '@_unitCode': 'YEAR', '#text': '8' } };
  });
  assert.equal(parse('840622-2026', missingStart).contracts[0].startAt, undefined);
  const partialDate = alter('842296-2026', root => { root['cac:ProcurementProjectLot']['cac:ProcurementProject']['cac:PlannedPeriod']['cbc:StartDate'] = '2026-12'; });
  const partial = parse('842296-2026', partialDate).contracts[0];
  assert.equal(partial.startAt, undefined);
  assert.match(partial.fieldEvidence.startAt.text, /2026-12/);
});

test('an unresolved winning reference is omitted, with explicit counts, instead of falling back to another tender', () => {
  const missing = alter('840622-2026', root => {
    const result = root['ext:UBLExtensions']['ext:UBLExtension']['ext:ExtensionContent']['efext:EformsExtension']['efac:NoticeResult'];
    result['efac:SettledContract']['efac:LotTender']['cbc:ID']['#text'] = 'TEN-9999';
  });
  const parsed = parse('840622-2026', missing);
  assert.deepEqual(parsed.contracts, []);
  assert.equal(parsed.omittedContracts, 1);
  assert.match(parsed.warnings.join(' '), /vinnarkedjan är ofullständig/);
});

test('exact lot classification gates inclusion and consortium members stay attached to their own winning party', () => {
  const consortium = alter('840622-2026', root => {
    const result = root['ext:UBLExtensions']['ext:UBLExtension']['ext:ExtensionContent']['efext:EformsExtension']['efac:NoticeResult'];
    result['efac:TenderingParty'][1]['efac:Tenderer'] = [result['efac:TenderingParty'][1]['efac:Tenderer'], result['efac:TenderingParty'][0]['efac:Tenderer']];
  });
  const joined = parse('840622-2026', consortium).contracts[0];
  assert.deepEqual(new Set(joined.suppliers.map(supplier => supplier.id)), new Set(['5564519345', '5595335364']));
  const nonIt = alter('842296-2026', root => {
    root['cac:ProcurementProjectLot']['cac:ProcurementProject']['cac:MainCommodityClassification']['cbc:ItemClassificationCode']['#text'] = '30200000';
  });
  assert.equal(parse('842296-2026', nonIt).contracts.length, 0, 'Procedure CPV72 cannot turn a supplies lot into IT services');
  const missingCpv = alter('842296-2026', root => { delete root['cac:ProcurementProjectLot']['cac:ProcurementProject']['cac:MainCommodityClassification']; });
  const unclassified = parse('842296-2026', missingCpv);
  assert.equal(unclassified.contracts.length, 0);
  assert.equal(unclassified.omittedContracts, 1);
  assert.match(unclassified.warnings.join(' '), /huvud-CPV på delområdesnivå/);
});

test('malformed, hostile, identity-mismatched and unsupported originals are not successful contract results', () => {
  assert.throws(() => parse('840622-2026', '<bad>'), /giltig XML/);
  assert.throws(() => parse('840622-2026', '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]><x/>'), /DTD/);
  assert.throws(() => parseBiTedNoticeXml(fixtures['840622-2026'], { noticeId: '123-2026', fetchedAt }), /publiceringsnummer skiljer/);
  assert.throws(() => parseBiTedNoticeXml(fixtures['840622-2026'], { noticeId: '840622-2026', procedureId: 'wrong-procedure', fetchedAt }), /förfarande skiljer/);
  const legacy = parse('840622-2026', '<TED_EXPORT><FORM_SECTION><F03/></FORM_SECTION></TED_EXPORT>');
  assert.equal(legacy.unsupported, true);
  assert.deepEqual(legacy.contracts, []);
  const duplicates = alter('840622-2026', root => {
    const result = root['ext:UBLExtensions']['ext:UBLExtension']['ext:ExtensionContent']['efext:EformsExtension']['efac:NoticeResult'];
    result['efac:LotTender'].push(result['efac:LotTender'][0]);
  });
  assert.throws(() => parse('840622-2026', duplicates), /entydiga identifierare/);
});

const searchPayload = (noticeIds = ids, total = noticeIds.length) => ({ notices: noticeIds.map(id => ({ 'publication-number': id, 'publication-date': '2026-12-03' })), totalNoticeCount: total, timedOut: false });
async function mockedFetch(handler, work) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  try { return await runWithRequestCache(work); }
  finally { globalThis.fetch = original; }
}

test('TED page uses bounded two-way XML concurrency, the real year query, and explicit notice-versus-contract coverage', async () => {
  let active = 0, maximum = 0, search;
  const data = await mockedFetch(async (url, init) => {
    if (url.includes('/v3/notices/search')) { search = JSON.parse(init.body); return Response.json(searchPayload(ids, 100)); }
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 5)); active--;
    const id = /notice\/([^/]+)\/xml/.exec(url)[1];
    return new Response(fixtures[id]);
  }, () => loadBiTedContractPage({ year: 2026, page: 1, limit: 4 }));
  assert.equal(maximum, 2);
  assert.match(search.query, /buyer-country = SWE/);
  assert.match(search.query, /main-classification-proc = 72\*/);
  assert.match(search.query, /publication-date >= 20260101/);
  assert.equal(search.onlyLatestVersions, true);
  assert.equal(data.contracts.length, 4);
  assert.equal(data.coverage.totalNotices, 100);
  assert.equal(data.coverage.inspectedNotices, 4);
  assert.deepEqual(data.coverage.inspectedNoticeIds, ids);
  assert.equal(data.coverage.totalIsExact, true);
  assert.equal(data.coverage.hasMore, true);
  assert.equal(data.coverage.nextPage, 2);
  assert.equal(data.sources[0].status, 'partial');
});

test('rate limiting stops subsequent originals, cancels error bodies, and exposes retryable unread IDs', async () => {
  const attempted = []; let cancelled = 0;
  const data = await mockedFetch(async url => {
    if (url.includes('/v3/notices/search')) return Response.json(searchPayload());
    const id = /notice\/([^/]+)\/xml/.exec(url)[1]; attempted.push(id);
    if (id === ids[0]) return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode('limited')); }, cancel() { cancelled++; } }), { status: 429 });
    return new Response(fixtures[id]);
  }, () => loadBiTedContractPage({ year: 2026, limit: 4 }));
  assert.deepEqual(attempted, ids.slice(0, 2));
  assert.equal(cancelled, 1);
  assert.equal(data.coverage.failedNotices, 1);
  assert.deepEqual(data.coverage.failedNoticeIds, [ids[0]]);
  assert.deepEqual(data.coverage.unreadNoticeIds, ids.slice(2));
  assert.equal(data.sources[0].status, 'partial');
  assert.match(data.warnings.join(' '), /HTTP 429/);
});

test('HTTP 200 with an empty original exposes only safe transport metadata and stops the remaining batch', async () => {
  const attempted = [];
  const result = await mockedFetch(async url => {
    if (url.includes('/v3/notices/search')) return Response.json(searchPayload());
    attempted.push(/notice\/([^/]+)\/xml/.exec(url)[1]);
    return new Response('', { status: 200, headers: { 'Content-Type': 'application/xml', 'Content-Length': '0', 'Content-Encoding': 'gzip', 'Set-Cookie': 'must-never-appear=secret' } });
  }, () => loadBiTedContractPage({ year: 2026, limit: 4 }));
  assert.deepEqual(attempted, ids.slice(0, 2));
  assert.equal(result.sources[0].status, 'error');
  assert.equal(result.coverage.failedNotices, 2);
  assert.deepEqual(result.coverage.unreadNoticeIds, ids.slice(2));
  assert.equal(result.coverage.inspectedNotices, 0);
  assert.match(result.sources[0].message, /^TED 840042-2026: TED svarade HTTP 200 med tomt innehåll \(0 lästa byte\)/);
  assert.match(result.sources[0].message, /Content-Type=application\/xml; Content-Length=0; Content-Encoding=gzip/);
  assert.doesNotMatch(JSON.stringify(result), /must-never-appear|Set-Cookie/);
  assert.match(result.warnings.join(' '), /återstående original har inte hämtats/);
});

test('refresh after 429 makes forward progress by reusing only exact successfully parsed original IDs', async () => {
  const first = await mockedFetch(async url => {
    if (url.includes('/v3/notices/search')) return Response.json(searchPayload());
    const id = /notice\/([^/]+)\/xml/.exec(url)[1];
    return id === ids[0] ? new Response('limited', { status: 429 }) : new Response(fixtures[id]);
  }, () => loadBiTedContractPage({ year: 2026, limit: 4 }));
  assert.deepEqual(first.coverage.inspectedNoticeIds, [ids[1]]);
  assert.deepEqual(first.coverage.noticeOutcomes.map(outcome => outcome.noticeId), [ids[1]]);
  const originalFetch = first.contracts[0].fetchedAt;
  const attempted = [];
  const resumed = await mockedFetch(async url => {
    if (url.includes('/v3/notices/search')) return Response.json(searchPayload());
    const id = /notice\/([^/]+)\/xml/.exec(url)[1]; attempted.push(id);
    return new Response(fixtures[id]);
  }, () => loadBiTedContractPage({ year: 2026, limit: 4, previous: first }));
  assert.deepEqual(attempted, [ids[0], ids[2], ids[3]], 'Never repeatedly consume the allowance on an already parsed prefix');
  assert.deepEqual(resumed.coverage.reusedNoticeIds, [ids[1]]);
  assert.equal(resumed.coverage.inspectedNotices, 4);
  assert.equal(resumed.coverage.failedNotices, 0);
  assert.equal(resumed.coverage.unreadNotices, 0);
  assert.equal(resumed.coverage.noticeOutcomes.length, 4);
  assert.equal(resumed.contracts.length, 4);
  assert.equal(resumed.sources[0].status, 'ok');
  assert.equal(resumed.contracts.find(row => row.noticeId === ids[1]).fetchedAt, originalFetch);
});

test('resumed zero-row originals preserve unsupported and omitted coverage without pretending they failed or vanished', async () => {
  const missingCpv = alter(ids[1], root => { delete root['cac:ProcurementProjectLot']['cac:ProcurementProject']['cac:MainCommodityClassification']; });
  const selectedIds = ids.slice(0, 2);
  const first = await mockedFetch(async url => {
    if (url.includes('/v3/notices/search')) return Response.json(searchPayload(selectedIds));
    return new Response(url.includes(ids[0]) ? '<TED_EXPORT><FORM_SECTION><F03/></FORM_SECTION></TED_EXPORT>' : missingCpv);
  }, () => loadBiTedContractPage({ year: 2026, limit: 2 }));
  assert.equal(first.contracts.length, 0);
  assert.equal(first.coverage.unsupportedNotices, 1);
  assert.equal(first.coverage.omittedContracts, 1);
  const resumed = await mockedFetch(async url => {
    assert.match(url, /\/v3\/notices\/search$/, 'A completed zero-row outcome also has a verifiable source identity');
    return Response.json(searchPayload(selectedIds));
  }, () => loadBiTedContractPage({ year: 2026, limit: 2, previous: first }));
  assert.deepEqual(resumed.coverage.reusedNoticeIds, selectedIds);
  assert.equal(resumed.coverage.inspectedNotices, 2);
  assert.equal(resumed.coverage.unsupportedNotices, 1);
  assert.equal(resumed.coverage.omittedContracts, 1);
  assert.equal(resumed.coverage.failedNotices, 0);
  assert.equal(resumed.sources[0].status, 'partial');
  assert.match(resumed.warnings.join(' '), /äldre TED-XML/);
  assert.match(resumed.warnings.join(' '), /huvud-CPV/);
});

test('all failed originals and inconsistent empty pages are errors, while a verified empty year remains zero', async () => {
  const failed = await mockedFetch(async url => url.includes('/v3/notices/search') ? Response.json(searchPayload(ids.slice(0, 2))) : new Response('unavailable', { status: 503 }), () => loadBiTedContractPage({ year: 2026, limit: 2 }));
  assert.equal(failed.sources[0].status, 'error');
  assert.equal(failed.coverage.failedNotices, 2);
  assert.match(failed.sources[0].message, /^TED 840042-2026: TED svarade HTTP 503\./, 'Cache/API error messages must preserve the first real failure, before count summaries');
  for (const [total, expected] of [[0, 'ok'], [20, 'error']]) {
    const result = await mockedFetch(async () => Response.json(searchPayload([], total)), () => loadBiTedContractPage({ year: 2026, limit: 2 }));
    assert.equal(result.sources[0].status, expected);
  }
  await assert.rejects(() => loadBiTedContractPage({ year: 2022 }), /2023/);
  await assert.rejects(() => loadBiTedContractPage({ year: 2026, limit: 21 }), /20 annonser/);
  await assert.rejects(() => loadBiTedContractPage({ year: 2026, page: 751 }), /giltig TED-sida/);
});

test('Avropa keeps agreement/supplier grain, source freshness and raw CSV distinct from tender documents', async () => {
  const csv = await readFile(new URL('./fixtures/bi/avropa-it-drift-subset.csv', import.meta.url), 'utf8');
  const parsed = parseAvropaFrameworks(csv, fetchedAt);
  const data = biAvropaContracts({ items: parsed.items, warnings: ['Tidigare hämtning används'], source: { id: 'avropa-frameworks', label: 'Avropa', url: 'https://www.avropa.se/om-avropa.se/psidata/', status: 'partial', message: '', fetchedAt, sourceUpdatedAt: parsed.sourceUpdatedAt, stale: true, inspected: parsed.inspected } });
  assert.equal(data.contracts.length, 2);
  assert.notEqual(data.contracts[0].contractId, data.contracts[1].contractId);
  for (const contract of data.contracts) {
    assert.equal(contract.frameworkId, undefined);
    assert.equal(contract.startAt, '2024-11-14');
    assert.equal(contract.endAt, '2028-11-13');
    assert.equal(contract.maxEndAt, undefined, 'Blank maximum-extension fields must remain unknown');
    assert.equal(contract.fieldEvidence.endAt.basis, 'current-register');
    assert.equal(contract.rawSourceUrl, 'https://www.avropa.se/giltigaramavtal/csv');
    assert.equal(contract.documentUrl, undefined);
    assert.equal(contract.value, null);
    assert.equal(contract.fetchedAt, fetchedAt);
    assert.match(contract.warnings.join(' '), /ursprungliga hämtdatum/);
  }
  assert.equal(data.sources[0].stale, true);
  assert.equal(data.fetchedAt, fetchedAt);
});
