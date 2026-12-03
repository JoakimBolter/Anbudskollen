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
const {
  municipalRecordOpportunity, municipalOpportunityValueMatches, isVerifiedItOpportunity,
  mergeExactOpportunities, searchMunicipal,
} = await import('../lib/data/municipal-opportunities.ts');
const {
  parseOpportunityFilters, mergeOpportunityResults, combinedOpportunityPage,
  searchOpportunitySources, SourcesUnavailableError,
} = await import('../lib/data/opportunities.ts');
const { valueRange } = await import('../lib/data/value-filter.ts');

const now = new Date('2026-12-03T11:00:00Z');
function record(changes = {}) {
  return {
    id: 'notice-1', sourceId: 'municipal-huddinge-open', sourceLabel: 'Huddinge · e-Avrop',
    sourceUrl: 'https://www.e-avrop.com/huddinge/visa/upphandling.aspx?id=123',
    discoveryUrl: 'https://www.e-avrop.com/huddinge/e-Upphandling/Default.aspx',
    title: 'IT-konsulttjänster', description: 'Systemutveckling', kind: 'open',
    buyer: 'Huddinge kommun', buyerId: '2120000068', municipalityId: 'huddinge', municipalityName: 'Huddinge kommun',
    cpv: ['72200000'], itEvidence: { kind: 'cpv', text: 'Publicerad CPV 72200000' },
    publishedAt: '2026-12-01', deadline: '2026-12-10', fetchedAt: '2026-12-03T08:00:00Z',
    value: null, currency: '', valueScope: 'unknown', ...changes,
  };
}
const opportunity = changes => municipalRecordOpportunity(record(changes), now);
function batch(id, items = [], status = 'ok') {
  return { items, source: { id, label: id, url: 'https://www.huddinge.se/upphandlingar', status, count: items.length,
    fetchedAt: now.toISOString(), message: status === 'error' ? 'Källan kunde inte hämtas.' : 'Verifierad lista.' }, warnings: [] };
}
function adapters(ids) {
  return ids.map(id => ({ id, municipalityId: id, label: id, phase: 'open', url: 'https://www.huddinge.se/upphandlingar', load: async () => batch(id) }));
}
function searchResult(items, changes = {}) {
  return { items, total: items.length, page: 1, pageSize: 25, hasMore: false, fetchedAt: now.toISOString(), warnings: [], ...changes };
}

test('only verified open/planned/dialogue records become opportunities; no manufactured CPV or publication dates', () => {
  for (const kind of ['qualification', 'signal', 'framework', 'awarded']) assert.equal(opportunity({ kind }), null, kind);
  const plan = opportunity({ kind: 'planned', cpv: [], title: 'Elektronisk signeringstjänst', description: '', publishedAt: undefined,
    plannedPeriod: '2026–2027', sourceYears: [2026, 2027], itEvidence: { kind: 'publisher-category', text: 'IT och telekom; elektronisk signeringstjänst' } });
  assert.ok(plan);
  assert.equal(plan.source, 'municipal'); assert.equal(plan.status, 'planned');
  assert.equal(plan.plannedPeriod, '2026–2027'); assert.equal(plan.plannedAt, undefined);
  assert.equal(plan.deadline, null); assert.equal(plan.publishedAt, ''); assert.deepEqual(plan.cpv, []);
  assert.deepEqual(plan.sourceYears, [2026, 2027]); assert.equal(plan.buyerId, '2120000068');
  assert.equal(plan.provenance[0].sourceId, 'municipal-huddinge-open');
  const mixed = opportunity({ cpv: ['48000000', '72200000'] });
  assert.ok(mixed); assert.deepEqual(mixed.cpv, ['48000000', '72200000']); assert.equal(isVerifiedItOpportunity(mixed), true);
  assert.equal(opportunity({ cpv: ['48000000'] }), null, 'Non-IT CPV is not overridden by title text');
  assert.equal(opportunity({ cpv: [], title: 'Kassasystem', description: '', itEvidence: { kind: 'publisher-category', text: 'IT-kategori' } }), null);
});

