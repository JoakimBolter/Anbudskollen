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
const { MUNICIPALITIES, MUNICIPAL_INTEGRATION_IDS, municipalPhaseStatus } = await import('../lib/data/municipal-registry.ts');
const { marketRecordYears, filterMarketRecords } = await import('../lib/data/market-filter.ts');
const { municipalRecord, municipalItEvidence, fetchMunicipalText, municipalBatch } = await import('../lib/data/municipal-core.ts');
const defaults = { query: '', source: 'all', kind: 'all', year: '', cpv: '72', minValue: '', maxValue: '', includeUnknown: true, includeUnclassified: true };
const meta = { id: 'municipal-test-planned', municipalityId: 'test', municipalityName: 'Testkommun', phase: 'planned', label: 'Testkommun · plan', url: 'https://kommun.example/inkop' };

test('all 26 requested municipalities have independent open/plan routes and review evidence', () => {
  assert.equal(MUNICIPALITIES.length, 26);
  assert.equal(new Set(MUNICIPALITIES.map(m => m.id)).size, 26);
  assert.equal(new Set(MUNICIPAL_INTEGRATION_IDS).size, MUNICIPAL_INTEGRATION_IDS.length);
  for (const municipality of MUNICIPALITIES) {
    assert.equal(new URL(municipality.url).protocol, 'https:');
    assert.match(municipality.reviewedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(municipality.note && municipality.open.note && municipality.planned.note);
  }
  const nynashamn = MUNICIPALITIES.find(m => m.id === 'nynashamn');
  assert.equal(nynashamn.planned.mode, 'signal');
  assert.equal(nynashamn.planned.url, nynashamn.url); // dynamic file changes must not strand the primary link
  assert.equal(MUNICIPALITIES.find(m => m.id === 'botkyrka').planned.adapterId, 'municipal-botkyrka-planned');
});

test('an installed reader is not a successful import; valid zero, failure and stale data differ', () => {
  const phase = { mode: 'open', adapterId: 'test', status: 'reference' };
  assert.equal(municipalPhaseStatus(phase).integrated, false);
  assert.equal(municipalPhaseStatus(phase, { status: 'ok', count: 0 }).integrated, false);
  assert.equal(municipalPhaseStatus(phase, { status: 'ok', count: 0, fetchedAt: '2026-12-03T08:00:00Z' }).integrated, true);
  assert.equal(municipalPhaseStatus(phase, { status: 'error', count: 0 }).integrated, false);
  assert.equal(municipalPhaseStatus(phase, { status: 'partial', stale: true, count: 3, fetchedAt: '2026-11-03T08:00:00Z' }).integrated, false);
  assert.equal(municipalPhaseStatus({ ...phase, adapterId: undefined }, { status: 'ok', fetchedAt: '2026-12-03' }).integrated, false);
  const supplement = municipalPhaseStatus({ ...phase, coverage: 'supplementary' }, { status: 'partial', count: 0, fetchedAt: '2026-12-03T08:00:00Z' });
  assert.equal(supplement.integrated, true);
  assert.equal(supplement.text, 'Komplement via Mercell');
  assert.equal(supplement.tone, 'warning');
});

test('explicit plan ranges match both years without inventing a date or period for register task fields', () => {
  const row = municipalRecord(meta, '2026-12-03T08:00:00Z', { title: 'Serverdrift', kind: 'planned', plannedPeriod: '2026/2027', itEvidence: municipalItEvidence('Serverdrift') });
  assert.deepEqual(marketRecordYears(row), [2026, 2027]);
  assert.equal(row.plannedAt, undefined);
  assert.equal(row.deadline, undefined);
  assert.equal(filterMarketRecords([row], { ...defaults, year: '2027', municipality: 'test' }).length, 1);
  assert.equal(filterMarketRecords([row], { ...defaults, municipality: 'annan-kommun' }).length, 0);
  const signal = { ...row, kind: 'signal', sourceYears: undefined, plannedPeriod: undefined, sourcePeriod: '2026-10', details: [{ label: 'Förfallodatum', value: '2028-04-01' }] };
  assert.deepEqual(marketRecordYears(signal), [2026]);
  assert.deepEqual(marketRecordYears({ plannedPeriod: '2026–2028' }), [2026, 2027, 2028]);
});

test('service evidence does not invent CPV and does not admit bare software or hardware titles', () => {
  assert.equal(municipalItEvidence('Webbyrå').kind, 'text');
  assert.equal(municipalItEvidence('Server och nät'), null);
  assert.equal(municipalItEvidence('FME-licenser'), null);
  const evidence = municipalItEvidence('Planerings- och ruttoptimeringssystem', ['30196000', '72000000']);
  assert.equal(evidence.kind, 'cpv');
  assert.match(evidence.text, /inte som huvudklassificering/);
});

test('municipal software and web plans require explicit service content', () => {
  for (const text of [
    'IT konsulttjänster',
    'Upphandlingssystem. Upphandlingssystem som Tjänst.',
    'Webbpubliceringsverktyg & drift av webbplatser',
    'Webbpartner. Konsultstöd för applikationsförvaltning, support samt ny- och vidareutveckling av CMS-verktyg och webbplatser',
  ]) assert.equal(municipalItEvidence(text)?.kind, 'text', text);
  for (const text of ['Upphandlingssystem', 'Webbpartner', 'Webbpubliceringsverktyg', 'Systemstöd', 'IT och telekom', 'Office-licenser', 'Konsultstöd för kommunikation']) {
    assert.equal(municipalItEvidence(text), null, text);
  }
});

test('public fetch validates every redirect and never follows an external or non-HTTPS host', async () => {
  const previous = globalThis.fetch;
  let calls = 0;
  try {
    globalThis.fetch = async (url, init) => { calls++; assert.equal(init.redirect, 'manual'); return new Response('', { status: 302, headers: { location: 'https://other.example/private' } }); };
    await assert.rejects(fetchMunicipalText('https://kommun.example/inkop', ['kommun.example']), /verifierad offentlig/);
    assert.equal(calls, 1);
    await assert.rejects(fetchMunicipalText('http://kommun.example/inkop', ['kommun.example']), /verifierad offentlig/);
    assert.equal(calls, 1);
  } finally { globalThis.fetch = previous; }
});

test('a schema failure is reported as an error while a verified non-IT list is a successful zero', async () => {
  const zero = await municipalBatch(meta, async () => ({ items: [], inspected: 14 }));
  assert.equal(zero.source.status, 'ok'); assert.equal(zero.source.count, 0);
  const failed = await municipalBatch(meta, async () => { throw new Error('schema changed'); });
  assert.equal(failed.source.status, 'error'); assert.equal(failed.source.count, undefined);
  const signal = await municipalBatch(meta, async () => ({ items: [municipalRecord(meta, '2026-12-03', { title: 'IT-drift', kind: 'signal', itEvidence: municipalItEvidence('IT-drift') })], inspected: 20 }));
  assert.match(signal.source.message, /oklar upphandlingsfas/);
  assert.doesNotMatch(signal.source.message, /Planering kan ändras/);
});
