import type { MarketRecord } from './integration-types';

export type MarketFilters = {
  query: string; source: string; kind: string; year: string; cpv: string;
  minValue: string; maxValue: string; includeUnknown: boolean;
  includeUnclassified: boolean; supplierId?: string; buyerId?: string; municipality?: string;
};
const fold = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('sv-SE');
function organisationId(value: string): string | null {
  const compact = value.trim().replace(/[\s-]/g, '');
  if (/^SE\d{10}01$/i.test(compact)) return compact.slice(2, 12);
  return /^\d{10}$/.test(compact) ? compact : null;
}

/** Preserve explicit year ranges; never turn a quarter or a source period into a deadline. */
export function marketRecordYears(record: Partial<MarketRecord>): number[] {
  const years = new Set((record.sourceYears || []).filter(y => Number.isInteger(y) && y >= 2000 && y <= 2100));
  for (const value of [record.awardedAt, record.plannedAt, record.plannedPeriod, record.startsAt, record.startsPeriod, record.publishedAt, record.sourcePeriod]) {
    if (!value) continue;
    const range = value.trim().match(/^(20\d{2})\s*[-–—/]\s*(20\d{2})$/);
    if (range) {
      const start = Number(range[1]), end = Number(range[2]);
      if (end >= start && end - start <= 10) for (let year = start; year <= end; year++) years.add(year);
    } else {
      const year = value.match(/^(20\d{2})(?:\b|[-/])/);
      if (year) years.add(Number(year[1]));
    }
  }
  return [...years].sort();
}

export function marketValueMatches(record: MarketRecord, filters: Pick<MarketFilters, 'minValue' | 'maxValue' | 'includeUnknown'>): boolean {
  const min = filters.minValue.trim() ? Number(filters.minValue) : null;
  const max = filters.maxValue.trim() ? Number(filters.maxValue) : null;
  if (min === null && max === null) return true;
  if ((min !== null && (!Number.isFinite(min) || min < 0)) || (max !== null && (!Number.isFinite(max) || max < 0)) || (min !== null && max !== null && min > max)) return false;
  const lower = record.value ?? record.valueMin ?? null;
  const upper = record.value ?? record.valueMax ?? null;
  if (record.currency !== 'SEK' || lower === null && upper === null) return filters.includeUnknown;
  // Source ranges overlap the requested range. Never convert a range into a
  // fabricated midpoint or hide it as zero-valued business.
  return (min === null || upper === null || upper >= min) && (max === null || lower === null || lower <= max);
}

export function filterMarketRecords(records: MarketRecord[], filters: MarketFilters): MarketRecord[] {
  const terms = fold(filters.query).split(/\s+/).filter(Boolean);
  const prefix = filters.cpv.length === 8 ? filters.cpv.replace(/0+$/, '') : filters.cpv;
  return records.filter(record => {
    if (filters.source !== 'all' && record.sourceId !== filters.source) return false;
    if (filters.municipality && filters.municipality !== 'all' && record.municipalityId !== filters.municipality) return false;
    if (filters.kind !== 'all' && record.kind !== filters.kind) return false;
    if (filters.supplierId && (!organisationId(filters.supplierId) || !record.suppliers?.some(s => organisationId(s.id) === organisationId(filters.supplierId!)))) return false;
    if (filters.buyerId && (!organisationId(filters.buyerId) || organisationId(record.buyerId) !== organisationId(filters.buyerId))) return false;
    if (!record.cpv.length && !filters.includeUnclassified) return false;
    if (prefix !== '72' && record.cpv.length && !record.cpv.some(code => code.startsWith(prefix))) return false;
    if (filters.year && !marketRecordYears(record).includes(Number(filters.year))) return false;
    if (!marketValueMatches(record, filters)) return false;
    const text = fold([record.title, record.description, record.buyer, record.procurementId, ...(record.suppliers || []).map(s => s.name)].join(' '));
    return terms.every(term => text.includes(term));
  });
}

export function uniqueMarketRecords(records: MarketRecord[]): MarketRecord[] {
  // A title is not an identifier. Different buyers, lots and original sources
  // must not be collapsed merely because they use the same title.
  const byId = new Map<string, MarketRecord>();
  for (const record of records) {
    const key = `${record.sourceId}:${record.id}`;
    const previous = byId.get(key);
    if (!previous || record.fetchedAt > previous.fetchedAt) byId.set(key, record);
  }
  return [...byId.values()];
}
