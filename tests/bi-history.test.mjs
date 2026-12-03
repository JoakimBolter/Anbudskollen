import assert from 'node:assert/strict';
import test from 'node:test';
import { biHistorySignature, dismissBiHistory, MAX_BI_HISTORY_DISMISSALS, readBiHistoryDismissals } from '../lib/bi-history.ts';

const source = overrides => ({ id: 'bi-ted-2026-p1-n20', label: 'TED 2026 sida 1', status: 'partial', count: 7,
  fetchedAt: '2026-12-03T10:00:00Z', url: 'https://ted.europa.eu/', message: 'Verifierade original', ...overrides });

test('clearing visible history does not hide a newly opened page merely because its server cache is older', () => {
  const first = source();
  const underlying = Object.freeze({ sources: Object.freeze([Object.freeze(first)]), contracts: Object.freeze([{ id: 'C1', documentUrl: 'https://official.example/document.pdf' }]) });
  const snapshot = JSON.stringify(underlying);
  const dismissed = new Set(dismissBiHistory(underlying.sources, []));
  const newlyOpenedCachedPage = source({ id: 'bi-ted-2026-p2-n20', fetchedAt: '2026-12-02T09:00:00Z' });
  assert.equal(dismissed.has(biHistorySignature(first)), true);
  assert.equal(dismissed.has(biHistorySignature(newlyOpenedCachedPage)), false);
  assert.equal(JSON.stringify(underlying), snapshot, 'Visibility preferences must leave contracts, evidence and links untouched');
});

test('updated source state reappears after a clear, while an identical cached snapshot remains dismissed', () => {
  const first = source();
  const roundTrip = readBiHistoryDismissals(JSON.stringify(dismissBiHistory([first], [])));
  const dismissed = new Set(roundTrip);
  assert.equal(dismissed.has(biHistorySignature({ ...first })), true);
  for (const change of [{ fetchedAt: '2026-12-03T11:00:00Z' }, { lastAttemptAt: '2026-12-03T11:00:00Z', stale: true }, { count: 10 }, { status: 'ok' }]) {
    assert.equal(dismissed.has(biHistorySignature(source(change))), false);
  }
  assert.equal(new Set(readBiHistoryDismissals('[]')).has(biHistorySignature(first)), false);
});

test('stored dismissal preferences are bounded, deduplicated and reject old timestamps or malformed payloads', () => {
  for (const malformed of ['1796303000000', '{}', 'not json', JSON.stringify([null, 12, {}])]) assert.deepEqual(readBiHistoryDismissals(malformed), []);
  const states = Array.from({ length: MAX_BI_HISTORY_DISMISSALS + 8 }, (_, index) => source({ id: `page-${index}` }));
  const dismissed = dismissBiHistory(states, []);
  assert.equal(dismissed.length, MAX_BI_HISTORY_DISMISSALS);
  assert.equal(dismissed.includes(biHistorySignature(states.at(-1))), true);
  assert.equal(dismissed.includes(biHistorySignature(states[0])), false);
  assert.deepEqual(readBiHistoryDismissals(JSON.stringify([dismissed[0], dismissed[0], 'x'.repeat(769)])), [dismissed[0]]);
});
