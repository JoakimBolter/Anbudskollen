import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const code = stripTypeScriptTypes(await readFile(new URL('../lib/data/competitor-evidence.ts', import.meta.url), 'utf8'));
const { supplierEvidence, frameworkEndSignal } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const record = (changes = {}) => ({ id: 'contract-1', sourceId: 'avropa-frameworks', kind: 'framework', title: 'IT-konsulter', fetchedAt: '2026-12-03T08:00:00Z', suppliers: [{ name: 'Konsult AB', id: '5560000001' }], ...changes });
const supplier = { name: 'Konsult AB', id: '5560000001' };

test('supplementary records require the same legal ID when both IDs are present', () => {
  const differentEntity = record({ suppliers: [{ name: 'Konsult AB', id: '5560000002' }] });
  assert.deepEqual(supplierEvidence([differentEntity], supplier), []);
  const original = record({ suppliers: [{ name: 'Tidigare bolagsnamn AB', id: 'SE556000000101' }] });
  assert.equal(supplierEvidence([original], supplier)[0].match, 'organisation');
});

test('exact names without legal IDs stay review candidates and never become verified matches', () => {
  const noId = record({ suppliers: [{ name: '  KONSULT  AB ', id: '' }] });
  assert.equal(supplierEvidence([noId], supplier)[0].match, 'review');
  assert.equal(supplierEvidence([record()], { name: 'Konsult AB', id: '' })[0].match, 'name');
  assert.deepEqual(supplierEvidence([record()], { name: 'Konsult', id: '' }), []);
});

test('only same-source exact record IDs are deduplicated and newest retrieval wins', () => {
  const old = record({ fetchedAt: '2026-12-01T08:00:00Z' }), current = record();
  const otherSource = record({ sourceId: 'licitera' });
  const result = supplierEvidence([old, current, otherSource], supplier);
  assert.equal(result.length, 2);
  assert.equal(result.find(item => item.record.sourceId === 'avropa-frameworks').record.fetchedAt, current.fetchedAt);
});

test('an exact organisation match takes precedence over another supplier name in a multi-supplier record', () => {
  const multi = record({ suppliers: [{ name: 'Konsult AB', id: '' }, { name: 'Äldre namn', id: '556000-0001' }] });
  assert.equal(supplierEvidence([multi], supplier)[0].match, 'organisation');
});

test('end-date signal uses actual day precision and keeps extensions separate', () => {
  assert.equal(frameworkEndSignal(record({ endsAt: '2027-03-01', maxEndsAt: '2029-03-01' }), '2026-12-03'), 'within-year');
  assert.equal(frameworkEndSignal(record({ endsAt: '2026-12-01' }), '2026-12-03'), 'past');
  assert.equal(frameworkEndSignal(record({ endsAt: '2028-01-01' }), '2026-12-03'), 'later');
  assert.equal(frameworkEndSignal(record({ maxEndsAt: '2027-01-01' }), '2026-12-03'), 'unknown');
  assert.equal(frameworkEndSignal(record({ endsAt: '2027-02' }), '2026-12-03'), 'unknown');
  assert.equal(frameworkEndSignal(record({ endsAt: '2027-02-31' }), '2026-12-03'), 'unknown');
  assert.equal(frameworkEndSignal(record({ kind: 'awarded', endsAt: '2027-01-01' }), '2026-12-03'), 'unknown');
});
