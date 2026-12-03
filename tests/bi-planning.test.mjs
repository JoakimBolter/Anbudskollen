import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BI_AREAS, addCalendarMonths, biAnchorDate, buildBiPlanning, classifyBiAreas,
  exportBiPlanningRows, filterBiPlanning, groupBiContracts, stockholmToday, summarizeBiPlanning, validBiDate,
} from '../lib/data/bi-planning.ts';

const today = '2026-12-03';
function contract(overrides = {}) {
  const title = overrides.title || 'Systemutveckling';
  return {
    id: 'contract-1', title, buyer: 'Verifierad köpare', buyerId: '2120000019',
    suppliers: [{ name: 'Leverantör AB', id: '5560000001' }], areas: classifyBiAreas(title),
    source: 'ted', sourceUrl: 'https://ted.europa.eu/sv/notice/-/detail/123-2026',
    kind: 'contract', value: null, currency: '', valueScope: 'unknown',
    endAt: '2028-12-03', fieldEvidence: { endAt: { text: 'Planerad slutdag i resultatannonsen', basis: 'published-estimate' } },
    warnings: [], fetchedAt: '2026-12-03T08:00:00Z', ...overrides,
  };
}
const plan = (records, options = {}) => buildBiPlanning(records, { today, ...options });

test('calendar arithmetic clamps month ends, leap days and Stockholm today without fabricated timestamps', () => {
  assert.equal(addCalendarMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addCalendarMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addCalendarMonths('2028-02-29', 12), '2029-02-28');
  assert.equal(addCalendarMonths('2028-03-31', -1), '2028-02-29');
  assert.equal(addCalendarMonths('2026-12-03', 36), '2029-12-03');
  assert.equal(stockholmToday(new Date('2026-12-02T23:30:00Z')), '2026-12-03');
  assert.equal(stockholmToday(new Date('2026-06-02T22:30:00Z')), '2026-06-03');
  assert.equal(validBiDate('2026-02-31'), null);
  assert.equal(validBiDate('2027-02'), null, 'Month precision cannot become an exact expiry');
  assert.throws(() => addCalendarMonths('2026-02-31', 1), /Ogiltigt/);
});

test('operations use 12 months procurement plus 6–12 months transition; other services explicitly default to zero transition', () => {
  const [operations, other] = plan([contract({ id: 'ops', title: 'IT-drift' }), contract({ id: 'other' })]).rows;
  assert.equal(operations.procurementStartEarly, '2026-12-03');
  assert.equal(operations.procurementStartLatest, '2027-06-03');
  assert.equal(operations.transitionStartEarly, '2027-12-03');
  assert.equal(operations.transitionStartLatest, '2028-06-03');
  assert.equal(operations.urgency, 'procurement-window-open');
  assert.equal(other.procurementStartEarly, '2027-12-03');
  assert.equal(other.procurementStartLatest, '2027-12-03');
  assert.equal(other.transitionStartEarly, other.contractEnd);
  assert.equal(other.transitionMinMonths, 0); assert.equal(other.transitionMaxMonths, 0);
  assert.match(other.operationsReason, /0 månader/);
  for (const title of ['Datacentertjänster', 'Drifttjänster', 'Workplace services', 'IT-arbetsplats som tjänst', 'Webbdrift']) {
    assert.equal(plan([contract({ title })]).rows[0].operations, true, title);
  }
  for (const title of ['Infrastruktur', 'Cloud', 'IT-konsulter inom molnarkitektur']) {
    assert.equal(plan([contract({ title })]).rows[0].operations, false, title);
  }
  const custom = plan([contract({ title: 'IT-drift', endAt: '2028-03-31' })], {
    procurementLeadMonths: 1, operationsTransitionMinMonths: 1, operationsTransitionMaxMonths: 1,
  }).rows[0];
  assert.equal(custom.transitionStartEarly, '2028-02-29');
  assert.equal(custom.procurementStartEarly, '2028-01-31', 'Calculate total lead directly from expiry, not a repeatedly clamped intermediate date');
});

