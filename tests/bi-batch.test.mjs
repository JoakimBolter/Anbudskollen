import assert from 'node:assert/strict';
import test from 'node:test';
import { createBiBatch, runBiBatch } from '../lib/bi-batch.ts';

const noticeIds = (page, count = 20) => Array.from({ length: count }, (_, index) => `${page * 100 + index}-2026`);
function page(number, total = 1000, overrides = {}) {
  const ids = noticeIds(number);
  return { contracts: ids.map(id => ({ id, noticeId: id, source: 'ted', documentUrl: 'https://official.example/document/' + id })),
    sources: [{ id: 'ted-' + number, status: total > number * 20 ? 'partial' : 'ok', message: 'Granskade original; fler söksidor finns.' }],
    warnings: [], fetchedAt: '2026-12-03T10:00:00Z', coverage: { source: 'ted', year: 2026, page: number, pageSize: 20,
      totalIsExact: true, totalNotices: total, returnedNotices: 20, inspectedNotices: 20, inspectedNoticeIds: ids,
      failedNotices: 0, unreadNotices: 0, hasMore: number * 20 < total }, ...overrides };
}
function harness(initial, read) {
  const pages = new Map(initial.map(item => [item.coverage.page, item]));
  const calls = [], progress = []; let stop = false;
  const io = { pages: () => [...pages.values()], shouldStop: () => stop, onProgress: state => progress.push(state), now: () => 100_000,
    read: async job => {
      calls.push(job);
      const result = await read(job);
      if (result?.ok) pages.set(job.page, result.data);
      return result;
    } };
  return { pages, calls, progress, io, stop: () => { stop = true; }, resume: () => { stop = false; } };
}

test('one 200-original action reads ten pages sequentially and normal pagination is not a pause', async () => {
  let active = 0, maximum = 0;
  const h = harness([page(1)], async job => {
    active++; maximum = Math.max(maximum, active); await Promise.resolve(); active--;
    return { ok: true, data: page(job.page) };
  });
  const state = await runBiBatch(createBiBatch(200, 2026, h.io.pages(), 2026), h.io);
  assert.equal(state.status, 'complete'); assert.equal(state.completedPages, 10); assert.equal(state.examinedNotices, 200);
  assert.deepEqual(h.calls.map(x => x.page), [2,3,4,5,6,7,8,9,10,11]); assert.equal(maximum, 1);
  assert.equal(h.pages.get(1).contracts[0].documentUrl, 'https://official.example/document/100-2026');
});

test('429 pauses after retaining partial evidence; resume revisits that page and counts unique originals', async () => {
  let limited = true;
  const partial = page(2, 60);
  partial.contracts = partial.contracts.slice(0, 3);
  partial.coverage = { ...partial.coverage, inspectedNotices: 3, inspectedNoticeIds: noticeIds(2, 3), failedNotices: 1, unreadNotices: 16 };
  partial.warnings = ['TED svarade HTTP 429.'];
  const h = harness([page(1, 60)], async job => ({ ok: true, data: limited ? partial : page(job.page, 60) }));
  const context = createBiBatch('all', 2026, h.io.pages(), 2026);
  const first = await runBiBatch(context, h.io);
  assert.equal(first.status, 'paused'); assert.equal(first.retryAt, 160_000); assert.equal(first.examinedNotices, 3);
  assert.equal(h.pages.get(2).contracts.length, 3); assert.equal(h.calls.length, 1);
  limited = false;
  const second = await runBiBatch(context, h.io);
  assert.equal(h.calls[1].page, 2); assert.equal(h.calls[1].refresh, true);
  assert.equal(second.status, 'complete'); assert.equal(second.examinedNotices, 40);
  assert.equal(h.pages.size, 3); assert.equal(h.pages.get(1).contracts.length, 20);
});

test('Stop lets an in-flight page finish and Resume continues with the next page without deleting documents', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const h = harness([page(1, 60)], async job => { if (job.page === 2) await pending; return { ok: true, data: page(job.page, 60) }; });
  const context = createBiBatch('all', 2026, h.io.pages(), 2026);
  const running = runBiBatch(context, h.io);
  h.stop(); resolve();
  const state = await running;
  assert.equal(state.status, 'stopped'); assert.deepEqual(h.calls.map(x => x.page), [2]);
  assert.equal(h.pages.get(2).contracts[0].documentUrl, 'https://official.example/document/200-2026');
  h.resume(); const resumed = await runBiBatch(context, h.io);
  assert.equal(resumed.status, 'complete'); assert.deepEqual(h.calls.map(x => x.page), [2,3]);
});

test('a failed source read retains all earlier records and does not report a completed market', async () => {
  const original = page(1, 40), snapshot = structuredClone(original);
  const h = harness([original], async () => ({ ok: false, message: 'HTTP 502' }));
  const state = await runBiBatch(createBiBatch('all', 2026, h.io.pages(), 2026), h.io);
  assert.equal(state.status, 'paused'); assert.equal(state.examinedNotices, 0); assert.deepEqual(h.io.pages(), [snapshot]);
});

test('one unavailable original remains a reported gap while other pages can load', async () => {
  const h = harness([page(1, 60)], async job => {
    const result = page(job.page, 60);
    if (job.page === 2) {
      result.coverage.failedNotices = 1; result.coverage.inspectedNotices = 19;
      result.coverage.inspectedNoticeIds = result.coverage.inspectedNoticeIds.slice(0,19);
      result.contracts = result.contracts.slice(0,19); result.warnings = ['TED 219-2026: TED svarade HTTP 404.'];
    }
    return { ok: true, data: result };
  });
  const state = await runBiBatch(createBiBatch('all', 2026, h.io.pages(), 2026), h.io);
  assert.equal(state.status, 'complete'); assert.deepEqual(h.calls.map(x => x.page), [2,3]);
  assert.match(state.message, /Kvarvarande läsfel/); assert.equal(h.pages.get(2).coverage.failedNotices, 1);
});

test('restoring many saved pages also pauses at a publisher limit and resumes exactly the interrupted page', async () => {
  let limited = true;
  const h = harness([page(1), page(2), page(3)], async job => {
    const result = page(job.page);
    if (limited) { result.warnings = ['TED svarade HTTP 429.']; result.coverage.unreadNotices = 1; }
    return { ok: true, data: result };
  });
  const context = createBiBatch('all', 2026, h.io.pages());
  context.restoreJobs = [1,2,3].map(number => ({source:'ted',year:2026,page:number,refresh:false}));
  context.maxPages = 3;
  const first = await runBiBatch(context,h.io);
  assert.equal(first.status,'paused'); assert.equal(h.calls.length,1);
  assert.equal(h.pages.size,3,'A paused restore cannot discard already loaded contracts');
  limited = false;
  const second = await runBiBatch(context,h.io);
  assert.equal(second.status,'complete'); assert.deepEqual(h.calls.map(x=>x.page),[1,1,2,3]);
  assert.equal(h.calls[1].refresh,true); assert.equal(h.calls[2].refresh,false);
  assert.equal(second.examinedNotices,0,'Reusing the same originals is not new coverage');
});