test('municipal deadlines retain precision and respect Stockholm calendar dates', () => {
  assert.ok(opportunity({ deadline: '2026-12-03' }));
  assert.equal(opportunity({ deadline: '2026-12-02' }), null);
  assert.equal(opportunity({ deadline: '2026-12-03T10:00:00Z' }), null);
  const dialogue = opportunity({ kind: 'dialogue', deadline: '2026-12-03T15:00:00+01:00' });
  assert.equal(dialogue.status, 'dialogue'); assert.equal(dialogue.deadline, '2026-12-03T15:00:00+01:00');
  assert.equal(opportunity({ deadline: 'Dec 4' }), null);
  assert.ok(opportunity({ deadline: undefined }), 'A verified open list can explicitly have no end date');
  const stockholmMidnight = new Date('2026-12-02T23:30:00Z');
  assert.equal(municipalRecordOpportunity(record({ deadline: '2026-12-02' }), stockholmMidnight), null);
});

test('municipal value filtering uses SEK, preserves ranges and does not fabricate a midpoint', () => {
  const requested = valueRange({ minValue: '4000000', maxValue: '8000000' });
  const range = opportunity({ value: null, valueMin: 5000000, valueMax: 10000000, currency: 'SEK' });
  assert.equal(municipalOpportunityValueMatches(range, requested), true); assert.equal(range.value, null);
  assert.equal(municipalOpportunityValueMatches({ ...range, currency: 'EUR' }, requested), false);
  assert.equal(municipalOpportunityValueMatches({ ...range, valueMin: 10000000, valueMax: 20000000 }, requested), false);
  assert.equal(municipalOpportunityValueMatches(opportunity(), requested), false);
  assert.equal(municipalOpportunityValueMatches(opportunity(), valueRange({ minValue: '4000000', includeUnknown: true })), true);
  assert.equal(municipalOpportunityValueMatches(opportunity({ value: 5000000, currency: 'EUR' }), valueRange({ minValue: '1', includeUnknown: true })), false);
});

test('exact merge retains source provenance; same title and shared plan URL never imply same procurement', () => {
  const base = opportunity({ id: 'one', noticeId: 'e-avrop:notice:123' });
  const copy = { ...base, id: 'second-discovery', sourceLabel: 'Annan kommun · e-Avrop', noticeId: undefined,
    provenance: [{ sourceId: 'municipal-other-open', sourceLabel: 'Annan kommun', sourceUrl: base.sourceUrl, recordId: 'other', municipalityId: 'other' }] };
  const merged = mergeExactOpportunities([base, copy]);
  assert.equal(merged.items.length, 1); assert.equal(merged.duplicates, 1); assert.equal(merged.items[0].provenance.length, 2);
  const sameTitle = opportunity({ id: 'different-id', sourceUrl: 'https://www.e-avrop.com/huddinge/visa/upphandling.aspx?id=124' });
  assert.equal(mergeExactOpportunities([base, sameTitle]).items.length, 2);
  const planA = opportunity({ id: 'plan-a', kind: 'planned', sourceUrl: 'https://www.huddinge.se/upphandlingar#it', noticeId: undefined });
  const planB = { ...planA, id: 'plan-b', title: 'IT-drift' };
  assert.equal(mergeExactOpportunities([planA, planB]).items.length, 2);
  const listA = opportunity({ id: 'list-a', sourceUrl: 'https://www.e-avrop.com/huddinge/e-Upphandling/Default.aspx', noticeId: undefined });
  assert.equal(mergeExactOpportunities([listA, { ...listA, id: 'list-b' }]).items.length, 2);
});

