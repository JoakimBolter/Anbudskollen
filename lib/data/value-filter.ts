import type { Opportunity, OpportunityFilters } from '../types';

/** Values are compared only in the source currency SEK; never implicitly convert. */
export type ValueRange = {
  min: number | null;
  max: number | null;
  includeUnknown: boolean;
  active: boolean;
};

export class ValueFilterError extends Error {}

function amount(value: string | undefined, label: string): number | null {
  if (value === undefined || value.trim() === '') return null;
  const raw = value.trim();
  if (!/^\d{1,13}(?:[.,]\d{1,2})?$/.test(raw)) {
    throw new ValueFilterError(`${label} måste vara ett positivt belopp eller 0, med högst två decimaler.`);
  }
  const parsed = Number(raw.replace(',', '.'));
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1_000_000_000_000) {
    throw new ValueFilterError(`${label} måste ligga mellan 0 och 1 000 miljarder kronor.`);
  }
  return parsed;
}

export function valueRange(filters: Pick<OpportunityFilters, 'minValue' | 'maxValue' | 'includeUnknown'>): ValueRange {
  const min = amount(filters.minValue, 'Lägsta värde');
  const max = amount(filters.maxValue, 'Högsta värde');
  if (min !== null && max !== null && min > max) {
    throw new ValueFilterError('Lägsta värde får inte vara högre än högsta värde.');
  }
  return { min, max, includeUnknown: filters.includeUnknown === true, active: min !== null || max !== null };
}

export function matchesValueRange(item: Pick<Opportunity, 'value' | 'currency'>, range: ValueRange): boolean {
  if (!range.active) return true;
  if (item.value === null) return range.includeUnknown;
  if (!Number.isFinite(item.value) || item.value < 0 || item.currency.toUpperCase() !== 'SEK') return false;
  return (range.min === null || item.value >= range.min) && (range.max === null || item.value <= range.max);
}

export function valueRangeWarning(range: ValueRange): string | null {
  if (!range.active) return null;
  return 'Värdefiltret jämför uppskattade belopp i SEK. Belopp i annan eller okänd valuta utesluts; ingen valutaomräkning görs. '
    + (range.includeUnknown ? 'Annonser utan angivet belopp ingår också.' : 'Annonser utan angivet belopp utesluts.');
}

/** These numeric, currency and missing-value clauses are verified in TED v3. */
export function tedValueClause(range: ValueRange): string | null {
  if (!range.active) return null;
  const clauses = ['estimated-value-cur-proc = SEK'];
  if (range.min !== null) clauses.push(`estimated-value-proc >= ${range.min}`);
  if (range.max !== null) clauses.push(`estimated-value-proc <= ${range.max}`);
  const known = `(${clauses.join(' AND ')})`;
  return range.includeUnknown ? `(${known} OR NOT estimated-value-proc = *)` : known;
}
