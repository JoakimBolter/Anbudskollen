export type BiAreaId = 'infrastructure' | 'workplace' | 'cloud' | 'security' | 'applications' | 'data-ai' | 'consulting' | 'other-it';
export type BiAreas = { primary: BiAreaId; tags: BiAreaId[]; reason: string };
export type BiValueScope = 'contract' | 'framework-ceiling' | 'estimated' | 'unknown';
export type BiDateBasis = 'current-register' | 'published-estimate' | 'derived-duration' | 'unknown';
export type BiFieldEvidence = { text: string; url?: string; basis?: BiDateBasis };
export type BiScenario = 'published' | 'maximum';
export type BiAnchor = 'procurementStart' | 'contractEnd';

/** Historical awarded/signed contracts and published framework periods only. */
export type BiContract = {
  id: string;
  title: string;
  description?: string;
  buyer: string;
  buyerId: string;
  suppliers: { name: string; id: string }[];
  areas: BiAreas;
  source: string;
  sourceLabel?: string;
  sourceUrl: string;
  documentUrl?: string;
  rawSourceUrl?: string;
  procurementId?: string;
  noticeId?: string;
  lotId?: string;
  contractId?: string;
  /** Source-verified common framework identity; never a title-derived key. */
  frameworkId?: string;
  /** Original members retained when several supplier rows represent one framework. */
  memberIds?: string[];
  contractIds?: string[];
  awardedAt?: string;
  publishedAt?: string;
  signedAt?: string;
  startAt?: string;
  endAt?: string;
  maxEndAt?: string;
  duration?: { amount: number; unit: 'days' | 'months' | 'years'; includesOptions?: boolean };
  renewalText?: string;
  kind: 'contract' | 'framework';
  value: number | null;
  currency: string;
  valueScope: BiValueScope;
  fieldEvidence: Record<string, BiFieldEvidence>;
  warnings: string[];
  fetchedAt: string;
  /** A source or user may explicitly override the text-based transition classification. */
  transitionClass?: 'operations' | 'other';
  transitionReason?: string;
};

export type BiPlanningOptions = {
  /** Exact Stockholm calendar date; defaults to today in Europe/Stockholm. */
  today?: string;
  scenario?: BiScenario;
  procurementLeadMonths?: number;
  operationsTransitionMinMonths?: number;
  operationsTransitionMaxMonths?: number;
  otherTransitionMonths?: number;
};
export type BiResolvedOptions = Required<BiPlanningOptions>;
export type BiUrgency = 'missing-date' | 'expired' | 'procurement-window-passed' | 'procurement-window-open' | 'upcoming' | 'outside-horizon';

export type BiPlanRow = {
  id: string;
  contract: BiContract;
  planningDate: string;
  horizonEnd: string;
  procurementLeadMonths: number;
  contractEnd: string | null;
  expiryBasis: BiDateBasis;
  expiryEvidence: string;
  scenario: BiScenario;
  scenarioUsed: 'published' | 'maximum' | 'published-fallback' | 'unknown';
  scenarioFallback: boolean;
  procurementStartEarly: string | null;
  procurementStartLatest: string | null;
  transitionStartEarly: string | null;
  transitionStartLatest: string | null;
  transitionMinMonths: number;
  transitionMaxMonths: number;
  operations: boolean;
  operationsReason: string;
  urgency: BiUrgency;
  inHorizon: boolean;
  warnings: string[];
};

export type BiPlanningResult = {
  today: string;
  horizonEnd: string;
  horizonMonths: 36;
  options: BiResolvedOptions;
  /** All grouped records, including expired and missing-date records. */
  rows: BiPlanRow[];
  /** Future expiries with a procurement window beginning/overlapping the next 36 months,
   * plus future expiries whose procurement window has already passed. */
  horizonRows: BiPlanRow[];
  missingDates: BiPlanRow[];
  expired: BiPlanRow[];
  outsideHorizon: BiPlanRow[];
  coverage: {
    inputRows: number;
    contracts: number;
    groupedRows: number;
    withExpiry: number;
    missingExpiry: number;
    inHorizon: number;
    expired: number;
    outsideHorizon: number;
    frameworks: number;
    scenarioFallbacks: number;
    derivedExpiries: number;
  };
  warnings: string[];
};

export type BiPlanningFilters = {
  query?: string;
  year?: string | number;
  areas?: BiAreaId[];
  anchor?: BiAnchor;
  source?: string;
  buyer?: string;
  supplier?: string;
  minValue?: number;
  maxValue?: number;
  currency?: string;
  includeUnknownValues?: boolean;
  urgency?: BiUrgency | 'all';
  inHorizonOnly?: boolean;
};
export type BiMoneyTotal = { currency: string; scope: Exclude<BiValueScope, 'unknown'>; amount: number; count: number };
export type BiAggregate = { count: number; knownValueCount: number; unknownValueCount: number; values: BiMoneyTotal[] };
export type BiPlanningSummary = {
  anchor: BiAnchor;
  totals: BiAggregate;
  unanchoredCount: number;
  beforeWindowCount: number;
  afterWindowCount: number;
  years: (BiAggregate & { year: number })[];
  areas: (BiAggregate & { area: BiAreaId })[];
  crosstab: (BiAggregate & { year: number; area: BiAreaId })[];
  quarters: (BiAggregate & { quarter: string })[];
};
export type BiSummaryWindow = { start: string; endExclusive: string };