test('a shared procedure UUID never collapses distinct planning and contract notices', () => {
  const uuid = '02a1e825-377f-717e-87e2-65cc3aa264e5';
  const municipal = opportunity({ procurementId: uuid, kind: 'planned', plannedPeriod: '2027-Q1' });
  const ted = { ...municipal, id: 'ted-123-2026', source: 'ted', sourceLabel: 'TED', sourceUrl: 'https://ted.europa.eu/sv/notice/-/detail/123-2026',
    noticeId: '123-2026', status: 'open', phase: 'open', municipalityId: undefined, municipalityName: undefined, provenance: undefined };
  const result = mergeExactOpportunities([municipal, ted]);
  assert.equal(result.items.length, 2); assert.equal(result.duplicates, 0);
  assert.deepEqual(result.items.map(item => item.status), ['planned', 'open']);
});

test('verified TED mirror IDs merge while related links and unscoped numbers do not', () => {
  const mirror = opportunity({ id: 'mercell-mirror', noticeId: 'ted:00775744-2026', sourceId: 'municipal-solna-mercell-open', sourceUrl: 'https://app.mercell.com/tender/7654321', publishedAt: '2026-12-01T10:00:00Z' });
  const buyers = [{ name: 'Solna stad', id: '2120000183' }, { name: 'Tyresö kommun', id: '2120000092' }];
  const ted = { ...mirror, id: 'ted-775744-2026', source: 'ted', sourceLabel: 'TED', noticeId: '775744-2026', sourceUrl: 'https://ted.europa.eu/sv/notice/-/detail/775744-2026', provenance: undefined, publishedAt: '2026-12-01', buyers, value: 5000000, currency: 'SEK', valueScope: 'estimated' };
  const merged = mergeExactOpportunities([ted, mirror]);
  assert.equal(merged.items.length, 1);
  assert.equal(merged.items[0].provenance.length, 2);
  assert.equal(merged.items[0].source, 'ted'); assert.deepEqual(merged.items[0].buyers, buyers);
  assert.equal(merged.items[0].value, 5000000); assert.equal(merged.items[0].valueScope, 'estimated');
  assert.ok(merged.items[0].originalLinks.some(link => link.url === mirror.sourceUrl));
  const related = { ...mirror, id: 'different', noticeId: '775744-2026', sourceUrl: 'https://app.mercell.com/tender/7654322', originalLinks: [{ label: 'Relaterad annons', url: ted.sourceUrl }] };
  assert.equal(mergeExactOpportunities([ted, related]).items.length, 2);
});

test('a mixed public municipal feed remains searchable for future planning notices', async () => {
  const mixed = { ...adapters(['mixed'])[0], phases: ['open', 'planned'] };
  const result = await searchMunicipal({ status: 'planned' }, { now, adapters: [mixed], load: async id => batch(id, [record({ kind: 'planned', plannedPeriod: '2027-Q2' }), record({ id: 'open-row' })]) });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].status, 'planned');
  assert.equal(result.items[0].plannedPeriod, '2027-Q2');
});

test('municipal loading is bounded to four, uses registered cached loaders and pages after filtering', async () => {
  const ids = Array.from({ length: 9 }, (_, i) => `municipal-${i}`); let active = 0, maximum = 0;
  const loaded = [];
  const result = await searchMunicipal({ status: 'all', page: 2, limit: 3 }, {
    now, adapters: adapters(ids), load: async id => {
      loaded.push(id); active++; maximum = Math.max(active, maximum);
      await new Promise(resolve => setTimeout(resolve, 3)); active--;
      return batch(id, [record({ id, sourceId: id, municipalityId: id, sourceUrl: `https://public.clira.io/upphandlingAd/02a1e825-377f-717e-87e2-65cc3aa264e${id.at(-1)}` })]);
    },
  });
  assert.equal(maximum, 4); assert.equal(loaded.length, 9); assert.equal(result.total, 9);
  assert.equal(result.items.length, 3); assert.equal(result.hasMore, true); assert.equal(result.page, 2);
  assert.equal(result.totalIsExact, true);
});

