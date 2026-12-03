import { DEFAULT_BI_OPTIONS, biAnchorDate, filterBiPlanning } from './data/bi-planning';
import type { BiAnchor, BiAreaId, BiPlanRow, BiPlanningFilters, BiPlanningOptions } from './data/bi-types';

export type BiViewDrill = { year?: number; area?: BiAreaId; quarter?: string; bucket?: 'before' | 'after'; urgent?: boolean; withinWindow?: boolean };
export type BiViewQuarter = { id: string; label: string; year: string; count: number; bucket?: 'before' | 'after' };
const quarterId = (input: string) => `${input.slice(0, 4)}-Q${Math.ceil(Number(input.slice(5, 7)) / 3)}`;
const isUrgent = (row: BiPlanRow) => row.urgency === 'procurement-window-open' || row.urgency === 'procurement-window-passed';

export function normalizeBiViewOptions(input: unknown): BiPlanningOptions {
  const clean: BiPlanningOptions = { ...DEFAULT_BI_OPTIONS };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return clean;
  const raw = input as Record<string, unknown>;
  if (raw.scenario === 'published' || raw.scenario === 'maximum') clean.scenario = raw.scenario;
  for (const key of ['procurementLeadMonths', 'operationsTransitionMinMonths', 'operationsTransitionMaxMonths', 'otherTransitionMonths'] as const) {
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key])) clean[key] = Math.max(0, Math.min(60, Math.round(raw[key])));
  }
  clean.operationsTransitionMaxMonths = Math.max(clean.operationsTransitionMinMonths!, clean.operationsTransitionMaxMonths!);
  return clean;
}

export function matchesBiViewDrill(row: BiPlanRow, drill: BiViewDrill, anchor: BiAnchor, start: string, end: string) {
  const anchorDate = biAnchorDate(row, anchor);
  if (drill.withinWindow && (!anchorDate || anchorDate < start || anchorDate >= end)) return false;
  if (drill.year && !anchorDate?.startsWith(String(drill.year))) return false;
  if (drill.area && row.contract.areas.primary !== drill.area) return false;
  if (drill.quarter && (!anchorDate || quarterId(anchorDate) !== drill.quarter)) return false;
  if (drill.bucket === 'before' && (!anchorDate || anchorDate >= start)) return false;
  if (drill.bucket === 'after' && (!anchorDate || anchorDate < end)) return false;
  return !drill.urgent || isUrgent(row);
}

export function biViewQuarterBins(rows: BiPlanRow[], anchor: BiAnchor, start: string, end: string): BiViewQuarter[] {
  const bins: BiViewQuarter[] = [];
  let year = Number(start.slice(0, 4));
  let quarter = Math.ceil(Number(start.slice(5, 7)) / 3);
  const endYear = Number(end.slice(0, 4));
  const endQuarter = Math.ceil(Number(end.slice(5, 7)) / 3);
  while (year < endYear || year === endYear && quarter <= endQuarter) {
    const id = `${year}-Q${quarter}`;
    const quarterStart = `${year}-${String((quarter - 1) * 3 + 1).padStart(2, '0')}-01`;
    if (quarterStart < end) bins.push({ id, label: `K${quarter}`, year: String(year), count: 0 });
    if (++quarter > 4) { quarter = 1; year++; }
  }
  const before: BiViewQuarter = { id: 'before', label: 'Före', year: 'perioden', count: 0, bucket: 'before' };
  const after: BiViewQuarter = { id: 'after', label: 'Efter', year: 'perioden', count: 0, bucket: 'after' };
  for (const row of rows) {
    const value = biAnchorDate(row, anchor);
    if (!value) continue;
    if (value < start) before.count++;
    else if (value >= end) after.count++;
    else { const bin = bins.find(item => item.id === quarterId(value)); if (bin) bin.count++; }
  }
  return [...(before.count ? [before] : []), ...bins, ...(after.count ? [after] : [])];
}

/** A partly edited filter is a visible invalid selection, never an exception while typing. */
export function hasInvalidBiValueRange(filters: Pick<BiPlanningFilters, 'minValue' | 'maxValue'>): boolean {
  return [filters.minValue, filters.maxValue].some(value => value !== undefined && (!Number.isFinite(value) || value < 0))
    || filters.minValue !== undefined && filters.maxValue !== undefined && filters.minValue > filters.maxValue;
}
export function filterBiViewRows(rows: readonly BiPlanRow[], filters: BiPlanningFilters): BiPlanRow[] {
  return hasInvalidBiValueRange(filters) ? [] : filterBiPlanning(rows, filters);
}