test('the 36-month half-open horizon follows possible procurement starts and retains overdue planning for future contracts', () => {
  const result = plan([
    contract({ id: 'long-inside', title: 'IT-drift', endAt: '2031-12-02' }),
    contract({ id: 'boundary', title: 'IT-drift', endAt: '2031-12-03' }),
    contract({ id: 'urgent', endAt: '2027-01-01' }),
    contract({ id: 'expired', endAt: '2026-12-02' }),
    contract({ id: 'today', endAt: today }),
    contract({ id: 'missing', endAt: undefined }),
  ]);
  assert.equal(result.horizonEnd, '2029-12-03'); assert.equal(result.horizonMonths, 36);
  assert.deepEqual(result.horizonRows.map(row => row.id), ['long-inside', 'urgent', 'today']);
  assert.equal(result.rows.find(row => row.id === 'long-inside').procurementStartEarly, '2029-12-02');
  assert.equal(result.rows.find(row => row.id === 'boundary').urgency, 'outside-horizon');
  const urgent = result.rows.find(row => row.id === 'urgent');
  assert.equal(urgent.urgency, 'procurement-window-passed'); assert.equal(urgent.contractEnd, '2027-01-01');
  assert.deepEqual(result.expired.map(row => row.id), ['expired']);
  assert.deepEqual(result.missingDates.map(row => row.id), ['missing']);
  assert.equal(result.coverage.contracts, result.horizonRows.length + result.missingDates.length + result.expired.length + result.outsideHorizon.length);
});

test('published expiry and explicit maximum extension remain separate scenarios, with honest fallback and no assumed option exercise', () => {
  const item = contract({ endAt: '2027-12-03', maxEndAt: '2029-12-03', renewalText: 'Option kan utnyttjas',
    fieldEvidence: { endAt: { text: 'Giltig till', basis: 'current-register' }, maxEndAt: { text: 'Max förl. till', basis: 'current-register' } } });
  const current = plan([item]).rows[0], maximum = plan([item], { scenario: 'maximum' }).rows[0];
  assert.equal(current.contractEnd, '2027-12-03'); assert.equal(current.scenarioUsed, 'published');
  assert.equal(maximum.contractEnd, '2029-12-03'); assert.equal(maximum.scenarioUsed, 'maximum');
  assert.equal(maximum.expiryBasis, 'current-register'); assert.equal(maximum.scenarioFallback, false);
  assert.match(maximum.warnings.join(' '), /bekräftar inte att optioner har utnyttjats/);
  const fallback = plan([contract({ renewalText: '2 år + 1 + 1 år' })], { scenario: 'maximum' }).rows[0];
  assert.equal(fallback.contractEnd, '2028-12-03'); assert.equal(fallback.scenarioUsed, 'published-fallback');
  assert.equal(fallback.scenarioFallback, true); assert.match(fallback.warnings.join(' '), /Inga förlängningsår antas/);
  const invalid = plan([contract({ maxEndAt: '2027-12-03' })], { scenario: 'maximum' }).rows[0];
  assert.equal(invalid.contractEnd, '2028-12-03'); assert.equal(invalid.scenarioFallback, true);
  assert.match(invalid.warnings.join(' '), /Maximalt slutdatum infaller före publicerat slut/);
});

