import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBiPlanning, classifyBiAreas, summarizeBiPlanning } from '../lib/data/bi-planning.ts';
import { biViewQuarterBins, filterBiViewRows, hasInvalidBiValueRange, matchesBiViewDrill, normalizeBiViewOptions } from '../lib/bi-view.ts';

const start = '2026-12-03', end = '2029-12-03';
const contract = (id, endAt, title = 'Systemutveckling') => ({
  id, title, buyer: 'Testköpare', buyerId: '', suppliers: [], areas: classifyBiAreas(title),
  source: 'ted', sourceUrl: 'https://ted.europa.eu/', kind: 'contract', value: 100, currency: 'SEK', valueScope: 'contract',
  endAt, fieldEvidence: {}, warnings: [], fetchedAt: '2026-12-03T08:00:00Z',
});
const plan = buildBiPlanning([
  contract('before', '2027-12-02'),
  contract('first', '2027-12-03'),
  contract('last', '2030-12-02'),
  contract('after', '2030-12-03'),
  contract('missing', undefined),
], { today: start });
const ids = rows => rows.map(row => row.id);
const drill = value => plan.rows.filter(row => matchesBiViewDrill(row, value, 'procurementStart', start, end));

test('year, quarter and matrix drills respect the same partial first and last periods as displayed counts', () => {
  assert.deepEqual(ids(drill({ year: 2026, withinWindow: true })), ['first']);
  assert.deepEqual(ids(drill({ quarter: '2026-Q4', withinWindow: true })), ['first']);
  assert.deepEqual(ids(drill({ year: 2029, quarter: '2029-Q4', withinWindow: true })), ['last']);
  assert.deepEqual(ids(drill({ area: 'applications', withinWindow: true })), ['first', 'last']);
  assert.deepEqual(ids(drill({ year: 2026, area: 'applications', withinWindow: true })), ['first']);
  assert.deepEqual(ids(drill({ bucket: 'before' })), ['before']);
  assert.deepEqual(ids(drill({ bucket: 'after' })), ['after']);
});

test('quarter bins include zeros and reconcile with model summary including separate outside-period counts', () => {
  const bins = biViewQuarterBins(plan.rows, 'procurementStart', start, end);
  const summary = summarizeBiPlanning(plan.rows, 'procurementStart', { start, endExclusive: end });
  assert.equal(bins.filter(bin => !bin.bucket).length, 13);
  assert.equal(bins.find(bin => bin.id === '2026-Q4').count, 1);
  assert.equal(bins.find(bin => bin.id === '2029-Q4').count, 1);
  assert.equal(bins.find(bin => bin.id === '2027-Q1').count, 0);
  assert.equal(bins.find(bin => bin.bucket === 'before').count, summary.beforeWindowCount);
  assert.equal(bins.find(bin => bin.bucket === 'after').count, summary.afterWindowCount);
  assert.equal(bins.reduce((sum, bin) => sum + bin.count, 0) + summary.unanchoredCount, summary.totals.count);
  for (const bin of bins.filter(bin => !bin.bucket)) {
    assert.equal(drill({ quarter: bin.id, withinWindow: true }).length, bin.count);
  }
});

test('invalid partial value inputs give an empty visible selection without throwing during render', () => {
  for (const filters of [{ minValue: -1 }, { maxValue: -1 }, { minValue: 20, maxValue: 10 }, { minValue: Infinity }, { maxValue: NaN }]) {
    assert.equal(hasInvalidBiValueRange(filters), true);
    assert.doesNotThrow(() => filterBiViewRows(plan.rows, filters));
    assert.deepEqual(filterBiViewRows(plan.rows, filters), []);
  }
  assert.equal(hasInvalidBiValueRange({}), false);
  assert.equal(filterBiViewRows(plan.rows, { minValue: 100, maxValue: 100 }).length, 5);
});

test('stored and edited planning assumptions remain bounded, ordered and safe for the model', () => {
  const normalized = normalizeBiViewOptions({ scenario: 'unknown', today: '1900-01-01', procurementLeadMonths: -5,
    operationsTransitionMinMonths: 18.4, operationsTransitionMaxMonths: 6, otherTransitionMonths: Infinity });
  assert.equal(normalized.scenario, 'published');
  assert.equal(normalized.procurementLeadMonths, 0);
  assert.equal(normalized.operationsTransitionMinMonths, 18);
  assert.equal(normalized.operationsTransitionMaxMonths, 18);
  assert.equal(normalized.otherTransitionMonths, 0);
  assert.equal(normalized.today, undefined, 'Saved preferences must not freeze the rolling clock');
  assert.doesNotThrow(() => buildBiPlanning([contract('a', '2028-01-01')], { ...normalized, today: start }));
  assert.equal(normalizeBiViewOptions({ procurementLeadMonths: 9999 }).procurementLeadMonths, 60);
  assert.doesNotThrow(() => buildBiPlanning([], normalizeBiViewOptions(null)));
});
