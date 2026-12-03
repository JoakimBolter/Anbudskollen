'use client';

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { ArrowDownToLine, ArrowRight, BarChart3, Building2, CalendarDays, Check, ChevronLeft, ChevronRight, CircleAlert, Clock3, Database, ExternalLink, Flag, History, Info, ListFilter, LoaderCircle, RotateCcw, Search, Settings2, Square, StickyNote, Trash2, X } from 'lucide-react';
import { useBiPlanningData } from '@/lib/bi-client';
import { biHistorySignature, dismissBiHistory, readBiHistoryDismissals } from '@/lib/bi-history';
import { biViewQuarterBins as quarterBins, filterBiViewRows, hasInvalidBiValueRange, matchesBiViewDrill as matchesDrill, normalizeBiViewOptions as safeOptions, type BiViewDrill as Drill } from '@/lib/bi-view';
import { BI_AREAS, DEFAULT_BI_OPTIONS, addCalendarMonths, biAnchorDate, buildBiPlanning, exportBiPlanningRows, summarizeBiPlanning } from '@/lib/data/bi-planning';
import type { BiAnchor, BiAreaId, BiContract, BiPlanRow, BiPlanningFilters, BiPlanningOptions, BiUrgency, BiValueScope } from '@/lib/data/bi-types';
import type { BiSourceCoverage } from '@/lib/data/bi-api-types';
import { date, exportCsv, money, number, safeUrl } from '@/lib/format';
import { Empty, LabelSelect, Modal, Tag } from './app-ui';
import ProcurementDocuments from './procurement-documents';
import './bi-planning.css';

type Props = {
  refreshToken?: number;
  onSupplier: (name: string, id: string) => void;
  onBuyer: (name: string, id: string) => void;
  onBuyerOpportunities: (name: string, id: string) => void;
  onSources: () => void;
};
type View = 'overview' | 'timeline' | 'missing';
type Priority = 'none' | 'high' | 'watch' | 'no-go';
type Decision = { priority: Priority; note: string; updatedAt?: string };
type Decisions = Record<string, Decision>;
const EMPTY_DECISION: Decision = { priority: 'none', note: '' };
const DECISIONS_KEY = 'anbudskollen-bi-decisions-v1';
const OPTIONS_KEY = 'anbudskollen-bi-options-v1';
const HISTORY_KEY = 'anbudskollen-bi-history-dismissed-v1';
const PAGE_SIZE = 15;
const HISTORY_PAGE_SIZE = 10;
const PRIORITIES: [Priority, string][] = [['none', 'Ej bedömd'], ['high', 'Prioritera'], ['watch', 'Bevaka'], ['no-go', 'Avstå']];
const VALUE_SCOPES: Record<BiValueScope, string> = { contract: 'Kontraktsvärde', 'framework-ceiling': 'Ramavtalets tak', estimated: 'Uppskattat historiskt värde', unknown: 'Omfattning ej angiven' };
const URGENCIES: Record<BiUrgency, { text: string; tone: string }> = {
  'missing-date': { text: 'Kan inte tidsplaneras', tone: 'neutral' },
  expired: { text: 'Angivet slutdatum passerat', tone: 'neutral' },
  'procurement-window-passed': { text: 'Startfönster passerat', tone: 'amber' },
  'procurement-window-open': { text: 'Startfönster nu', tone: 'green' },
  upcoming: { text: 'Kommande startfönster', tone: 'blue' },
  'outside-horizon': { text: 'Utanför perioden', tone: 'neutral' },
};

const areaLabel = (id: BiAreaId) => BI_AREAS.find(area => area.id === id)?.label || id;
const isUrgent = (row: BiPlanRow) => row.urgency === 'procurement-window-open' || row.urgency === 'procurement-window-passed';
const sourceLabel = (contract: BiContract) => contract.sourceLabel || (contract.source === 'ted' ? 'TED' : contract.source === 'avropa' ? 'Avropa' : contract.source);
const numericValue = (input: string) => input.trim() && Number.isFinite(Number(input.replace(',', '.'))) ? Number(input.replace(',', '.')) * 1_000_000 : undefined;
const dateRange = (early: string | null, latest: string | null) => early ? latest && latest !== early ? `${date(early)} – ${date(latest)}` : date(early) : 'Kan inte beräknas';
const shortDate = (input: string | null) => input ? date(input) : 'Saknas';

function durationLabel(contract: BiContract) {
  if (contract.duration) return `${contract.duration.amount} ${contract.duration.unit === 'months' ? 'månader' : contract.duration.unit === 'years' ? 'år' : 'dagar'}${contract.duration.includesOptions ? ' (inklusive optioner)' : ''}`;
  if (contract.startAt && contract.endAt) {
    const days = (Date.parse(contract.endAt) - Date.parse(contract.startAt)) / 86_400_000;
    if (Number.isFinite(days) && days > 0) return `Cirka ${new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1 }).format(days / 365.2425)} år (beräknat från datumen)`;
  }
  return 'Ej angiven';
}

const EVIDENCE_LABELS: Record<string, string> = {
  endAt: 'Avtalsslut', startAt: 'Avtalsstart', maxEndAt: 'Förlängning', duration: 'Avtalslängd', value: 'Värde', signedAt: 'Undertecknat', awardedAt: 'Tilldelning',
  publishedAt: 'Publicering', durationDefinition: 'Avtalslängdens omfattning', kind: 'Avtalstyp', classification: 'IT-klassificering', suppliers: 'Leverantörer', buyer: 'Köpare',
  contractId: 'Kontraktsidentitet', sourceUpdatedAt: 'Källans uppdatering', frameworkId: 'Gemensam ramavtalsidentitet', lotId: 'Delområde', renewalText: 'Förlängningsvillkor',
  durationOther: 'Övrig uppgift om avtalsperioden',
};

function subscribeToStorage(notify: () => void) {
  const onStorage = (event: StorageEvent) => { if (!event.key || [DECISIONS_KEY, OPTIONS_KEY, HISTORY_KEY].includes(event.key)) notify(); };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}
function useLocalSnapshot(key: string) {
  return useSyncExternalStore(subscribeToStorage, () => {
    try { return localStorage.getItem(key) || ''; } catch { return ''; }
  }, () => '');
}