test('only an explicit start plus explicit duration can derive expiry; award, signature and publication dates never substitute', () => {
  const metadata = { endAt: undefined, awardedAt: '2025-01-01', signedAt: '2025-02-01', publishedAt: '2025-03-01', duration: { amount: 24, unit: 'months' } };
  const unknown = plan([contract(metadata)]).rows[0];
  assert.equal(unknown.contractEnd, null); assert.equal(unknown.procurementStartEarly, null);
  assert.equal(unknown.urgency, 'missing-date'); assert.match(unknown.warnings.join(' '), /ersätter inte avtalsstart/);
  const derived = plan([contract({ ...metadata, startAt: '2026-01-31', duration: { amount: 13, unit: 'months' } })]).rows[0];
  assert.equal(derived.contractEnd, '2027-02-28'); assert.equal(derived.expiryBasis, 'derived-duration');
  assert.match(derived.expiryEvidence, /uttrycklig avtalsstart 2026-01-31 \+ 13 månader/);
  assert.equal(derived.contract.endAt, undefined, 'The source record is not rewritten into a purported published date');
  const leap = plan([contract({ endAt: undefined, startAt: '2024-02-28', duration: { amount: 2, unit: 'days' } })]).rows[0];
  assert.equal(leap.contractEnd, '2024-03-01'); assert.equal(leap.urgency, 'expired');
  const malformed = plan([contract({ endAt: '2027-02-31', duration: { amount: -1, unit: 'years' } })]).rows[0];
  assert.equal(malformed.urgency, 'missing-date'); assert.match(malformed.warnings.join(' '), /giltigt exakt datum/);
});

test('an option-inclusive duration yields only a possible maximum and is never added twice', () => {
  const item = contract({ endAt: undefined, startAt: '2026-01-31', duration: { amount: 48, unit: 'months', includesOptions: true }, renewalText: 'Löptiden inkluderar 2 + 1 + 1 år' });
  const current = plan([item]).rows[0], maximum = plan([item], { scenario: 'maximum' }).rows[0];
  assert.equal(current.contractEnd, null); assert.equal(current.urgency, 'missing-date');
  assert.match(current.warnings.join(' '), /Grundperiodens slut saknas/);
  assert.equal(maximum.contractEnd, '2030-01-31'); assert.equal(maximum.expiryBasis, 'derived-duration');
  assert.equal(maximum.scenarioUsed, 'maximum'); assert.match(maximum.expiryEvidence, /inga extra förlängningsår/);
});

test('Avropa supplier contracts remain separate without explicit common identity; verified grouping keeps parties and never sums repeated ceilings', () => {
  const first = contract({ id: 'avropa-001', source: 'avropa', kind: 'framework', contractId: '23.1-100-001', title: 'IT-konsulttjänster', startAt: '2026-01-01',
    value: 10000000, currency: 'SEK', valueScope: 'framework-ceiling' });
  const second = { ...first, id: 'avropa-002', contractId: '23.1-100-002', suppliers: [{ name: 'Annan AB', id: '5560000002' }] };
  assert.equal(groupBiContracts([first, second]).length, 2, 'Similar titles and contract-number prefixes are not verified common identities');
  const grouped = groupBiContracts([{ ...first, frameworkId: 'source-verified-fw' }, { ...second, frameworkId: 'source-verified-fw' }]);
  assert.equal(grouped.length, 1); assert.equal(grouped[0].suppliers.length, 2); assert.equal(grouped[0].value, 10000000);
  assert.deepEqual(grouped[0].memberIds, ['avropa-001', 'avropa-002']); assert.equal(grouped[0].contractIds.length, 2);
  assert.equal(grouped[0].contractId, undefined);
  assert.equal(groupBiContracts([{ ...first, frameworkId: 'same' }, { ...second, frameworkId: 'same', endAt: '2029-12-03' }]).length, 2);
  assert.equal(groupBiContracts([{ ...first, frameworkId: 'same' }, { ...second, frameworkId: 'same', buyerId: '2120000167' }]).length, 2);
  assert.equal(groupBiContracts([{ ...first, source: 'ted', frameworkId: 'same' }, { ...second, source: 'ted', frameworkId: 'same' }]).length, 2);
  const untyped = groupBiContracts([{ ...first, frameworkId: 'same', valueScope: 'contract' }, { ...second, frameworkId: 'same', valueScope: 'contract' }])[0];
  assert.equal(untyped.value, null); assert.match(untyped.warnings.join(' '), /summeras därför inte/);
  assert.match(plan(grouped).rows[0].warnings.join(' '), /inte slutdatum för enskilda avrop/);
});