test('municipality filter selects only that direct source; unknown/failed sources never certify an empty market', async () => {
  const all = adapters(['huddinge', 'ekero']); const calls = [];
  const result = await searchMunicipal({ municipality: 'ekero', status: 'all' }, { now, adapters: all, load: async id => { calls.push(id); return batch(id, []); } });
  assert.deepEqual(calls, ['ekero']); assert.equal(result.total, 0); assert.equal(result.sources[0].status, 'ok');
  const failed = await searchMunicipal({ status: 'all' }, { now, adapters: all, load: async () => { throw Error('HTTP 503'); } });
  assert.equal(failed.totalIsExact, false); assert.ok(failed.sources.every(source => source.status === 'error'));
  const unconnected = await searchMunicipal({ municipality: 'missing' }, { now, adapters: all, load: async () => { throw Error('must not fetch'); } });
  assert.equal(unconnected.totalIsExact, false); assert.equal(unconnected.sources[0].status, 'not-connected');
});

test('main filters force an explicitly selected municipality to the municipal feed and validate dialogue', () => {
  const parsed = parseOpportunityFilters(new URLSearchParams('source=ted&municipality=huddinge&status=dialogue&cpv=72'));
  assert.equal(parsed.source, 'municipal'); assert.equal(parsed.municipality, 'huddinge'); assert.equal(parsed.status, 'dialogue');
  assert.throws(() => parseOpportunityFilters(new URLSearchParams('municipality=../../secret')));
  assert.throws(() => parseOpportunityFilters(new URLSearchParams('source=unknown')));
});

test('phase filters skip irrelevant adapter loads and unconnected phases link to the selected municipality', async () => {
  const configured = adapters(['current', 'plan']); configured[1].phase = 'planned';
  for (const [status, expected] of [['open', ['current']], ['dialogue', ['current']], ['planned', ['plan']], ['all', ['current', 'plan']]]) {
    const calls = [];
    await searchMunicipal({ status }, { now, adapters: configured, load: async id => { calls.push(id); return batch(id); } });
    assert.deepEqual(calls, expected);
  }
  const unconnected = await searchMunicipal({ municipality: 'botkyrka', status: 'planned' }, { now, adapters: [], load: async () => { throw Error('must not fetch'); } });
  assert.match(unconnected.sources[0].label, /Botkyrka/);
  assert.match(unconnected.sources[0].url, /^https:\/\/www\.botkyrka\.se\//);
  assert.match(unconnected.warnings[0], /fasurval/);
});

test('only observed e-Avrop individual routes are used for URL identity', () => {
  for (const path of ['Lidingostad/visa/upphandling.aspx?id=75345', 'Lidingostad/visa/Rfi.aspx?id=75345', 'Lidingostad/e-Upphandling/Announcement.aspx?id=75345', 'Lidingostad/e-Upphandling/Rfi.aspx?id=75345']) {
    const one = opportunity({ id: 'one', noticeId: undefined, sourceUrl: `https://www.e-avrop.com/${path}` });
    const two = { ...one, id: 'two' };
    assert.equal(mergeExactOpportunities([one, two]).items.length, 1, path);
  }
  const plan = opportunity({ id: 'one', noticeId: undefined, sourceUrl: 'https://www.e-avrop.com/ekero/e-Upphandling/planedComing.aspx?id=75345' });
  assert.equal(mergeExactOpportunities([plan, { ...plan, id: 'two' }]).items.length, 2);
});

function fixtureSearchers(perSource = 20) {
  const calls = [];
  const searchers = Object.fromEntries(['ted', 'national', 'municipal'].map(source => [source, async filters => {
    calls.push({ source, ...filters });
    const offset = (filters.page - 1) * filters.limit;
    const items = Array.from({ length: Math.max(0, Math.min(filters.limit, perSource - offset)) }, (_, i) => ({
      ...opportunity({ id: `${source}-${offset + i}`, sourceUrl: `https://example.test/notice/${source}-${offset + i}` }),
      id: `${source}-${offset + i}`, source: source === 'national' ? 'mercell' : source,
      noticeId: undefined, procedureId: undefined,
    }));
    return searchResult(items, { page: filters.page, pageSize: filters.limit, total: perSource,
      hasMore: offset + filters.limit < perSource, sources: [{ id: source, label: source, status: 'ok', url: 'https://example.test/' }] });
  }]));
  return { searchers, calls };
}

test('three-source pages assign a fixed budget and never discard fetched rows', async () => {
  const { searchers, calls } = fixtureSearchers(60);
  const first = await searchOpportunitySources({ source: 'all', status: 'all', limit: 25, page: 1 }, searchers);
  const second = await searchOpportunitySources({ source: 'all', status: 'all', limit: 25, page: 2 }, searchers);
  assert.deepEqual(calls.map(call => call.limit), [9, 8, 8, 9, 8, 8]);
  assert.equal(first.items.length, 25); assert.equal(second.items.length, 25); assert.equal(first.pageSize, 25);
  assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 50);
  assert.equal(first.sources.length, 3); assert.equal(first.totalIsExact, false);
  assert.equal(combinedOpportunityPage({ limit: 50 }).reduce((sum, item) => sum + item.limit, 0), 50);
});

