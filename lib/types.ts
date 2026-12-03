export type SourceId = 'ted' | 'eavrop' | 'kommers' | 'mercell' | 'pabliq' | 'uhm' | 'municipal';
export type OpportunityProvenance = {
  sourceId: string; sourceLabel: string; sourceUrl: string; recordId: string;
  municipalityId?: string; municipalityName?: string; discoveryUrl?: string;
  originalLinks?: { label: string; url: string }[]; fetchedAt?: string;
};
export type Opportunity = {
  id: string; source: SourceId; sourceLabel: string; sourceUrl: string;
  title: string; description: string; buyer: string; buyerId: string;
  buyers?: { name: string; id: string }[];
  publishedAt: string; deadline: string | null; status: 'open' | 'planned' | 'dialogue' | 'unknown';
  cpv: string[]; location: string; nuts: string[];
  value: number | null; currency: string; noticeType?: string;
  submissionUrl?: string; noticeId?: string; procedureId?: string;
  municipalityId?: string; municipalityName?: string;
  phase?: 'open' | 'planned' | 'dialogue';
  itEvidence?: { kind: 'cpv' | 'text' | 'publisher-category'; text: string };
  plannedAt?: string; plannedPeriod?: string; sourcePeriod?: string; sourceYears?: number[]; dateNote?: string;
  documentUrl?: string; discoveryUrl?: string; originalLinks?: { label: string; url: string }[];
  valueMin?: number; valueMax?: number; valueText?: string;
  valueScope?: 'estimated' | 'contract' | 'framework-ceiling' | 'unknown';
  scopeNote?: string; details?: { label: string; value: string }[];
  provenance?: OpportunityProvenance[];
};
export type Award = {
  id: string; procurementId: string; lotId: string; title: string;
  buyer: string; buyerId: string; supplier: string; supplierId: string;
  year: number; publicationDate: string; cpv: string; cpvLabel: string;
  contractType: string; sourceUrl: string; bids: number | null;
  advertisingDatabase?: string;
  value: number | null; currency: string;
};
export type SourceState = { id: string; label: string; status: 'ok' | 'error' | 'partial' | 'not-connected'; message?: string; count?: number; fetchedAt?: string; url: string };
export type SearchResult<T> = {
  items: T[]; total: number; page: number; pageSize: number; hasMore: boolean;
  fetchedAt: string; warnings: string[]; sources?: SourceState[];
  queryUrl?: string; totalIsExact?: boolean;
};
export type OpportunityFilters = { query?: string; buyer?: string; cpv?: string; status?: string; source?: string; municipality?: string; days?: string; region?: string; page?: number; limit?: number; minValue?: string; maxValue?: string; includeUnknown?: boolean };
export type HistoryFilters = { query?: string; buyer?: string; buyerId?: string; supplier?: string; year?: string; cpv?: string; page?: number; limit?: number };
export type BuyerHistory = {
  items: Award[]; totalRows: number; inspectedRows: number; uniqueProcurements: number;
  suppliers: { name: string; id: string; wins: number; share: number }[];
  years: { year: number; procurements: number }[];
  averageBids: number | null; bidsSample: number;
  matchType: 'organisation' | 'name' | 'none'; buyer: string; buyerId: string;
  fetchedAt: string; warnings: string[]; sourceUrl: string;
  candidates?: { name: string; id: string; observedRows: number; sourceUrl: string }[];
};
export type BusinessProfile = { name: string; keywords: string; cpvs: string[]; minimumDays: number; region: string };
export type SavedOpportunity = { opportunity: Opportunity; decision: 'review' | 'go' | 'no-go'; note: string; savedAt: string };