test('one primary area makes summaries additive while multi-area checkbox filters match every published analytical tag', () => {
  const areas = classifyBiAreas('IT-drift, digital arbetsplats och cybersäkerhet');
  assert.deepEqual(new Set(areas.tags), new Set(['infrastructure', 'workplace', 'security']));
  const rows = plan([contract({ areas })]).horizonRows;
  assert.equal(filterBiPlanning(rows, { areas: ['infrastructure', 'workplace'] }).length, 1);
  const summary = summarizeBiPlanning(rows);
  assert.equal(summary.areas.length, BI_AREAS.length);
  assert.equal(summary.areas.reduce((sum, area) => sum + area.count, 0), 1);
  assert.equal(summary.crosstab.reduce((sum, cell) => sum + cell.count, 0), 1);
  assert.equal(classifyBiAreas('Övrigt stöd').primary, 'other-it');
  assert.equal(summary.areas.find(area => area.area === areas.primary).count, 1);
});

test('one selected date anchor prevents cross-year double counting and rolling charts reconcile overdue/unanchored/outside counts', () => {
  const records = [
    contract({ id: 'window', title: 'IT-drift', endAt: '2028-12-03' }),
    contract({ id: 'overdue', title: 'IT-drift', endAt: '2027-01-01' }),
    contract({ id: 'late-end', title: 'IT-drift', endAt: '2031-12-02' }),
    contract({ id: 'undated', endAt: undefined }),
  ];
  const result = plan(records), window = { start: result.today, endExclusive: result.horizonEnd };
  const summary = summarizeBiPlanning(result.rows, 'procurementStart', window);
  assert.deepEqual(summary.years.map(year => year.year), [2026, 2027, 2028, 2029]);
  assert.equal(summary.quarters.length, 13, 'A partial first and last quarter fit a 36-month rolling window');
  assert.equal(summary.quarters[0].quarter, '2026-Q4'); assert.equal(summary.quarters.at(-1).quarter, '2029-Q4');
  assert.equal(summary.beforeWindowCount, 1); assert.equal(summary.unanchoredCount, 1); assert.equal(summary.afterWindowCount, 0);
  assert.equal(summary.years.reduce((sum, year) => sum + year.count, 0) + summary.beforeWindowCount + summary.afterWindowCount + summary.unanchoredCount, summary.totals.count);
  assert.equal(summary.crosstab.reduce((sum, cell) => sum + cell.count, 0), 2);
  assert.equal(summary.quarters.reduce((sum, bucket) => sum + bucket.count, 0), 2);
  const earliest = result.rows.find(row => row.id === 'window');
  assert.equal(biAnchorDate(earliest), '2026-12-03');
  assert.equal(filterBiPlanning([earliest], { year: 2027, anchor: 'procurementStart' }).length, 0, 'Latest start in 2027 is not a second counting anchor');
  assert.equal(filterBiPlanning([earliest], { year: 2028, anchor: 'contractEnd' }).length, 1);
  const endings = summarizeBiPlanning(result.rows, 'contractEnd', window);
  assert.equal(endings.afterWindowCount, 1); assert.equal(endings.unanchoredCount, 1);
});

