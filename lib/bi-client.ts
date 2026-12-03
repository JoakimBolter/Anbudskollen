'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BiSourcePage, BiSourceCoverage } from './data/bi-api-types';
import type { BiContract } from './data/bi-types';
import type { IntegrationState } from './data/integration-types';
import { BI_LOAD_FIRST_YEAR, BI_LOAD_PAGE_SIZE, normalizeBiSavedPages } from './bi-load-plan';
import { createBiBatch, runBiBatch, type BiBatchContext, type BiBulkMode, type BiBulkState, type BiReadResult } from './bi-batch';

export const BI_PAGE_SIZE = BI_LOAD_PAGE_SIZE;
export const BI_FIRST_YEAR = BI_LOAD_FIRST_YEAR;
type Job = { source: 'ted' | 'avropa'; year?: number; page?: number };
const jobKey = (job: Job) => job.source === 'ted' ? `ted:${job.year}:${job.page || 1}` : 'avropa';
const storageKey = 'anbudskollen-bi-pages-v1';
const idleBulk: BiBulkState = { status: 'idle', mode: 200, completedPages: 0, examinedNotices: 0 };
const currentYear = () => Number(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric' }).format(new Date()));

/** Restore every previously requested source page; history visibility is separate. */
function initialJobs(): Job[] {
  const year = currentYear();
  let saved: Record<string, number> = {};
  try { saved = normalizeBiSavedPages(JSON.parse(localStorage.getItem(storageKey) || '{}'), year); } catch { /* Optional browser preferences. */ }
  const jobs: Job[] = [{ source: 'avropa' }];
  const mostPages = Math.max(1, ...Object.values(saved));
  for (let page = 1; page <= mostPages; page++) for (let y = year; y >= BI_FIRST_YEAR; y--) {
    if (page <= (saved[String(y)] || 1)) jobs.push({ source: 'ted', year: y, page });
  }
  return jobs;
}
function rememberPage(year: number, page: number) {
  try {
    const stored = normalizeBiSavedPages(JSON.parse(localStorage.getItem(storageKey) || '{}'), currentYear());
    stored[String(year)] = Math.max(stored[String(year)] || 1, page);
    localStorage.setItem(storageKey, JSON.stringify(stored));
  } catch { /* A missing browser store does not prevent live reading. */ }
}

export function useBiPlanningData(refreshToken = 0) {
  const [pages, setPages] = useState<Record<string, BiSourcePage>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [active, setActive] = useState<string[]>([]);
  const [progress, setProgress] = useState({ completed: 0, totalJobs: 1 });
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [bulk, setBulk] = useState<BiBulkState>(idleBulk);
  const controller = useRef<AbortController | null>(null);
  const currentPages = useRef<Record<string, BiSourcePage>>({});
  const generation = useRef(0);
  const busy = useRef(false);
  const stopRequested = useRef(false);
  const batch = useRef<BiBatchContext | null>(null);
  const bulkState = useRef<BiBulkState>(idleBulk);
  const initialized = useRef(false);
  const previousRefresh = useRef({ token: refreshToken, revision: 0 });
  const updateBulk = useCallback((state: BiBulkState) => { bulkState.current = state; setBulk(state); }, []);

  const run = useCallback(async (job: Job, signal: AbortSignal, refresh: boolean, version: number): Promise<BiReadResult> => {
    const key = jobKey(job);
    if (signal.aborted || version !== generation.current) return null;
    setActive([key]);
    setErrors(old => { const next = { ...old }; delete next[key]; return next; });
    try {
      const params = new URLSearchParams({ source: job.source });
      if (job.year) params.set('year', String(job.year));
      if (job.source === 'ted') { params.set('page', String(job.page || 1)); params.set('limit', String(BI_PAGE_SIZE)); }
      if (refresh) params.set('refresh', '1');
      const response = await fetch('/api/bi-planering?' + params, { signal });
      const data = await response.json() as BiSourcePage & { error?: string };
      if (!response.ok || !Array.isArray(data.contracts) || !Array.isArray(data.sources) || !data.coverage) throw new Error(data.error || 'Avtalsunderlaget kunde inte läsas.');
      if (signal.aborted || version !== generation.current) return null;
      // Commit queue state before choosing the next page. Failed refreshes never clear it.
      currentPages.current = { ...currentPages.current, [key]: data };
      setPages(currentPages.current);
      if (job.source === 'ted' && job.year && data.sources.some(source => source.status === 'ok' || source.status === 'partial')) rememberPage(job.year, job.page || 1);
      return { ok: true, data };
    } catch (error) {
      if (signal.aborted || version !== generation.current) return null;
      const message = error instanceof Error ? error.message : 'Källan kunde inte hämtas.';
      setErrors(old => ({ ...old, [key]: message }));
      return { ok: false, message };
    } finally {
      if (version === generation.current) {
        setActive([]);
        setProgress(old => ({ ...old, completed: old.completed + 1 }));
      }
    }
  }, []);

  const executeBatch = useCallback(async (context: BiBatchContext) => {
    if (busy.current) return;
    busy.current = true; stopRequested.current = false; setLoading(true);
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    const version = ++generation.current;
    setProgress({ completed: 0, totalJobs: 0 });
    try {
      const state = await runBiBatch(context, {
        pages: () => Object.values(currentPages.current),
        read: job => { setProgress(old => ({ ...old, totalJobs: old.totalJobs + 1 })); return run(job, abort.signal, job.refresh, version); },
        shouldStop: () => stopRequested.current || abort.signal.aborted || version !== generation.current,
        onProgress: state => { if (version === generation.current) updateBulk(state); },
      });
      if (version === generation.current) updateBulk(state);
    } finally {
      if (version === generation.current) { busy.current = false; setLoading(false); }
    }
  }, [run, updateBulk]);

  useEffect(() => {
    const forceRefresh = initialized.current && (previousRefresh.current.token !== refreshToken || previousRefresh.current.revision !== revision);
    initialized.current = true; previousRefresh.current = { token: refreshToken, revision };
    const cleanup = () => { controller.current?.abort(); generation.current++; busy.current = false; };
    if (forceRefresh && bulkState.current.retryAt && Date.now() < bulkState.current.retryAt) {
      updateBulk({ ...bulkState.current, message: 'Inläsningen är fortfarande pausad. Avtal och dokumentlänkar ligger kvar; fortsätt efter den angivna tiden.' });
      return cleanup;
    }
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    const version = ++generation.current;
    busy.current = true; stopRequested.current = false; batch.current = null;
    setLoading(true); setActive([]); setErrors({}); updateBulk(idleBulk);
    const jobs = initialJobs();
    setProgress({ completed: 0, totalJobs: jobs.length });
    void (async () => {
      try {
        // Avropa is independent of TED transport limits. Restore TED pages with
        // the same stoppable, resumable queue as an explicit larger read.
        await run({ source: 'avropa' }, abort.signal, forceRefresh, version);
        if (abort.signal.aborted || version !== generation.current) return;
        const context = createBiBatch('all', currentYear(), Object.values(currentPages.current));
        context.restoreJobs = jobs.filter(job => job.source === 'ted').map(job => ({ source: 'ted', year: job.year!, page: job.page!, refresh: forceRefresh }));
        context.maxPages = context.restoreJobs.length;
        batch.current = context;
        busy.current = false;
        await executeBatch(context);
      } finally {
        if (version === generation.current) { busy.current = false; setLoading(false); }
      }
    })();
    return cleanup;
  }, [refreshToken, revision, run, updateBulk, executeBatch]);

  const startBulk = useCallback((mode: BiBulkMode, year?: number) => {
    if (busy.current || bulkState.current.retryAt && Date.now() < bulkState.current.retryAt) return;
    const context = createBiBatch(mode, currentYear(), Object.values(currentPages.current), year);
    batch.current = context;
    void executeBatch(context);
  }, [executeBatch]);
  const stopBulk = useCallback(() => {
    if (bulkState.current.status !== 'running') return;
    stopRequested.current = true;
    updateBulk({ ...bulkState.current, message: 'Stoppar efter den pågående sidan. Redan inläst underlag behålls.' });
  }, [updateBulk]);
  const resumeBulk = useCallback(() => {
    if (busy.current || !batch.current || !['paused', 'stopped'].includes(bulkState.current.status)) return;
    if (bulkState.current.retryAt && Date.now() < bulkState.current.retryAt) return;
    void executeBatch(batch.current);
  }, [executeBatch]);

  const combined = useMemo(() => {
    const records = new Map<string, BiContract>();
    const states = new Map<string, IntegrationState>();
    const warnings = new Set<string>();
    const coverage: BiSourceCoverage[] = [];
    for (const page of Object.values(pages)) {
      coverage.push(page.coverage);
      page.contracts.forEach(contract => {
        const old = records.get(contract.id);
        if (!old || contract.fetchedAt > old.fetchedAt) records.set(contract.id, contract);
      });
      page.sources.forEach(source => states.set(source.id, source));
      page.warnings.forEach(warning => warnings.add(warning));
    }
    return { contracts: [...records.values()], sources: [...states.values()], warnings: [...warnings], coverage };
  }, [pages]);
  const messages = Object.values(errors);
  return { ...combined, loading, completed: progress.completed, totalJobs: progress.totalJobs,
    error: messages.slice(0, 3).join(' ') + (messages.length > 3 ? ` Ytterligare ${messages.length - 3} källsidor kunde inte uppdateras.` : ''), errors,
    active, bulk, startBulk, stopBulk, resumeBulk,
    loadMore: (year: number) => startBulk(200, year), refresh: () => {
      if (!busy.current && !(bulkState.current.retryAt && Date.now() < bulkState.current.retryAt)) setRevision(old => old + 1);
    } };
}