test('one- and two-record pages rotate source slots without consuming availability peeks', async () => {
  for (const limit of [1, 2]) {
    const { searchers } = fixtureSearchers(3); const seen = [];
    for (let page = 1; page <= Math.ceil(9 / limit); page++) {
      const result = await searchOpportunitySources({ source: 'all', status: 'all', limit, page }, searchers);
      assert.ok(result.items.length <= limit); seen.push(...result.items.map(item => item.id));
      assert.equal(result.hasMore, page < Math.ceil(9 / limit));
    }
    assert.equal(seen.length, 9); assert.equal(new Set(seen).size, 9);
  }
});

test('known dialogue types are not labelled open; complete source failure remains an error', async () => {
  const rfi = { ...opportunity({ kind: 'planned' }), source: 'mercell', noticeType: 'RequestForInformation' };
  const searchers = { ted: async () => searchResult([]), national: async () => searchResult([rfi]), municipal: async () => searchResult([]) };
  const dialogue = await searchOpportunitySources({ source: 'national', status: 'dialogue' }, searchers);
  assert.equal(dialogue.items[0].status, 'dialogue');
  const plan = await searchOpportunitySources({ source: 'national', status: 'planned' }, searchers);
  assert.equal(plan.items.length, 0); assert.equal(plan.totalIsExact, false);
  const failed = async () => { throw Error('offline'); };
  await assert.rejects(() => searchOpportunitySources({ source: 'all' }, { ted: failed, national: failed, municipal: failed }), SourcesUnavailableError);
  await assert.rejects(() => searchOpportunitySources({ source: 'municipal' }, { ...searchers, municipal: async () => searchResult([], { sources: [{ id: 'municipal-test', status: 'error', label: 'Test', url: '' }] }) }), SourcesUnavailableError);
});

test('merge keeps municipal text evidence and mixed CPV without loosening TED/national primary classification', () => {
  const text = opportunity({ id: 'text', cpv: [], itEvidence: { kind: 'text', text: 'IT-konsulttjänster' } });
  const mixed = opportunity({ id: 'mixed', cpv: ['48000000', '72200000'], sourceUrl: 'https://www.e-avrop.com/huddinge/visa/upphandling.aspx?id=999' });
  const nonMunicipal = { ...mixed, id: 'mercell-supply', source: 'mercell' };
  const merged = mergeOpportunityResults([searchResult([]), searchResult([nonMunicipal]), searchResult([text, mixed])].map(value => ({ status: 'fulfilled', value })), { limit: 25 });
  assert.equal(merged.items.length, 2); assert.ok(merged.items.some(item => item.id === text.id));
});