test('value filters and exports retain null/zero and aggregate currencies and value scopes separately', () => {
  const records = [
    contract({ id: 'sek-contract', value: 100, currency: 'SEK', valueScope: 'contract' }),
    contract({ id: 'eur-contract', value: 200, currency: 'EUR', valueScope: 'contract', rawSourceUrl: 'https://ted.europa.eu/en/notice/123-2026/xml' }),
    contract({ id: 'sek-estimate', value: 300, currency: 'SEK', valueScope: 'estimated' }),
    contract({ id: 'sek-ceiling', value: 400, currency: 'SEK', valueScope: 'framework-ceiling' }),
    contract({ id: 'unknown' }),
    contract({ id: 'zero', value: 0, currency: 'SEK', valueScope: 'contract' }),
  ];
  const rows = plan(records).horizonRows, totals = summarizeBiPlanning(rows).totals;
  assert.equal(totals.count, 6); assert.equal(totals.knownValueCount, 5); assert.equal(totals.unknownValueCount, 1);
  assert.equal(totals.values.length, 4);
  assert.deepEqual(totals.values.find(value => value.currency === 'SEK' && value.scope === 'contract'), { currency: 'SEK', scope: 'contract', amount: 100, count: 2 });
  assert.deepEqual(filterBiPlanning(rows, { minValue: 0, maxValue: 100, currency: 'SEK' }).map(row => row.id), ['sek-contract', 'zero']);
  assert.deepEqual(filterBiPlanning(rows, { minValue: 0, maxValue: 100, currency: 'SEK', includeUnknownValues: true }).map(row => row.id), ['sek-contract', 'unknown', 'zero']);
  assert.deepEqual(filterBiPlanning(rows, { minValue: 0, currency: 'EUR' }).map(row => row.id), ['eur-contract']);
  const knownOnly = filterBiPlanning(rows, { includeUnknownValues: false });
  assert.equal(knownOnly.length, 5); assert(knownOnly.some(row => row.id === 'eur-contract'), 'No amount interval means no silent SEK restriction');
  assert.equal(filterBiPlanning(rows, { includeUnknownValues: true }).length, 6);
  const exported = exportBiPlanningRows(rows, 'contractEnd');
  assert.equal(exported.find(row => row.ID === 'unknown').Värde, null);
  assert.equal(exported.find(row => row.ID === 'zero').Värde, 0);
  assert.equal(exported.find(row => row.ID === 'eur-contract').Valuta, 'EUR');
  assert.equal(exported.find(row => row.ID === 'eur-contract').Råkälldata, 'https://ted.europa.eu/en/notice/123-2026/xml');
  assert.equal(exported.find(row => row.ID === 'eur-contract').Dokumentlänk, '', 'Raw XML is not a tender-document link');
  assert.equal(exported[0].Ankardatum, '2028-12-03');
  assert.equal(exported[0].Signeringsdatum, null); assert.equal(exported[0].Tilldelningsdatum, null);
  assert.equal(exported[0]['Köparens org.nr'], '2120000019');
  assert.equal(exported[0].Beräkningsdatum, today);
  assert.equal(exported[0]['Horisontslut (exklusive)'], '2029-12-03');
  assert.equal(exported[0]['Upphandlingsledtid (månader)'], 12);
  assert.equal(exported[0]['Minsta övergång (månader)'], 0);
  assert.equal(exported[0]['Största övergång (månader)'], 0);
  assert.equal(exported[0]['Löptiden inkluderar optioner'], 'Ej verifierat');
  const optionRow = plan([contract({ endAt: undefined, startAt: '2026-01-31', duration: { amount: 48, unit: 'months', includesOptions: true }, renewalText: 'Inklusive optioner' })], { scenario: 'maximum' }).rows;
  const optionExport = exportBiPlanningRows(optionRow)[0];
  assert.equal(optionExport['Valt scenario'], 'maximum');
  assert.equal(optionExport['Publicerad löptid'], 48); assert.equal(optionExport.Löptidsenhet, 'months');
  assert.equal(optionExport['Löptiden inkluderar optioner'], 'Ja'); assert.equal(optionExport.Förlängningsvillkor, 'Inklusive optioner');
});

test('invalid assumptions are rejected rather than silently changing source dates or timings', () => {
  assert.throws(() => plan([], { today: '2026-02-31' }), /giltigt kalenderdatum/);
  assert.throws(() => plan([], { operationsTransitionMinMonths: 12, operationsTransitionMaxMonths: 6 }), /minsta tid före största/);
  assert.throws(() => plan([], { procurementLeadMonths: -1 }), /hela månader/);
  assert.throws(() => filterBiPlanning([], { minValue: 100, maxValue: 50 }), /värdeintervall/);
  assert.throws(() => summarizeBiPlanning([], 'procurementStart', { start: '2027-01-01', endExclusive: '2026-01-01' }), /summeringsfönster/);
});
