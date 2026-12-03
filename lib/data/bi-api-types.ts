import type { BiContract } from './bi-types';
import type { IntegrationState } from './integration-types';

/** A successfully parsed original, including explicit unsupported/zero-row outcomes. */
export type BiNoticeOutcome = {
  noticeId: string;
  fetchedAt: string;
  unsupported: boolean;
  omittedContracts: number;
  warnings: string[];
};

/** Coverage describes inspected source notices, never inferred market coverage. */
export type BiSourceCoverage = {
  source: 'ted' | 'avropa';
  year?: number;
  page?: number;
  pageSize?: number;
  totalNotices?: number;
  inspectedNotices?: number;
  inspectedNoticeIds?: string[];
  /** Exact original IDs whose prior parsed result was reused on this attempt. */
  reusedNoticeIds?: string[];
  /** Per-original evidence for resumable pages, never failed or unread requests. */
  noticeOutcomes?: BiNoticeOutcome[];
  totalIsExact?: boolean;
  failedNotices?: number;
  unsupportedNotices?: number;
  /** Search hits returned on this page, before individual XML verification. */
  returnedNotices?: number;
  /** Candidates not attempted after a rate limit or the bounded request budget. */
  unreadNotices?: number;
  failedNoticeIds?: string[];
  unreadNoticeIds?: string[];
  /** Contract/lot chains omitted because exact associations could not be verified. */
  omittedContracts?: number;
  hasMore?: boolean;
  nextPage?: number;
  queryUrl?: string;
};

export type BiSourcePage = {
  contracts: BiContract[];
  sources: IntegrationState[];
  warnings: string[];
  fetchedAt: string;
  coverage: BiSourceCoverage;
};
