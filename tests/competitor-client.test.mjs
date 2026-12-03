import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EMPTY_COMPETITOR_AWARD_FILTERS, filterCompetitorAwards, competitorValueError,
  sharedCompetitorBuyers, observedBuyerOverlap, cleanCompetitor, competitorBuyerKey, competitorKey,
} from '../lib/competitor-client.ts';

const award = { key: 'one', procurementId: 'P1', title: 'IT-tjänster', buyer: 'Kommunen', buyerId: '2120000001', year: 2025, publicationDate: '2025-02-01', cpv: '72200000', cpvs: ['72200000'], cpvLabel: 'Programmering', contractValue: 1200000, currency: 'SEK', valueScope: 'procurement', lotIds: ['L1'] };
const filters = { ...EMPTY_COMPETITOR_AWARD_FILTERS };
const profile = buyers => ({ buyers });

test('range filtering retains real zero values and makes unknowns explicit', () => {
  const rows = [award, { ...award, key: 'zero', contractValue: 0 }, { ...award, key: 'missing', contractValue: null }];
  assert.deepEqual(filterCompetitorAwards(rows, { ...filters, minValue: '0', maxValue: '0', includeUnknown: false }).map(x => x.key), ['zero']);
  assert.deepEqual(filterCompetitorAwards(rows, { ...filters, minValue: '1 200 000', maxValue: '1 200 000,00', includeUnknown: false }).map(x => x.key), ['one']);
  assert.deepEqual(filterCompetitorAwards(rows, { ...filters, minValue: '2000000', includeUnknown: true }).map(x => x.key), ['missing']);
});

test('invalid value ranges do not silently become unlimited searches', () => {
  assert.match(competitorValueError('not-a-number', ''), /positivt tal/);
  assert.match(competitorValueError('100', '99'), /lägsta/);
  assert.deepEqual(filterCompetitorAwards([award], { ...filters, minValue: 'bad' }), []);
  assert.equal(competitorValueError('0', '0'), '');
});

test('an award counted for multiple CPV codes can be opened from either drilldown', () => {
  const multiple = { ...award, cpvs: ['72200000', '72510000'] };
  assert.equal(filterCompetitorAwards([multiple], { ...filters, cpv: '72510000' }).length, 1);
  assert.equal(filterCompetitorAwards([multiple], { ...filters, cpv: '725' }).length, 1);
  assert.equal(filterCompetitorAwards([multiple], { ...filters, query: '72510000' }).length, 1);
  assert.equal(filterCompetitorAwards([multiple], { ...filters, cpv: '726' }).length, 0);
  assert.equal(filterCompetitorAwards([{ ...award, cpvs: undefined }], { ...filters, cpv: '722' }).length, 1);
});

test('customer drilldowns distinguish identical names with different legal IDs', () => {
  const rows = [award, { ...award, key: 'other', buyerId: '2120000002' }];
  assert.deepEqual(filterCompetitorAwards(rows, { ...filters, buyer: 'org:2120000001' }).map(x => x.key), ['one']);
});

test('customer overlap joins only exact IDs and never invents matches from a shared name', () => {
  const first = profile([{ name: 'Samma namn', id: '2120000001', wins: 3 }, { name: 'Utan ID', id: '', wins: 9 }]);
  const second = profile([{ name: 'Samma namn', id: '2120000002', wins: 5 }, { name: 'Utan ID', id: '', wins: 4 }]);
  assert.deepEqual(sharedCompetitorBuyers([first, second]), []);
  const third = profile([{ name: 'Bytt namn', id: '2120000001', wins: 2 }]);
  const shared = sharedCompetitorBuyers([first, third]);
  assert.equal(shared.length, 1); assert.deepEqual(shared[0].counts, [3, 2]);
  assert.deepEqual(observedBuyerOverlap(first, third), { shared: 1, union: 1, a: 1, b: 1 });
});

test('persisted competitor objects are bounded and invalid identities are not accepted as IDs', () => {
  assert.equal(cleanCompetitor({ name: 'Bolaget', id: 'letters' }).id, '');
  assert.equal(cleanCompetitor({ name: 'x'.repeat(1000), id: '5560000001' }).name.length, 180);
  assert.equal(cleanCompetitor(null), null);
  assert.equal(cleanCompetitor({ id: '5560000001' }).key, 'org:5560000001');
});


test('canonical source keys preserve unresolved buyers and local supplier notes separately', () => {
  const first = { ...award, buyerId: '', buyerKey: 'unresolved:DK1111:samma köpare', buyer: 'Samma köpare' };
  const second = { ...first, key: 'other', buyerKey: 'unresolved:DK2222:samma köpare' };
  assert.deepEqual(filterCompetitorAwards([first, second], { ...filters, buyer: first.buyerKey }).map(x => x.key), ['one']);
  assert.equal(competitorBuyerKey({ name: 'Samma köpare', id: '', key: first.buyerKey }), first.buyerKey);
  assert.equal(competitorBuyerKey({ name: '  Samma   köpare  ', id: '' }), 'name:samma köpare');
  const a = { name: 'Samma bolag', id: '', key: 'unresolved:DK1111:samma bolag' };
  const b = { name: 'Samma bolag', id: '', key: 'unresolved:DK2222:samma bolag' };
  assert.notEqual(competitorKey(a), competitorKey(b));
  assert.equal(cleanCompetitor(a).key, a.key);
  assert.equal(cleanCompetitor(b).key, b.key);
});
