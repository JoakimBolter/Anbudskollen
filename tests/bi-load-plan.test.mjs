import assert from 'node:assert/strict';
import test from 'node:test';
import { BI_LOAD_MAX_PAGE, biLoadJobKey, biPageNeedsRetry, nextBiLoadJob, normalizeBiSavedPages } from '../lib/bi-load-plan.ts';

function page(year, number, patch = {}) {
  return {
    contracts: [], warnings: [], fetchedAt: '2026-12-03T10:00:00Z',
    sources: [{ id: `ted-${year}-${number}`, status: 'partial' }],
    coverage: { source: 'ted', year, page: number, pageSize: 20, totalNotices: 60, totalIsExact: true,
      inspectedNotices: 20, returnedNotices: 20, failedNotices: 0, unreadNotices: 0, hasMore: number < 3, ...patch },
  };
}
const pick = (pages, patch = {}) => nextBiLoadJob(pages, { currentYear: 2026, ...patch });
const key = (year, number) => biLoadJobKey({ year, page: number });

test('a last search page with unread originals is retried even when it has no next page', () => {
  const source = page(2023, 1, { totalNotices: 18, returnedNotices: 18, inspectedNotices: 5, unreadNotices: 12, failedNotices: 1, hasMore: false });
  assert.deepEqual(pick([source], { year: 2023 }), { source: 'ted', year: 2023, page: 1, refresh: true });
  assert.equal(pick([source], { year: 2023, attempted: new Set([key(2023, 1)]) }), undefined);
  assert.equal(biPageNeedsRetry(source), true, 'No next job does not declare source gaps complete');
  const repaired = page(2023, 1, { totalNotices: 18, returnedNotices: 18, inspectedNotices: 18, hasMore: false });
  assert.equal(biPageNeedsRetry(repaired), false);
  assert.equal(pick([repaired], { year: 2023 }), undefined);
});

test('fresh annual pages interleave fairly and a selected year stays scoped', () => {
  const pages = [], attempted = new Set(), observed = [];
  for (let index = 0; index < 8; index++) {
    const job = pick(pages, { attempted });
    observed.push([job.year, job.page]);
    attempted.add(biLoadJobKey(job));
    pages.push(page(job.year, job.page));
  }
  assert.deepEqual(observed, [[2026, 1], [2025, 1], [2024, 1], [2023, 1], [2026, 2], [2025, 2], [2024, 2], [2023, 2]]);
  assert.equal(pick(pages, { year: 2024 }).year, 2024);
  assert.equal(pick(pages, { year: 2022 }), undefined);
  assert.equal(pick(pages, { year: 2027 }), undefined);
});

test('missing internal pages are recovered without mutating retained rows or skipping an unsuccessful attempt', () => {
  const pages = [page(2026, 1), page(2026, 3)];
  pages[0].contracts.push({ id: 'preserved-contract', documentUrl: 'https://official.example/document' });
  const original = JSON.stringify(pages);
  assert.deepEqual(pick(pages, { year: 2026 }), { source: 'ted', year: 2026, page: 2, refresh: false });
  assert.equal(pick(pages, { year: 2026, attempted: new Set([key(2026, 2)]) }), undefined);
  assert.equal(JSON.stringify(pages), original);
  assert.equal(pick([...pages, page(2026, 2)], { year: 2026 }), undefined);
});

test('verified zero years stop but errors and timed-out totals cannot certify an empty market', () => {
  const empty = page(2026, 1, { totalNotices: 0, returnedNotices: 0, inspectedNotices: 0, hasMore: false });
  assert.equal(pick([empty], { year: 2026 }), undefined);
  const failed = { ...empty, sources: [{ status: 'error' }] };
  assert.equal(pick([failed], { year: 2026 }).refresh, true);
  const timedOut = page(2026, 1, { totalNotices: 0, totalIsExact: false, returnedNotices: 0, inspectedNotices: 0, hasMore: false });
  assert.equal(pick([timedOut], { year: 2026 }).refresh, true);
  assert.equal(pick([timedOut], { year: 2026, attempted: new Set([key(2026, 1)]) }), undefined);
  assert.equal(biPageNeedsRetry(timedOut), true);
});

test('unsupported and omitted contracts are inspected outcomes, while actual unread originals take priority', () => {
  const complete = page(2026, 1, { totalNotices: 40, unsupportedNotices: 20, omittedContracts: 3 });
  assert.equal(biPageNeedsRetry(complete), false);
  assert.equal(pick([complete], { year: 2026 }).page, 2);
  const incomplete = page(2026, 2, { totalNotices: 60, unreadNoticeIds: ['unread-original'], hasMore: true });
  assert.deepEqual(pick([complete, incomplete], { year: 2026 }), { source: 'ted', year: 2026, page: 2, refresh: true });
  assert.deepEqual(pick([complete, incomplete], { year: 2026, attempted: new Set([key(2026, 2)]) }), { source: 'ted', year: 2026, page: 3, refresh: false });
});

test('newer search totals and page snapshots outrank an old terminal page without dropping its data', () => {
  const older = page(2026, 2, { totalNotices: 40, hasMore: false });
  const newest = { ...page(2026, 1, { totalNotices: 60, hasMore: true }), fetchedAt: '2026-12-03T11:00:00Z' };
  assert.equal(pick([newest, older], { year: 2026 }).page, 3);
  const oldIncomplete = { ...page(2026, 1, { unreadNotices: 10, inspectedNotices: 10 }), fetchedAt: '2026-12-03T09:00:00Z' };
  assert.equal(pick([oldIncomplete, newest, older], { year: 2026 }).refresh, false);
  assert.equal(older.coverage.totalNotices, 40);
});

test('all-mode discovery remains bounded to the API page ceiling', () => {
  const pages = Array.from({ length: BI_LOAD_MAX_PAGE - 1 }, (_, index) => page(2026, index + 1, { totalNotices: 1_000_000, hasMore: true }));
  assert.equal(pick(pages, { year: 2026 }).page, BI_LOAD_MAX_PAGE);
  pages.push(page(2026, BI_LOAD_MAX_PAGE, { totalNotices: 1_000_000, hasMore: true }));
  assert.equal(pick(pages, { year: 2026 }), undefined);
  assert.equal(pick([], { currentYear: 9999 }), undefined);
});

test('saved pagination retains more than ten pages and ignores malformed or out-of-scope preferences', () => {
  const raw = { '2026': 37, '2025': 9999, '2024': 1.5, '2023': 0, '2022': 5, '2027': 5, '02026': 8, unrelated: 5 };
  assert.deepEqual(normalizeBiSavedPages(raw, 2026), { '2026': 37, '2025': 750 });
  for (const value of [null, [], 'invalid', 44]) assert.deepEqual(normalizeBiSavedPages(value, 2026), {});
  assert.equal(raw['2025'], 9999);
});