function readDecisions(stored: string): Decisions {
  try {
    const raw: unknown = JSON.parse(stored || '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const clean: Decisions = {};
    for (const [id, value] of Object.entries(raw)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const item = value as Partial<Decision>;
      if (!PRIORITIES.some(([priority]) => priority === item.priority)) continue;
      clean[id] = { priority: item.priority!, note: typeof item.note === 'string' ? item.note.slice(0, 10_000) : '', updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined };
    }
    return clean;
  } catch { return {}; }
}

function coverageYears(coverage: BiSourceCoverage[]) {
  const map = new Map<number, BiSourceCoverage[]>();
  coverage.filter(item => item.source === 'ted' && item.year).forEach(item => map.set(item.year!, [...(map.get(item.year!) || []), item]));
  return [...map.entries()].sort(([a], [b]) => b - a).map(([year, pages]) => {
    const last = [...pages].sort((a, b) => (b.page || 1) - (a.page || 1))[0];
    const inspected = new Set(pages.flatMap(page => page.inspectedNoticeIds || []));
    const failed = new Set(pages.flatMap(page => page.failedNoticeIds || []).filter(id => !inspected.has(id)));
    const unread = new Set(pages.flatMap(page => page.unreadNoticeIds || []).filter(id => !inspected.has(id) && !failed.has(id)));
    return { year, pages: pages.length,
      inspected: inspected.size + pages.filter(page => !Array.isArray(page.inspectedNoticeIds)).reduce((sum, page) => sum + (page.inspectedNotices || 0), 0),
      inspectedExact: pages.every(page => Array.isArray(page.inspectedNoticeIds)), totalIsExact: pages.every(page => page.totalIsExact === true),
      total: Math.max(...pages.map(page => page.totalNotices || 0)),
      failed: failed.size + pages.filter(page => !Array.isArray(page.failedNoticeIds)).reduce((sum, page) => sum + (page.failedNotices || 0), 0),
      unsupported: pages.reduce((sum, page) => sum + (page.unsupportedNotices || 0), 0),
      unread: unread.size + pages.filter(page => !Array.isArray(page.unreadNoticeIds)).reduce((sum, page) => sum + (page.unreadNotices || 0), 0),
      omitted: pages.reduce((sum, page) => sum + (page.omittedContracts || 0), 0), hasMore: last.hasMore };
  });
}

function TimelineMark({ row, start, end }: { row: BiPlanRow; start: string; end: string }) {
  const first = Date.parse(start), last = Date.parse(end);
  const position = (value: string) => Math.max(0, Math.min(100, (Date.parse(value) - first) / (last - first) * 100));
  const interval = (early: string | null, latest: string | null): CSSProperties | undefined => {
    if (!early || !latest || latest < start || early >= end) return undefined;
    const left = position(early), right = position(latest);
    return { left: `${left}%`, width: `max(6px, ${right - left}%)` };
  };
  const procurement = interval(row.procurementStartEarly, row.procurementStartLatest);
  const transition = row.transitionMaxMonths > 0 ? interval(row.transitionStartEarly, row.transitionStartLatest) : undefined;
  const expiry = row.contractEnd && row.contractEnd >= start && row.contractEnd < end ? position(row.contractEnd) : null;
  return <div className="bi-timeline-track" role="img" aria-label={`Upphandlingsstart ${dateRange(row.procurementStartEarly, row.procurementStartLatest)}. Överföringsstart ${dateRange(row.transitionStartEarly, row.transitionStartLatest)}. Avtalsslut ${shortDate(row.contractEnd)}.`}>
    <span className="bi-track-line" />
    {procurement && <span className="bi-timeline-mark procurement" style={procurement} title={`Planerat startfönster för upphandling: ${dateRange(row.procurementStartEarly, row.procurementStartLatest)}`} />}
    {transition && <span className="bi-timeline-mark transition" style={transition} title={`Planerat startfönster för överföring: ${dateRange(row.transitionStartEarly, row.transitionStartLatest)}`} />}
    {expiry !== null && <span className="bi-timeline-expiry" style={{ left: `${expiry}%` }} title={`Avtalsslut: ${date(row.contractEnd)}`} />}
    {row.procurementStartEarly && row.procurementStartEarly < start && <span className="bi-timeline-overflow before" title="Startfönstret börjar före visningsperioden">‹</span>}
    {row.contractEnd && row.contractEnd >= end && <span className="bi-timeline-overflow after" title="Avtalsslutet ligger efter visningsperioden">›</span>}
  </div>;
}

export default function BIPlanning({ refreshToken = 0, onSupplier, onBuyer, onBuyerOpportunities, onSources }: Props) {
  const data = useBiPlanningData(refreshToken);
  const storedOptions = useLocalSnapshot(OPTIONS_KEY), storedDecisions = useLocalSnapshot(DECISIONS_KEY), storedHistoryDismissals = useLocalSnapshot(HISTORY_KEY);
  const [localOptions, setOptions] = useState<BiPlanningOptions | null>(null);
  const options = useMemo(() => {
    if (localOptions) return localOptions;
    try { return safeOptions(JSON.parse(storedOptions || '{}')); } catch { return { ...DEFAULT_BI_OPTIONS }; }
  }, [localOptions, storedOptions]);
  const [view, setView] = useState<View>('overview');
  const [query, setQuery] = useState(''), [source, setSource] = useState('all');
  const [areas, setAreas] = useState<BiAreaId[]>([]), [year, setYear] = useState('');
  const [anchor, setAnchor] = useState<BiAnchor>('procurementStart');
  const [minimum, setMinimum] = useState(''), [maximum, setMaximum] = useState(''), [includeUnknown, setIncludeUnknown] = useState(true);
  const [drill, setDrill] = useState<Drill>({}), [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState(1), [sort, setSort] = useState('start');
  const [localDecisions, setDecisions] = useState<Decisions | null>(null), [storageError, setStorageError] = useState(false), [optionsStorageError, setOptionsStorageError] = useState(false);
  const [batchSize, setBatchSize] = useState<200 | 500 | 'all'>(200);
  const [historyOpen, setHistoryOpen] = useState(false), [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE_SIZE);
  const [localHistoryDismissals, setHistoryDismissals] = useState<string[] | null>(null), [historyStorageError, setHistoryStorageError] = useState(false);
  const [historyNotice, setHistoryNotice] = useState('');
  const [, recheckRetryTime] = useState(0);
  const retryAt = data.bulk.retryAt;
  const retryBlocked = Boolean(retryAt && retryAt > Date.now());
  useEffect(() => {
    if (!retryAt || retryAt <= Date.now()) return;
    const timer = setTimeout(() => recheckRetryTime(value => value + 1), retryAt - Date.now() + 25);
    return () => clearTimeout(timer);
  }, [retryAt]);
  const decisions = useMemo(() => localDecisions || readDecisions(storedDecisions), [localDecisions, storedDecisions]);
  const recordsRef = useRef<HTMLElement>(null);
  const coverageRef = useRef<HTMLElement>(null);
  const model = useMemo(() => buildBiPlanning(data.contracts, options), [data.contracts, options]);
  const minValue = numericValue(minimum), maxValue = numericValue(maximum);
  const invalidRange = hasInvalidBiValueRange({ minValue, maxValue });
  const filters: BiPlanningFilters = useMemo(() => ({ query, source: source === 'all' ? undefined : source, areas, anchor, year: year || undefined,
    minValue, maxValue, currency: 'SEK', includeUnknownValues: includeUnknown }), [query, source, areas, anchor, year, minValue, maxValue, includeUnknown]);
  const availableRows = useMemo(() => filterBiViewRows(model.horizonRows, filters), [model.horizonRows, filters]);
  const missingRows = useMemo(() => filterBiViewRows(model.missingDates, { ...filters, year: undefined }), [model.missingDates, filters]);
  const rows = useMemo(() => (view === 'missing' ? missingRows : availableRows).filter(row => matchesDrill(row, drill, anchor, model.today, model.horizonEnd)), [view, missingRows, availableRows, drill, anchor, model.today, model.horizonEnd]);
  const summary = useMemo(() => summarizeBiPlanning(rows, anchor, { start: model.today, endExclusive: model.horizonEnd }), [rows, anchor, model.today, model.horizonEnd]);
  const quarters = useMemo(() => quarterBins(rows, anchor, model.today, model.horizonEnd), [rows, anchor, model.today, model.horizonEnd]);
  const sortedRows = useMemo(() => [...rows].sort((a, b) => {
    if (sort === 'priority') {
      const rank: Record<Priority, number> = { high: 0, watch: 1, none: 2, 'no-go': 3 };
      const order = rank[decisions[a.id]?.priority || 'none'] - rank[decisions[b.id]?.priority || 'none'];
      if (order) return order;
    }
    if (sort === 'value') {
      const aValue = a.contract.currency === 'SEK' ? a.contract.value ?? -1 : -1;
      const bValue = b.contract.currency === 'SEK' ? b.contract.value ?? -1 : -1;
      if (aValue !== bValue) return bValue - aValue;
    }
    const aDate = sort === 'end' ? a.contractEnd : a.procurementStartEarly;
    const bDate = sort === 'end' ? b.contractEnd : b.procurementStartEarly;
    return (aDate || '9999').localeCompare(bDate || '9999') || a.contract.title.localeCompare(b.contract.title, 'sv');
  }), [rows, sort, decisions]);
  const safePage = Math.min(page, Math.max(1, Math.ceil(sortedRows.length / PAGE_SIZE)));
  const shown = sortedRows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);
  const selected = model.rows.find(row => row.id === selectedId);
  const sources = [...new Map(data.contracts.map(contract => [contract.source, sourceLabel(contract)])).entries()];
  const allYears = [...new Set(model.horizonRows.map(row => biAnchorDate(row, anchor)?.slice(0, 4)).filter((value): value is string => Boolean(value)))].sort();
  const windowYears = Array.from({ length: Number(model.horizonEnd.slice(0, 4)) - Number(model.today.slice(0, 4)) + 1 }, (_, index) => Number(model.today.slice(0, 4)) + index);
  const loadedYears = coverageYears(data.coverage);
  const allWarnings = [...new Set([...data.warnings, ...model.warnings])];
  const historyDismissals = useMemo(() => localHistoryDismissals ?? readBiHistoryDismissals(storedHistoryDismissals), [localHistoryDismissals, storedHistoryDismissals]);
  const dismissedHistory = useMemo(() => new Set(historyDismissals), [historyDismissals]);
  const historyEntries = useMemo(() => data.sources.map(state => ({ state, timestamp: Date.parse(state.lastAttemptAt || state.fetchedAt || '') || 0 }))
    .sort((a, b) => b.timestamp - a.timestamp || a.state.label.localeCompare(b.state.label, 'sv')), [data.sources]);
  const visibleHistory = historyEntries.filter(entry => !dismissedHistory.has(biHistorySignature(entry.state)));
  const sourceIssueCount = data.sources.filter(state => state.status === 'error' || state.stale).length;
  const urgent = rows.filter(isUrgent).length;
  const hasDrill = Object.keys(drill).length > 0;
  const pendingFirstRead = data.loading && !data.contracts.length;
  const fetchedAt = data.contracts.map(contract => contract.fetchedAt).sort().at(-1);
  const areaMax = Math.max(1, ...summary.crosstab.map(cell => cell.count));
  const anchorText = anchor === 'procurementStart' ? 'Upphandlingsstart, tidigast' : 'Avtalsslut';

  function commitOptions(next: BiPlanningOptions) {
    const clean = safeOptions(next);
    setOptions(clean);
    try { localStorage.setItem(OPTIONS_KEY, JSON.stringify(clean)); setOptionsStorageError(false); }
    catch { setOptionsStorageError(true); }
  }
  function updateOptions(key: keyof BiPlanningOptions, value: string) {
    const input = Number(value);
    if (!Number.isFinite(input)) return;
    const next = { ...options, [key]: Math.max(0, Math.min(60, Math.round(input))) };
    if (key === 'operationsTransitionMinMonths') next.operationsTransitionMaxMonths = Math.max(next.operationsTransitionMinMonths!, next.operationsTransitionMaxMonths ?? 12);
    if (key === 'operationsTransitionMaxMonths') next.operationsTransitionMinMonths = Math.min(next.operationsTransitionMaxMonths!, next.operationsTransitionMinMonths ?? 6);
    commitOptions(next);
  }
  function updateDecision(id: string, patch: Partial<Decision>) {
    const next = { ...decisions, [id]: { ...(decisions[id] || EMPTY_DECISION), ...patch, updatedAt: new Date().toISOString() } };
    setDecisions(next);
    try { localStorage.setItem(DECISIONS_KEY, JSON.stringify(next)); setStorageError(false); }
    catch { setStorageError(true); }
  }
  function openDrill(next: Drill, scroll = false) {
    setDrill(next); setPage(1);
    if (scroll) setTimeout(() => recordsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 40);
  }
  function openMissing() { setView('missing'); setYear(''); setDrill({}); setPage(1); }
  function clearFilters() {
    setQuery(''); setSource('all'); setAreas([]); setYear(''); setMinimum(''); setMaximum(''); setIncludeUnknown(true); setDrill({}); setPage(1);
  }
  function changeHistoryDismissals(dismissals: string[]) {
    setHistoryDismissals(dismissals); setHistoryLimit(HISTORY_PAGE_SIZE);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(dismissals)); setHistoryStorageError(false); }
    catch { setHistoryStorageError(true); }
  }
  function clearHistory() {
    changeHistoryDismissals(dismissBiHistory(data.sources, historyDismissals));
    setHistoryOpen(false);
    setHistoryNotice('Visningshistoriken har rensats. Avtal, källbelägg och dokumentlänkar finns kvar.');
  }
  function restoreHistory() {
    changeHistoryDismissals([]); setHistoryOpen(true);
    setHistoryNotice('Tidigare källstatus visas igen.');
  }
  function exportRows() {
    const exported = exportBiPlanningRows(sortedRows, anchor).map((row, index) => ({ ...row,
      'Prioritering (lokalt)': PRIORITIES.find(([value]) => value === decisions[sortedRows[index].id]?.priority)?.[1] || 'Ej bedömd',
      'Anteckning (lokalt)': decisions[sortedRows[index].id]?.note || '',
    }));
    if (!exported.length) return;
    const headers = Object.keys(exported[0]);
    exportCsv(`BI-planering-${model.today}.csv`, headers, exported.map(row => headers.map(header => row[header as keyof typeof row])));
  }

  return <div className="bi-planning">
    <div className="bi-context-strip">
      <span><CalendarDays size={17} />{date(model.today)} – {date(model.horizonEnd)}<b>36 månader</b></span>
      <div><button className="button secondary small" onClick={data.refresh} disabled={data.loading || retryBlocked}><RotateCcw size={15} />Uppdatera</button><button className="button secondary small" onClick={exportRows} disabled={!rows.length || invalidRange}><ArrowDownToLine size={15} />Exportera urval</button></div>
    </div>

    <section className="bi-controls panel" aria-label="Filter och planeringsantaganden">
      <div className="bi-search-row"><Search size={20} /><label className="sr-only" htmlFor="bi-search">Sök köpare, leverantör eller avtal</label><input id="bi-search" type="search" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} placeholder="Sök köpare, leverantör eller avtal" /><button className="text-button" onClick={clearFilters}>Rensa filter</button></div>
      <div className="bi-filter-grid">
        <LabelSelect label="Källa" value={source} onChange={value => { setSource(value); setPage(1); }} options={[["all", "Alla inlästa källor"], ...sources]} />
        <LabelSelect label="Gruppera tid efter" value={anchor} onChange={value => { setAnchor(value as BiAnchor); setYear(''); setDrill({}); setPage(1); }} options={[["procurementStart", "Upphandlingsstart (tidigast)"], ["contractEnd", "Avtalsslut"]]} />
        <label className="field-label"><span>År</span><select value={year} disabled={view === 'missing'} onChange={event => { setYear(event.target.value); setDrill({}); setPage(1); }}><option value="">Hela planeringsperioden</option>{allYears.map(value => <option value={value} key={value}>{value}</option>)}</select></label>
        <label className="field-label"><span>Min. historiskt värde, mn kr</span><input type="number" min="0" step="0.1" inputMode="decimal" value={minimum} onChange={event => { setMinimum(event.target.value); setPage(1); }} placeholder="Inget minimum" /></label>
        <label className="field-label"><span>Max. historiskt värde, mn kr</span><input type="number" min="0" step="0.1" inputMode="decimal" value={maximum} onChange={event => { setMaximum(event.target.value); setPage(1); }} placeholder="Inget maximum" /></label>
      </div>
      <div className="bi-control-bottom"><details className="bi-area-picker"><summary><ListFilter size={16} />Kompetensområden <b>{areas.length ? `${areas.length} valda` : 'Alla områden'}</b></summary><fieldset><legend>Matcha minst ett valt område</legend>{BI_AREAS.map(area => <label key={area.id}><input type="checkbox" checked={areas.includes(area.id)} onChange={event => { setAreas(old => event.target.checked ? [...old, area.id] : old.filter(value => value !== area.id)); setPage(1); }} /><span>{area.label}</span></label>)}<button className="text-button" onClick={() => setAreas([])}>Välj alla områden</button></fieldset></details>
        <label className="bi-check"><input type="checkbox" checked={includeUnknown} onChange={event => { setIncludeUnknown(event.target.checked); setPage(1); }} />Ta med poster utan känt värde</label>
        <span className="bi-help">Beloppsfilter gäller SEK. Värden avser historiska avtal eller angivna tak.</span>
      </div>
      {invalidRange && <p className="bi-validation" role="alert">Ange värden från noll och uppåt, med minimum högst lika med maximum.</p>}
      <details className="bi-assumptions"><summary><Settings2 size={17} /><strong>Planeringsantaganden</strong><span>{model.options.scenario === 'maximum' ? 'Med publicerade förlängningar' : 'Publicerad avtalsperiod'} · upphandling {model.options.procurementLeadMonths} mån · överföring drift {model.options.operationsTransitionMinMonths}–{model.options.operationsTransitionMaxMonths} mån</span></summary>
        <div className="bi-assumption-grid"><LabelSelect label="Avtalsscenario" value={options.scenario || 'published'} onChange={value => commitOptions({ ...options, scenario: value as 'published' | 'maximum' })} options={[["published", "Publicerad avtalsperiod"], ["maximum", "Längsta publicerade förlängning"]]} />
          <label className="field-label"><span>Upphandling, månader</span><input type="number" min="0" max="60" value={options.procurementLeadMonths ?? 12} onChange={event => updateOptions('procurementLeadMonths', event.target.value)} /></label>
          <label className="field-label"><span>Överföring drift, minst mån</span><input type="number" min="0" max="60" value={options.operationsTransitionMinMonths ?? 6} onChange={event => updateOptions('operationsTransitionMinMonths', event.target.value)} /></label>
          <label className="field-label"><span>Överföring drift, högst mån</span><input type="number" min="0" max="60" value={options.operationsTransitionMaxMonths ?? 12} onChange={event => updateOptions('operationsTransitionMaxMonths', event.target.value)} /></label>
          <label className="field-label"><span>Överföring övrigt, månader</span><input type="number" min="0" max="60" value={options.otherTransitionMonths ?? 0} onChange={event => updateOptions('otherTransitionMonths', event.target.value)} /></label>
        </div><div className="bi-assumption-note"><p>Upphandlingsstart beräknas bakåt från avtalsslut, efter avdrag för överföring och upphandlingstid. Fönstret är ett planeringsscenario. En förlängningsoption innebär inte att den har utnyttjats. Antagandena sparas i den här webbläsaren.</p><button className="text-button" onClick={() => commitOptions({ ...DEFAULT_BI_OPTIONS })}>Återställ antaganden</button></div>
      </details>
      {optionsStorageError && <p className="bi-validation" role="status">Antagandena kunde inte sparas i webbläsaren. De gäller tills du lämnar vyn.</p>}
    </section>

    {data.loading && <div className="bi-load-progress" role="status"><LoaderCircle size={17} className="bi-spin" /><span>Hämtar avtalsunderlag · {Math.min(data.completed, data.totalJobs)} av {data.totalJobs || '…'} källanrop klara</span><progress max={Math.max(1, data.totalJobs)} value={data.completed} aria-label="Hämtning av avtalsunderlag" /></div>}
    {data.error && <div className="bi-alert" role="alert"><CircleAlert size={18} /><div><strong>Delar av underlaget kunde inte hämtas.</strong><p>{data.error}</p><button className="text-button" onClick={data.refresh} disabled={data.loading || retryBlocked}>Försök hämta igen</button></div></div>}

    {!!data.contracts.length && <div className="bi-upfront-coverage"><Database size={17} /><span><strong>Inläst källurval.</strong> {loadedYears.length ? `TED: ${number(loadedYears.reduce((sum, item) => sum + item.inspected, 0))} lästa original av ${number(loadedYears.reduce((sum, item) => sum + item.total, 0))} rapporterade sökträffar för hämtade år${loadedYears.some(item => !item.totalIsExact) ? ' (söktotalen är ofullständig)' : ''}. ` : 'TED läses in separat. '}{number(data.contracts.filter(contract => contract.source === 'avropa').length)} leverantörsavtal från Avropa.</span><button className="text-button" onClick={() => coverageRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Källtäckning / läs fler</button></div>}

    <div className="bi-kpis" aria-label="Sammanfattning av aktuellt urval">
      <div className="bi-kpi"><span>{view === 'missing' ? 'Kan inte tidsplaneras' : 'Planeringsposter i urvalet'}</span><strong>{pendingFirstRead ? '—' : number(rows.length)}</strong><small>Avtal och avtalsrelationer</small></div>
      <button className="bi-kpi actionable" onClick={() => { setView('overview'); openDrill({ ...drill, urgent: true }, true); }} disabled={!urgent}><span>Startfönster nu eller passerat<ChevronRight size={15} /></span><strong>{pendingFirstRead ? '—' : number(urgent)}</strong><small>Framtida avtalsslut, beräknad start</small></button>
      <button className="bi-kpi actionable" onClick={openMissing}><span>Kan inte tidsplaneras<ChevronRight size={15} /></span><strong>{pendingFirstRead ? '—' : number(missingRows.length)}</strong><small>Saknar användbart slutdatum i valt scenario</small></button>
      <div className="bi-kpi"><span>Med känt historiskt värde</span><strong>{pendingFirstRead ? '—' : number(summary.totals.knownValueCount)}<em> / {number(rows.length)}</em></strong><small>Valutor och värdeomfattning hålls isär</small></div>
    </div>

    {!!rows.length && <div className="bi-source-breakdown"><span>Sammansättning i urvalet:</span>{sources.map(([id]) => {
      const count = rows.filter(row => row.contract.source === id).length;
      return count ? <button key={id} onClick={() => { setSource(id); setPage(1); }} aria-label={`Filtrera på ${id === 'avropa' ? 'Avropa leverantörsavtal' : 'TED kontrakt'}`}>{id === 'avropa' ? 'Avropa leverantörsavtal' : id === 'ted' ? 'TED kontrakt' : id}<b> {number(count)}</b></button> : null;
    })}</div>}

    <div className="bi-view-toolbar"><div className="bi-tabs" role="tablist" aria-label="Planeringsvy">{([['overview', 'Översikt', BarChart3], ['timeline', 'Tidslinje', CalendarDays], ['missing', 'Datumluckor', CircleAlert]] as const).map(([id, label, Icon]) => <button key={id} role="tab" aria-selected={view === id} className={view === id ? 'active' : ''} onClick={() => { if (id === 'missing') openMissing(); else { setView(id); setDrill({}); setPage(1); } }}><Icon size={17} />{label}{id === 'missing' && <span>{missingRows.length}</span>}</button>)}</div><span className="bi-help">{anchorText}</span></div>

    {hasDrill && <nav className="bi-breadcrumbs" aria-label="Nedbrytning"><button onClick={() => openDrill({})}>Hela urvalet</button><ChevronRight size={14} />{drill.year && <><button onClick={() => openDrill({ year: drill.year, withinWindow: true })}>{drill.year}</button><ChevronRight size={14} /></>}{drill.area && <span>{areaLabel(drill.area)}</span>}{drill.quarter && <span>{drill.quarter.replace('-Q', ' · kvartal ')}</span>}{drill.bucket && <span>{drill.bucket === 'before' ? 'Före' : 'Efter'} planeringsperioden</span>}{drill.urgent && <span>Startfönster nu eller passerat</span>}<button className="bi-drill-close" onClick={() => openDrill({})} aria-label="Stäng nedbrytning"><X size={16} /></button></nav>}

    {view === 'overview' && <>
      <section className="bi-chart-section panel" aria-label="Kvartalsfördelning"><div className="bi-section-heading"><div><h2>{anchor === 'procurementStart' ? 'När behöver upphandlingsarbetet börja?' : 'När löper avtalen ut?'}</h2><p>{anchor === 'procurementStart' ? 'Tidigt startdatum enligt valda antaganden. Klicka på ett kvartal för att se avtalen.' : 'Avtalsslut enligt valt scenario. Klicka på ett kvartal för att se avtalen.'}</p></div><Tag>{number(rows.length)} planeringsposter</Tag></div>
        {rows.length ? <div className="bi-quarter-scroll"><div className="bi-quarter-chart" style={{ '--bi-bars': quarters.length } as CSSProperties}>{quarters.map(quarter => <button key={quarter.id} className={'bi-quarter ' + (quarter.bucket ? 'outside' : '')} onClick={() => openDrill(quarter.bucket ? { ...drill, quarter: undefined, year: undefined, bucket: quarter.bucket, withinWindow: false } : { ...drill, quarter: quarter.id, year: Number(quarter.year), bucket: undefined, withinWindow: true }, true)} disabled={!quarter.count} aria-label={`${quarter.bucket ? `${quarter.label} ${quarter.year}` : `${quarter.label} ${quarter.year}`}: ${quarter.count} planeringsposter. Visa avtal.`}><span className="bi-quarter-bar-space"><b>{quarter.count}</b><span className="bi-quarter-bar" style={{ height: `${Math.max(1, quarter.count / Math.max(1, ...quarters.map(item => item.count)) * 116)}px` }} /></span><span>{quarter.label}</span><small>{quarter.year}</small></button>)}</div></div> : <div className="bi-chart-empty">{pendingFirstRead ? 'Kvartalsfördelningen visas när underlaget har hämtats.' : 'Inga daterade poster i det här urvalet.'}</div>}
        <p className="bi-chart-note">Antal i det inlästa underlaget. Första och sista kvartalet är delvis inkluderade. {summary.beforeWindowCount > 0 && `${number(summary.beforeWindowCount)} poster har valt datum före perioden. `}{summary.afterWindowCount > 0 && `${number(summary.afterWindowCount)} poster har valt datum efter perioden. `}En beräknad start innebär inte att en ny upphandling är annonserad.</p>
      </section>

      <section className="bi-matrix-section panel"><div className="bi-section-heading"><div><h2>Kompetensområden över tid</h2><p>Huvudområde per planeringspost. Välj ett år och område för att öppna underlaget.</p></div></div>
        <div className="bi-matrix-scroll"><table className="bi-matrix"><caption className="sr-only">Antal planeringsposter per huvudområde och år inom den rullande perioden</caption><thead><tr><th scope="col">Huvudområde</th>{windowYears.map(value => <th key={value} scope="col"><button onClick={() => openDrill({ year: value, withinWindow: true }, true)}>{value}<ChevronRight size={13} /></button></th>)}<th scope="col">Summa</th></tr></thead><tbody>{BI_AREAS.map(area => {
          const cells = windowYears.map(value => summary.crosstab.find(cell => cell.area === area.id && cell.year === value)?.count || 0);
          return <tr key={area.id}><th scope="row"><button onClick={() => openDrill({ area: area.id, withinWindow: true }, true)}>{area.label}</button></th>{cells.map((count, index) => <td key={windowYears[index]}><button className={count ? 'has-value' : 'zero'} style={count ? { backgroundColor: `rgba(19,124,91,${0.07 + count / areaMax * 0.21})` } : undefined} disabled={!count} onClick={() => openDrill({ year: windowYears[index], area: area.id, withinWindow: true }, true)} aria-label={`${area.label}, ${windowYears[index]}: ${count} planeringsposter`}>{count || '–'}</button></td>)}<td className="bi-matrix-total">{number(cells.reduce((sum, count) => sum + count, 0))}</td></tr>;
        })}</tbody></table></div><p className="bi-chart-note">Varje post räknas i ett huvudområde. Områdesfiltret ovan kan även matcha sekundära kompetenser. Matrisen omfattar datum inom {date(model.today)} – {date(model.horizonEnd)}.</p>
      </section>
    </>}

    {view === 'missing' && <div className="bi-alert neutral"><Info size={19} /><div><strong>Användbart slutdatum saknas i valt scenario.</strong><p>Dessa poster kan inte placeras i tidsplanen med valt avtalsscenario. Om bara en maximal löptid inklusive optioner finns kan förlängningsscenariot ge ett datum. Årsfiltret är avstängt här. Öppna en post för källbelägg, avtal och en begäran om dokument.</p></div></div>}

    <section className="bi-records panel" ref={recordsRef} aria-label="Avtal i aktuellt urval"><div className="bi-section-heading"><div><h2>{hasDrill ? 'Avtal i nedbrytningen' : view === 'missing' ? 'Poster att komplettera' : 'Avtal att planera för'}</h2><p>{number(rows.length)} planeringsposter{hasDrill ? ' i vald nedbrytning' : ' i aktuellt urval'}</p></div><LabelSelect label="Sortera" value={sort} onChange={value => { setSort(value); setPage(1); }} options={[["start", "Tidigaste upphandlingsstart"], ["end", "Närmaste avtalsslut"], ["value", "Historiskt värde (SEK)"], ["priority", "Min prioritering"]]} /></div>
      {!!summary.totals.values.length && <div className="bi-value-totals"><span>Historiska värden i urvalet</span>{summary.totals.values.map(total => <span className="bi-value-total" key={`${total.currency}:${total.scope}`}><b>{money(total.amount, total.currency)}</b><small>{VALUE_SCOPES[total.scope]} · {total.count} poster</small></span>)}</div>}
      {rows.length === 0 ? <Empty title={pendingFirstRead ? 'Hämtar planeringsunderlaget' : view === 'missing' ? 'Inga poster att komplettera i urvalet' : 'Inga planeringsposter matchar urvalet'}>{pendingFirstRead ? 'Avropa och TED läses in stegvis. Tillgängliga poster visas direkt.' : 'Ändra filtren eller läs in fler källposter under Källtäckning. Det inlästa urvalet är inte en fullständig marknadsbild.'}</Empty> : view === 'timeline' ? <div className="bi-timeline-scroll"><div className="bi-timeline-table"><div className="bi-timeline-header"><span>Avtal och köpare</span><div><span>{date(model.today)}</span><span>{date(addCalendarMonths(model.today, 18))}</span><span>{date(model.horizonEnd)}</span></div></div>{shown.map(row => <div className="bi-timeline-row" key={row.id}><button className="bi-timeline-label" onClick={() => setSelectedId(row.id)}><strong>{row.contract.title}</strong><span>{row.contract.buyer}</span><small>{URGENCIES[row.urgency].text}</small></button><button className="bi-timeline-open" onClick={() => setSelectedId(row.id)} aria-label={`Öppna planering för ${row.contract.title}`}><TimelineMark row={row} start={model.today} end={model.horizonEnd} /></button></div>)}</div><div className="bi-timeline-legend"><span><i className="procurement" />Startfönster upphandling</span><span><i className="transition" />Startfönster överföring</span><span><i className="expiry" />Avtalsslut</span></div></div> : <div className="bi-table-scroll"><table className="bi-record-table"><caption className="sr-only">Avtal med planeringsdatum, historiskt värde och lokala prioriteringar</caption><thead><tr><th scope="col">Avtal / köpare</th><th scope="col">Upphandlingsstart</th><th scope="col">Avtalsslut</th><th scope="col">Historiskt värde</th><th scope="col">Min prioritering</th></tr></thead><tbody>{shown.map(row => {
        const decision = decisions[row.id] || EMPTY_DECISION;
        return <tr key={row.id}><td><button className="bi-record-title" onClick={() => setSelectedId(row.id)}>{row.contract.title}<ChevronRight size={15} /></button><button className="bi-buyer-link" onClick={() => onBuyer(row.contract.buyer, row.contract.buyerId)}>{row.contract.buyer || 'Köpare saknas'}</button><div className="bi-record-meta"><span>{areaLabel(row.contract.areas.primary)}</span><span>{sourceLabel(row.contract)}</span>{row.contract.suppliers.length > 0 && <span>{row.contract.suppliers.length} leverantör{row.contract.suppliers.length === 1 ? '' : 'er'}</span>}</div></td><td><span className="bi-date-cell">{dateRange(row.procurementStartEarly, row.procurementStartLatest)}</span><Tag tone={URGENCIES[row.urgency].tone}>{URGENCIES[row.urgency].text}</Tag></td><td><span className="bi-date-cell">{shortDate(row.contractEnd)}</span><small>{row.scenarioUsed === 'maximum' ? 'Max. publicerad period' : row.scenarioFallback ? 'Ingen maxperiod publicerad' : row.expiryBasis === 'derived-duration' ? 'Beräknat från avtalslängd' : 'Enligt källan'}</small></td><td><strong className="bi-value-cell">{money(row.contract.value, row.contract.currency)}</strong><small>{VALUE_SCOPES[row.contract.valueScope]}</small></td><td><button className={`bi-priority ${decision.priority}`} onClick={() => setSelectedId(row.id)}><Flag size={14} />{PRIORITIES.find(([id]) => id === decision.priority)?.[1]}</button>{decision.note && <span className="bi-note-present"><StickyNote size={13} />Anteckning finns</span>}</td></tr>;
      })}</tbody></table></div>}
      {rows.length > PAGE_SIZE && <div className="bi-pagination"><span>{(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, rows.length)} av {number(rows.length)} poster</span><div><button className="button secondary small" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}><ChevronLeft size={15} />Föregående</button><button className="button secondary small" disabled={safePage * PAGE_SIZE >= rows.length} onClick={() => setPage(safePage + 1)}>Nästa<ChevronRight size={15} /></button></div></div>}
    </section>

    <section className="bi-coverage panel" ref={coverageRef}><div className="bi-section-heading"><div><h2>Källtäckning och underlag</h2><p>{number(model.coverage.inputRows)} inlästa källrader · {number(model.coverage.contracts)} planeringsposter efter gruppering</p></div><button className="text-button" onClick={onSources}>Alla källor<ChevronRight size={15} /></button></div>
      <p className="bi-coverage-intro">Antalen gäller det hämtade urvalet. Ramavtal kan innehålla flera leverantörers avtalsrelationer; posterna är inte nödvändigtvis unika upphandlingar. Annonser med flera kontrakt kan ge flera poster. Tidigare Excelunderlag används som modellreferens, inte som verifierad aktuell avtalsdata.</p>
      <div className="bi-coverage-counts"><span><b>{number(model.coverage.withExpiry)}</b> med slutdatum</span><span><b>{number(model.coverage.missingExpiry)}</b> utan slutdatum</span><span><b>{number(model.coverage.expired)}</b> med passerat slutdatum</span><span><b>{number(model.coverage.outsideHorizon)}</b> utanför planeringshorisonten</span></div>
      {sourceIssueCount > 0 && <div className="bi-source-issue" role="status"><CircleAlert size={16} /><span>{number(sourceIssueCount)} källsidor har läsfel eller visar äldre sparat underlag.</span><button className="text-button" onClick={restoreHistory}>Visa källstatus</button></div>}
      <div className="bi-batch-controls">
        <div><h3>Läs in fler tilldelningar</h3><p>Hämta flera sidor i en omgång. Välj alla för att fortsätta genom tillgängliga sökresultat så långt källan tillåter.</p></div>
        <div className="bi-batch-actions"><LabelSelect label="Omfattning per omgång" value={String(batchSize)} onChange={value => setBatchSize(value === 'all' ? 'all' : value === '500' ? 500 : 200)} options={[["200", "Upp till 200 original"], ["500", "Upp till 500 original"], ["all", "Alla tillgängliga i sökningen"]]} /><button className="button primary small" disabled={data.loading || retryBlocked} onClick={() => data.startBulk(batchSize)}><Database size={16} />{batchSize === 'all' ? 'Läs in alla tillgängliga' : 'Starta större inläsning'}</button></div>
        <p className="bi-help">Kontrollerade original återanvänds. Olästa original och nya sidor fyller på samma avtalsunderlag.</p>
        {data.bulk.status !== 'idle' && <div className={`bi-batch-progress ${data.bulk.status}`} role="status" aria-live="polite">
          <div><strong>{data.bulk.status === 'running' ? 'Inläsning pågår' : data.bulk.status === 'paused' ? 'Inläsningen är pausad' : data.bulk.status === 'stopped' ? 'Inläsningen är stoppad' : 'Inläsningsomgången är klar'}{data.bulk.year ? ` · TED ${data.bulk.year}` : ''}</strong><span>{number(data.bulk.completedPages)} behandlade sidor · {number(data.bulk.examinedNotices)} ytterligare granskade original</span></div>
          {data.bulk.message && <p>{data.bulk.message}</p>}
          {retryBlocked && Boolean(data.bulk.retryAt) && <p>Ny hämtning är möjlig tidigast {new Date(data.bulk.retryAt!).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm' })}.</p>}
          <div className="bi-batch-progress-actions">{data.bulk.status === 'running' && <button className="button secondary small" onClick={data.stopBulk}><Square size={13} />Stoppa inläsning</button>}{(data.bulk.status === 'paused' || data.bulk.status === 'stopped') && <button className="button secondary small" disabled={data.loading || retryBlocked} onClick={data.resumeBulk}>Fortsätt inläsning</button>}<span>Inlästa avtal och dokumentlänkar finns kvar.</span></div>
        </div>}
      </div>
      {loadedYears.length > 0 && <div className="bi-coverage-pages">{loadedYears.map(item => <div key={item.year}><span><b>TED {item.year}</b><small>{number(item.inspected)} {item.inspectedExact ? 'granskade original' : 'granskningsförsök (kan överlappa)'}{item.total ? ` av ${number(item.total)} sökträffar` : ''}{!item.totalIsExact ? ' · ofullständig söktotal' : ''} · {item.pages} sida{item.pages === 1 ? '' : 'or'}{item.failed ? ` · ${item.failed} läsfel` : ''}{item.unsupported ? ` · ${item.unsupported} utan tolkningsbart avtalsunderlag` : ''}{item.unread ? ` · ${item.unread} ej lästa` : ''}{item.omitted ? ` · ${item.omitted} kontraktskedjor utelämnade` : ''}</small></span>{item.hasMore || item.failed || item.unread || !item.totalIsExact ? <button className="button secondary small" disabled={data.loading || retryBlocked} onClick={() => data.startBulk(batchSize, item.year)}>{!item.totalIsExact ? 'Kontrollera sökningen' : item.hasMore ? 'Läs in fler' : 'Komplettera original'} för {item.year}</button> : <span className="bi-help">Alla sidor i sökningen behandlade</span>}</div>)}</div>}
      <div className="bi-history-section">
        <details className="bi-history" open={historyOpen} onToggle={event => setHistoryOpen(event.currentTarget.open)}>
          <summary><History size={17} /><strong>Inläsningshistorik</strong><span>{number(visibleHistory.length)} statusrader</span><em>{historyOpen ? 'Dölj' : 'Visa'}</em></summary>
          <p>Senaste status per inläst källsida, med de senaste överst. Täckningen per år visas alltid ovan.</p>
          {visibleHistory.length ? <>
            <div className="bi-history-scroll" role="region" aria-label="Inläsningshistorik" tabIndex={0}>{visibleHistory.slice(0, historyLimit).map(({ state, timestamp }) => <div className="bi-history-row" key={state.id}>
              <div><span className={`bi-status-dot ${state.status}`} /><strong>{state.label}</strong>{state.stale && <Tag tone="amber">Sparat underlag</Tag>}</div>
              <p>{state.message}</p><small>{timestamp ? new Date(timestamp).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm' }) : 'Hämtdatum saknas'} · <a href={safeUrl(state.url)} target="_blank" rel="noopener noreferrer">Originalkälla</a></small>
            </div>)}</div>
            {visibleHistory.length > historyLimit && <button className="text-button bi-history-more" onClick={() => setHistoryLimit(old => old + HISTORY_PAGE_SIZE)}>Visa {Math.min(HISTORY_PAGE_SIZE, visibleHistory.length - historyLimit)} till · {number(historyLimit)} av {number(visibleHistory.length)} visas</button>}
          </> : <p className="bi-history-empty">{historyDismissals.length ? 'Historiken är rensad. Nya källkontroller visas här när de kommer in.' : 'Inga källstatusrader har lästs in ännu.'}</p>}
        </details>
        <div className="bi-history-tools"><button className="button secondary small" onClick={clearHistory} disabled={!visibleHistory.length}><Trash2 size={14} />Rensa visningshistorik</button>{historyDismissals.length > 0 && <button className="text-button" onClick={restoreHistory}>Visa tidigare källstatus</button>}<span>Avtal, källbelägg och dokumentlänkar behålls.</span></div>
        {historyNotice && <p className="bi-history-feedback" role="status">{historyNotice}</p>}{historyStorageError && <p className="bi-history-feedback warning" role="status">Visningsvalet kunde inte sparas i webbläsaren. Det gäller tills du lämnar sidan.</p>}
      </div>
      <details className="bi-method"><summary><Info size={16} />Definitioner, datum och begränsningar</summary><p>Planen omfattar framtida avtalsslut där upphandlingsarbetet bör börja före periodens slut, även om startfönstret redan har passerat. Ett avtalsslut kan därför ligga längre fram än 36 månader. Slutdatum som redan passerat ingår inte i planeringslistan.</p><p>Datum från en publicerad annons kan vara uppskattningar. Beräknade datum och outnyttjade förlängningsoptioner visas med sina antaganden i avtalets detaljvy. Värden är historiska kontraktsbelopp, uppskattningar eller tak; de är inte prognoser för en ny affär eller verifierad leverantörsomsättning.</p><p>Antal per huvudområde summerar utan att samma post räknas i flera områden. Leverantörs- och källrelationer kan fortfarande överlappa. Flera avtalsslut kan finnas inom samma upphandling.</p>{allWarnings.length > 0 && <details className="bi-warning-details"><summary>Varningar och källnoteringar ({number(allWarnings.length)})</summary><div className="bi-warning-scroll" role="region" aria-label="Varningar och källnoteringar" tabIndex={0}>{allWarnings.map((warning, index) => <p key={index}>{warning}</p>)}</div></details>}{fetchedAt && <p>Senast hämtade avtalsuppgift: {new Date(fetchedAt).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm' })}.</p>}</details>
    </section>

    {selected && <Modal wide title="Avtal och affärsplanering" subtitle={`${sourceLabel(selected.contract)} · ${selected.contract.kind === 'framework' ? 'Ramavtal / avtalsrelation' : 'Kontrakt'}`} onClose={() => setSelectedId(null)}><div className="modal-content bi-detail">
      <div className="bi-detail-heading"><div><Tag tone={URGENCIES[selected.urgency].tone}>{URGENCIES[selected.urgency].text}</Tag><h2>{selected.contract.title}</h2><button className="bi-detail-buyer" onClick={() => { setSelectedId(null); onBuyer(selected.contract.buyer, selected.contract.buyerId); }}><Building2 size={17} />{selected.contract.buyer}<ChevronRight size={15} /></button></div><a className="button secondary small" href={safeUrl(selected.contract.sourceUrl)} target="_blank" rel="noopener noreferrer">Originalkälla<ExternalLink size={14} /></a></div>
      <div className="bi-detail-tags">{selected.contract.areas.tags.map(area => <Tag key={area}>{areaLabel(area)}</Tag>)}</div>
      {selected.contract.description && <p className="bi-description">{selected.contract.description}</p>}
      <section className="bi-detail-plan"><h3>Beräknad planering</h3><div className="bi-detail-stages"><div><span><Clock3 size={16} />Upphandling</span><strong>{dateRange(selected.procurementStartEarly, selected.procurementStartLatest)}</strong><small>Startfönster · {model.options.procurementLeadMonths} mån upphandling</small></div><div><span><ArrowRight size={16} />Överföring</span><strong>{selected.transitionMaxMonths > 0 ? dateRange(selected.transitionStartEarly, selected.transitionStartLatest) : 'Ingen överföring antagen'}</strong><small>{selected.transitionMinMonths}–{selected.transitionMaxMonths} mån · {selected.operations ? 'drifttjänst' : 'övrig tjänst'}</small></div><div><span><CalendarDays size={16} />Avtalsslut</span><strong>{shortDate(selected.contractEnd)}</strong><small>{selected.scenarioUsed === 'maximum' ? 'Längsta publicerade period' : 'Publicerad / härledd period'}</small></div></div><p>{selected.expiryEvidence} {selected.operationsReason}</p>{selected.scenarioFallback && <p className="bi-detail-caution">Ingen användbar maximal förlängning hittades. Publicerad avtalsperiod används även i detta scenario.</p>}<p className="bi-help">Startfönstren är beräknade antaganden, inte annonserade upphandlingsdatum.</p></section>
      <section><h3>Publicerade avtalsuppgifter</h3><dl className="bi-facts">{[
        ['Tilldelning', date(selected.contract.awardedAt)], ['Undertecknat', date(selected.contract.signedAt)], ['Avtalsstart', date(selected.contract.startAt)], ['Publicerat avtalsslut', date(selected.contract.endAt)], ['Maximal publicerad period till', date(selected.contract.maxEndAt)],
        ['Avtalslängd', durationLabel(selected.contract)],
        ['Historiskt värde', money(selected.contract.value, selected.contract.currency)], ['Beloppets omfattning', VALUE_SCOPES[selected.contract.valueScope]], ['Köparens organisationsnummer', selected.contract.buyerId || 'Ej angivet'], ['Upphandling', selected.contract.procurementId || 'Ej angiven'], ['Kontrakt / delområde', [selected.contract.contractId, selected.contract.lotId].filter(Boolean).join(' / ') || 'Ej angivet'], ['Huvudområde', areaLabel(selected.contract.areas.primary)],
      ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>{selected.contract.renewalText && <p className="bi-renewal"><strong>Förlängningar enligt källan:</strong> {selected.contract.renewalText}</p>}<p className="bi-help">Områdesklassificering: {selected.contract.areas.reason}</p></section>
      <section className="bi-detail-suppliers"><h3>Leverantörer i avtalsunderlaget</h3>{selected.contract.suppliers.length ? <div>{selected.contract.suppliers.map((supplier, index) => <button className="button secondary" key={`${supplier.id}:${index}`} onClick={() => { setSelectedId(null); onSupplier(supplier.name, supplier.id); }}><Building2 size={16} /><span>{supplier.name}<small>{supplier.id || 'Organisationsnummer saknas'}</small></span><ChevronRight size={15} /></button>)}</div> : <p>Ingen leverantör är angiven i den lästa källposten.</p>}<div className="bi-detail-buyer-actions"><button className="button secondary small" onClick={() => { setSelectedId(null); onBuyer(selected.contract.buyer, selected.contract.buyerId); }}>Köparens tidigare tilldelningar<ChevronRight size={15} /></button><button className="button secondary small" onClick={() => { setSelectedId(null); onBuyerOpportunities(selected.contract.buyer, selected.contract.buyerId); }}>Sök köparens aktuella upphandlingar<ChevronRight size={15} /></button></div></section>
      <section className="bi-decision"><div className="bi-section-heading"><div><h3>Min affärsbedömning</h3><p>Sparas i den här webbläsaren.</p></div><StickyNote size={19} /></div><div className="bi-priority-choices">{PRIORITIES.map(([id, label]) => <button key={id} aria-pressed={(decisions[selected.id]?.priority || 'none') === id} className={'bi-priority ' + id + ((decisions[selected.id]?.priority || 'none') === id ? ' selected' : '')} onClick={() => updateDecision(selected.id, { priority: id })}><Flag size={15} />{label}</button>)}</div><label className="field-label"><span>Anteckning och nästa steg</span><textarea rows={4} maxLength={10_000} value={decisions[selected.id]?.note || ''} onChange={event => updateDecision(selected.id, { note: event.target.value })} placeholder="Kundrelation, positionering, kompetensbehov och nästa kontakt…" /></label>{storageError ? <p className="bi-validation" role="status">Webbläsaren kunde inte spara ändringen. Anteckningen finns kvar i denna vy; exportera urvalet för att behålla den.</p> : decisions[selected.id]?.updatedAt && <p className="bi-local-save" role="status"><Check size={14} />Sparat lokalt · följer med vid export</p>}</section>
      <details className="bi-evidence" open><summary><Database size={16} />Källbelägg och tolkning</summary>{Object.entries(selected.contract.fieldEvidence).map(([key, evidence]) => <div key={key}><strong>{EVIDENCE_LABELS[key] || 'Uppgift från källan'}</strong><p>{evidence.text}</p>{evidence.url && evidence.url !== selected.contract.rawSourceUrl && <a className="source-link" href={safeUrl(evidence.url)} target="_blank" rel="noopener noreferrer">Öppna källan<ExternalLink size={13} /></a>}</div>)}{[...new Set([...selected.contract.warnings, ...selected.warnings])].map((warning, index) => <p className="bi-detail-caution" key={index}>{warning}</p>)}{selected.contract.rawSourceUrl && <a className="source-link" href={safeUrl(selected.contract.rawSourceUrl)} target="_blank" rel="noopener noreferrer">Originaldata ({selected.contract.source === 'ted' ? 'XML' : selected.contract.source === 'avropa' ? 'CSV' : 'källfil'})<ExternalLink size={13} /></a>}<p className="bi-help">Hämtat {new Date(selected.contract.fetchedAt).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm' })}. Annons {selected.contract.noticeId || 'ej angiven'}.</p></details>
      <ProcurementDocuments title={selected.contract.title} buyer={selected.contract.buyer} buyerId={selected.contract.buyerId} procurementId={selected.contract.procurementId || selected.contract.noticeId} sourceUrl={selected.contract.sourceUrl} documentsUrl={selected.contract.documentUrl} sourceKind="notice" />
    </div></Modal>}
  </div>;
}
