import type { BiSourcePage } from './data/bi-api-types';
import { BI_LOAD_FIRST_YEAR, BI_LOAD_MAX_PAGE, biLoadJobKey, biPageNeedsRetry, nextBiLoadJob, type BiLoadJob } from './bi-load-plan';

export type BiBulkMode = 200 | 500 | 'all';
export type BiBulkState = {
  status: 'idle' | 'running' | 'paused' | 'complete' | 'stopped';
  mode: BiBulkMode;
  year?: number;
  completedPages: number;
  examinedNotices: number;
  message?: string;
  retryAt?: number;
};
export type BiReadResult = { ok: true; data: BiSourcePage } | { ok: false; message: string } | null;
export type BiBatchContext = {
  mode: BiBulkMode; year?: number; currentYear: number; maxPages: number;
  completedPages: number; baseline: Set<string>; attempted: Set<string>;
  restoreJobs?: BiLoadJob[];
  retryJobKey?: string;
};

export function biInspectedIds(pages: readonly BiSourcePage[]): Set<string> {
  return new Set(pages.filter(page => page.coverage.source === 'ted').flatMap(page => page.coverage.inspectedNoticeIds || []));
}
export function createBiBatch(mode: BiBulkMode, currentYear: number, pages: readonly BiSourcePage[], year?: number): BiBatchContext {
  if (![200, 500, 'all'].includes(mode) || !Number.isInteger(currentYear) || currentYear < BI_LOAD_FIRST_YEAR
    || year !== undefined && (!Number.isInteger(year) || year < BI_LOAD_FIRST_YEAR || year > currentYear)) throw new Error('Välj en giltig inläsningsomgång.');
  return { mode, year, currentYear, maxPages: mode === 'all' ? BI_LOAD_MAX_PAGE * (year ? 1 : currentYear - BI_LOAD_FIRST_YEAR + 1) : mode / 20,
    completedPages: 0, baseline: biInspectedIds(pages), attempted: new Set() };
}
export function biPauseReason(page: BiSourcePage): string | undefined {
  const messages = [...page.sources.map(source => source.message), ...page.warnings];
  if (page.sources.some(source => source.stale)) return 'Källan kunde inte uppdateras. Senast sparade avtal och dokumentlänkar visas fortfarande.';
  const transport = messages.find(message => /HTTP\s*(?:403|408|425|429|5\d{2})|tomt (?:originalsvar|innehåll)|tidsgräns|hämtningsbudgeten|hämtningstiden/i.test(message));
  if (transport) return transport.slice(0, 360);
  if (page.coverage.unreadNotices) return 'Källan lämnade olästa original. Inläsningen är pausad för ett senare återförsök.';
  return undefined;
}

/** A user-started, sequential queue. Stopping lets the current page finish. */
export async function runBiBatch(context: BiBatchContext, io: {
  pages: () => readonly BiSourcePage[];
  read: (job: BiLoadJob) => Promise<BiReadResult>;
  shouldStop: () => boolean;
  onProgress: (state: BiBulkState) => void;
  now?: () => number;
}): Promise<BiBulkState> {
  const snapshot = (status: BiBulkState['status'], message?: string, retryAt?: number): BiBulkState => ({
    status, mode: context.mode, year: context.year, completedPages: context.completedPages,
    examinedNotices: [...biInspectedIds(io.pages())].filter(id => !context.baseline.has(id)).length, message, retryAt,
  });
  const stopped = () => snapshot('stopped', 'Inläsningen stoppades. Redan inlästa avtal, källbelägg och dokumentlänkar finns kvar.');
  const pause = (message: string, page?: BiSourcePage) => {
    const now = io.now?.() ?? Date.now();
    const observed = page ? Math.max(Date.parse(page.fetchedAt) || 0, ...page.sources.map(source => Date.parse(source.lastAttemptAt || source.fetchedAt || '') || 0)) : now;
    // A cached historical 429 must not restart a fresh one-minute wait on every visit.
    const retryAt = Math.min(now, observed || now) + 60_000;
    return snapshot('paused', message + (retryAt > now ? ' Portalen tillåter nästa försök efter den angivna tiden.' : 'Fortsätt för att försöka läsa återstående original.'), retryAt);
  };
  io.onProgress(snapshot('running'));
  while (context.completedPages < context.maxPages) {
    if (io.shouldStop()) return stopped();
    const candidate = context.restoreJobs ? context.restoreJobs[context.completedPages]
      : nextBiLoadJob(io.pages(), { currentYear: context.currentYear, year: context.year, attempted: context.attempted });
    const job = candidate ? { ...candidate, refresh: candidate.refresh || context.retryJobKey === biLoadJobKey(candidate) } : undefined;
    if (!job) {
      const gaps = io.pages().some(page => (!context.year || page.coverage.year === context.year) && biPageNeedsRetry(page));
      return snapshot('complete', gaps ? 'Omgången är klar. Kvarvarande läsfel och ofullständiga sökningar visas i källtäckningen och kan försöka läsas i en ny omgång.'
        : 'Alla sidor som kan hämtas i det valda urvalet har behandlats. Se källtäckningen för underlagets omfattning.');
    }
    let result: BiReadResult;
    try { result = await io.read(job); }
    catch (error) { result = { ok: false, message: error instanceof Error ? error.message : 'Källan kunde inte läsas.' }; }
    if (result?.ok) {
      // The reader commits the page before resolving, including partially read pages.
      const reason = biPauseReason(result.data);
      if (!reason) { context.attempted.add(biLoadJobKey(job)); context.completedPages++; context.retryJobKey = undefined; }
      else context.retryJobKey = biLoadJobKey(job);
      if (io.shouldStop()) return stopped();
      if (reason) return pause(reason, result.data);
      io.onProgress(snapshot('running'));
    } else {
      context.retryJobKey = biLoadJobKey(job);
      if (io.shouldStop() || result === null) return stopped();
      return pause(result.message);
    }
  }
  return snapshot('complete', context.restoreJobs ? 'Det tidigare valda underlaget har lästs in. Starta en större inläsning för att hämta fler sidor.'
    : 'Omgången är klar. Välj en ny omgång för att fortsätta med återstående sidor eller olästa original i källunderlaget.');
}
