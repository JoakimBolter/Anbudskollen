import type { SourceState } from '../types';

export type CompetitorIdentity = { key: string; name: string; id: string; rawId?: string };
export type CompetitorAward = {
  key: string; procurementId: string; title: string; buyer: string; buyerId: string; buyerKey: string; buyerRawId?: string;
  year: number; publicationDate: string; cpv: string; cpvs?: string[]; cpvLabel: string;
  lotIds: string[]; contractType: string; advertisingDatabase: string;
  sourceUrl: string; valueSourceUrl?: string; contractValue: number | null;
  currency: 'SEK'; valueScope: 'procurement' | 'missing'; dateConflict?: boolean;
};
export type CompetitorSummary = CompetitorIdentity & {
  wins: number; buyers: number; latestDate: string; competences: string[]; years: number[];
};
export type CompetitorCoverage = {
  totalRows: number; inspectedRows: number; partial: boolean; fetchedAt: string;
  warnings: string[]; sourceUrl: string; year: string; cpv: string;
};
export type CompetitorMarket = CompetitorCoverage & {
  suppliers: CompetitorSummary[]; uniqueProcurements: number; query: string;
};
export type CompetitorBuyer = CompetitorIdentity & { wins: number; share: number; years: number[] };
export type CompetitorValueCoverage = {
  requested: boolean; checkedProcurements: number; knownValues: number;
  totalProcurements: number; capped: boolean; status: 'not-requested' | 'ok' | 'partial' | 'error';
};
export type CompetitorProfile = CompetitorCoverage & {
  supplier: CompetitorIdentity; matchType: 'organisation' | 'name' | 'none';
  candidates?: (CompetitorIdentity & { rows: number })[];
  awards: CompetitorAward[];
  summary: { wins: number; buyers: number; latestDate: string };
  buyers: CompetitorBuyer[];
  years: { year: number; wins: number }[];
  competences: { cpv: string; label: string; wins: number }[];
  valueCoverage: CompetitorValueCoverage;
  sources: SourceState[];
};
export type CompetitorWinner = CompetitorIdentity & { lotIds: string[] };
export type CompetitorAwardDetail = {
  award: CompetitorAward | null; winners: CompetitorWinner[];
  lots: { id: string; bids: number | null; winners: CompetitorIdentity[] }[];
  contractValue: number | null; currency: 'SEK'; valueScope: 'procurement' | 'missing';
  valueStatus: 'known' | 'missing' | 'conflict' | 'error';
  sources: SourceState[]; warnings: string[]; fetchedAt: string; partial: boolean;
};
export type CompetitorFilters = { query?: string; name?: string; id?: string; year?: string; cpv?: string; values?: boolean };
export type CompetitorAwardFilters = { procurementId: string; buyerId?: string; buyer?: string; year: string; database?: string };
