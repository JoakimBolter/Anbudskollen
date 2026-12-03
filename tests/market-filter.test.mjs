import test from 'node:test';
import assert from 'node:assert/strict';
import { filterMarketRecords, marketValueMatches, uniqueMarketRecords } from '../lib/data/market-filter.ts';

const base = { id: '1', sourceId: 'avropa-plans', title: 'IT-konsulter', description: 'Systemutveckling', buyer: 'Myndighet', buyerId: '202100-6297', cpv: ['72222000'], value: null, currency: 'SEK', fetchedAt: '2026-12-03T08:00:00Z' };
const filters = { query: '', source: 'all', kind: 'all', year: '', cpv: '72', minValue: '', maxValue: '', includeUnknown: true, includeUnclassified: true };

test('real value intervals overlap without midpoint fabrication', () => {
  const record = { ...base, valueMin: 50e6, valueMax: 100e6 };
  assert.equal(marketValueMatches(record, { minValue: '60000000', maxValue: '70000000', includeUnknown: false }), true);
  assert.equal(marketValueMatches(record, { minValue: '100000001', maxValue: '', includeUnknown: false }), false);
  assert.equal(marketValueMatches(record, { minValue: '100000000', maxValue: '', includeUnknown: false }), true);
  assert.equal(record.value, null);
});

test('unknown SEK values and foreign currencies respect explicit inclusion', () => {
  for (const record of [base, { ...base, value: 5000000, currency: 'EUR' }]) {
    assert.equal(marketValueMatches(record, { minValue: '1', maxValue: '', includeUnknown: false }), false);
    assert.equal(marketValueMatches(record, { minValue: '1', maxValue: '', includeUnknown: true }), true);
  }
});

test('invalid identities cannot match missing identifiers', () => {
  const missing = { ...base, buyerId: '', suppliers: [{name: 'AB', id: ''}] };
  assert.equal(filterMarketRecords([missing], { ...filters, supplierId: 'letters' }).length, 0);
  assert.equal(filterMarketRecords([missing], { ...filters, buyerId: 'letters' }).length, 0);
  assert.equal(filterMarketRecords([base], { ...filters, buyerId: 'SE202100629701' }).length, 1);
});

test('text-only IT records and CPV child categories have explicit semantics', () => {
  assert.equal(filterMarketRecords([{ ...base, cpv: [] }], { ...filters, includeUnclassified: false }).length, 0);
  assert.equal(filterMarketRecords([base], { ...filters, cpv: '72220000' }).length, 1);
  assert.equal(filterMarketRecords([base], { ...filters, cpv: '725' }).length, 0);
});

test('a publisher period can filter history without inventing publication dates', () => {
  const record = { ...base, sourcePeriod: '2026-11' };
  assert.equal(filterMarketRecords([record], { ...filters, year: '2026' }).length, 1);
  assert.equal(record.publishedAt, undefined);
});

test('deduplication preserves unrelated source records and uses latest same-source ID', () => {
  const other = { ...base, sourceId: 'stockholm-plans' };
  const updated = { ...base, title: 'IT-konsulter uppdaterad', fetchedAt: '2026-12-04T08:00:00Z' };
  const result = uniqueMarketRecords([base, other, updated]);
  assert.equal(result.length, 2);
  assert.equal(result.find(r => r.sourceId === base.sourceId).title, updated.title);
});
