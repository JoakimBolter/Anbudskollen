import type { BiSourcePage } from './data/bi-api-types';

export const BI_LOAD_FIRST_YEAR = 2023;
export const BI_LOAD_PAGE_SIZE = 20;
export const BI_LOAD_MAX_PAGE = 750;

export type BiLoadJob = { source: 'ted'; year: number; page: number; refresh: boolean };
export type BiLoadPlanOptions = {
  currentYear: number;
  year?: number;
  /** One attempt per page in this run. Start a fresh set when resuming later. */
  attempted?: ReadonlySet<string>;
};

export function biLoadJobKey(job: Pick<BiLoadJob, 'year' | 'page'>): string {
  return `ted:${job.year}:${job.page}`;
}

const validCurrentYear = (year: number) => Number.isInteger(year) && year >= BI_LOAD_FIRST_YEAR && year <= 2099;
const validPage = (page: number | undefined): page is number => Number.isInteger(page) && page! >= 1 && page! <= BI_LOAD_MAX_PAGE;
const sourceUsable = (page: BiSourcePage) => page.sources.some(source => source.status === 'ok' || source.status === 'partial');
const pageTime = (page: BiSourcePage) => Date.parse(page.fetchedAt) || 0;

/** A partial search and an unfinished original are gaps, not completed pages.
 * Unsupported XML and unresolved contract chains are already inspected outcomes,
 * so retrying them endlessly would not recover any additional documents. */
export function biPageNeedsRetry(page: BiSourcePage): boolean {
  const coverage = page.coverage;
  if (coverage.source !== 'ted') return false;
  return !sourceUsable(page) || page.sources.some(source => source.stale)
    || Boolean(coverage.failedNotices || coverage.unreadNotices || coverage.failedNoticeIds?.length || coverage.unreadNoticeIds?.length)
    || coverage.totalIsExact === false
    || (coverage.hasMore === false && coverage.totalIsExact !== true)
    || (Number.isInteger(coverage.returnedNotices) && Number.isInteger(coverage.inspectedNotices)
      && coverage.inspectedNotices! < coverage.returnedNotices!);
}

/** Validate pagination preferences without truncating previously read years to
 * ten pages. These are page positions only; contracts are never kept here. */
export function normalizeBiSavedPages(value: unknown, currentYear: number): Record<string, number> {
  if (!validCurrentYear(currentYear) || !value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: Record<string, number> = {};
  for (const [key, count] of Object.entries(value)) {
    const year = Number(key);
    if (!/^20\d{2}$/.test(key) || year < BI_LOAD_FIRST_YEAR || year > currentYear
      || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) continue;
    result[key] = Math.min(BI_LOAD_MAX_PAGE, count);
  }
  return result;
}

function nextForYear(pages: readonly BiSourcePage[], year: number, attempted: ReadonlySet<string>): BiLoadJob | undefined {
  // A fresh annual search may shift page membership. Prefer each page's newest
  // snapshot; never mutate or discard the caller's previously fetched records.
  const known = new Map<number, BiSourcePage>();
  for (const page of pages) {
    const coverage = page.coverage;
    if (coverage.source !== 'ted' || coverage.year !== year || coverage.pageSize !== BI_LOAD_PAGE_SIZE || !validPage(coverage.page)) continue;
    const old = known.get(coverage.page);
    if (!old || pageTime(page) > pageTime(old)) known.set(coverage.page, page);
  }
  const ordered = [...known.entries()].sort(([a], [b]) => a - b);
  for (const [page, data] of ordered) {
    if (biPageNeedsRetry(data) && !attempted.has(biLoadJobKey({ year, page }))) return { source: 'ted', year, page, refresh: true };
  }

  let next = 1;
  while (known.has(next) && next <= BI_LOAD_MAX_PAGE) next++;
  if (next > BI_LOAD_MAX_PAGE || attempted.has(biLoadJobKey({ year, page: next }))) return undefined;
  if (!known.size) return { source: 'ted', year, page: next, refresh: false };

  // Search totals can change between cached pages. Only the freshest usable
  // exact search can close the year; an older terminal page cannot hide new hits.
  const exact = [...known.values()].filter(page => sourceUsable(page) && page.coverage.totalIsExact === true)
    .sort((a, b) => pageTime(b) - pageTime(a) || (b.coverage.totalNotices ?? -1) - (a.coverage.totalNotices ?? -1));
  const authority = exact[0]?.coverage;
  if (authority && Number.isInteger(authority.totalNotices) && authority.totalNotices! >= 0) {
    const lastPage = Math.ceil(authority.totalNotices! / BI_LOAD_PAGE_SIZE);
    return next <= lastPage ? { source: 'ted', year, page: next, refresh: false } : undefined;
  }
  if (authority?.hasMore === false && authority.page && next > authority.page) return undefined;
  // Fill an internal hole even if a later page has no trustworthy total.
  if (next < Math.max(...known.keys())) return { source: 'ted', year, page: next, refresh: false };
  const preceding = known.get(next - 1);
  if (preceding && sourceUsable(preceding) && preceding.coverage.hasMore === true && preceding.coverage.totalIsExact !== false) {
    return { source: 'ted', year, page: next, refresh: false };
  }
  return undefined;
}

/** Pick one next page. Call again after each settled response. An undefined
 * result means no unattempted job is currently available, not complete market
 * coverage: biPageNeedsRetry still identifies unresolved or timed-out pages. */
export function nextBiLoadJob(pages: readonly BiSourcePage[], options: BiLoadPlanOptions): BiLoadJob | undefined {
  if (!validCurrentYear(options.currentYear)) return undefined;
  if (options.year !== undefined && (!Number.isInteger(options.year) || options.year < BI_LOAD_FIRST_YEAR || options.year > options.currentYear)) return undefined;
  const attempted = options.attempted || new Set<string>();
  const attempts = new Map<number, number>();
  for (const key of attempted) {
    const match = /^ted:(20\d{2}):(\d{1,3})$/.exec(key);
    if (match && validPage(Number(match[2]))) attempts.set(Number(match[1]), (attempts.get(Number(match[1])) || 0) + 1);
  }
  const years = options.year === undefined
    ? Array.from({ length: options.currentYear - BI_LOAD_FIRST_YEAR + 1 }, (_, index) => options.currentYear - index)
    : [options.year];
  years.sort((a, b) => (attempts.get(a) || 0) - (attempts.get(b) || 0) || b - a);
  for (const year of years) {
    const job = nextForYear(pages, year, attempted);
    if (job) return job;
  }
  return undefined;
}
