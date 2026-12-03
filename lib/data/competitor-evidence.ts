import type { MarketRecord } from './integration-types';

export type SupplierEvidenceMatch = { record: MarketRecord; match: 'organisation' | 'name' | 'review' };

function organisationId(value: string) {
  const compact = value.toUpperCase().replace(/[\s\-.:]/g, '');
  if (/^\d{10}$/.test(compact)) return compact;
  if (/^SE\d{10}01$/.test(compact)) return compact.slice(2, 12);
  if (/^SE\d{10}$/.test(compact)) return compact.slice(2);
  if (/^16\d{10}$/.test(compact)) return compact.slice(2);
  return '';
}
const fold = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('sv-SE');

/** Supplementary records never establish a legal-entity merge from a name alone. */
export function supplierEvidence(items: MarketRecord[], supplier: { name: string; id: string }): SupplierEvidenceMatch[] {
  const targetId = organisationId(supplier.id), targetName = fold(supplier.name);
  const bySourceId = new Map<string, SupplierEvidenceMatch>();
  for (const record of items) {
    let match: SupplierEvidenceMatch['match'] | undefined;
    for (const candidate of record.suppliers || []) {
      const candidateId = organisationId(candidate.id);
      if (targetId && candidateId) {
        if (targetId === candidateId) { match = 'organisation'; break; }
        continue; // Same names with conflicting legal identities are different entities.
      }
      if (targetName && targetName === fold(candidate.name)) match = targetId ? 'review' : 'name';
    }
    if (!match) continue;
    const key = `${record.sourceId}:${record.id}`, previous = bySourceId.get(key);
    if (!previous || previous.record.fetchedAt < record.fetchedAt) bySourceId.set(key, { record, match });
  }
  return [...bySourceId.values()].sort((a, b) => {
    if (a.match === 'organisation' && b.match !== 'organisation') return -1;
    if (b.match === 'organisation' && a.match !== 'organisation') return 1;
    const aDate = a.record.endsAt || a.record.awardedAt || a.record.publishedAt || '9999';
    const bDate = b.record.endsAt || b.record.awardedAt || b.record.publishedAt || '9999';
    return aDate.localeCompare(bDate) || a.record.title.localeCompare(b.record.title, 'sv');
  });
}

export function frameworkEndSignal(record: MarketRecord, asOf: string): 'past' | 'within-year' | 'later' | 'unknown' {
  if (record.kind !== 'framework' || !record.endsAt || !/^\d{4}-\d{2}-\d{2}$/.test(record.endsAt) || !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return 'unknown';
  const end = Date.parse(record.endsAt + 'T12:00:00Z'), current = Date.parse(asOf + 'T12:00:00Z');
  if (!Number.isFinite(end) || !Number.isFinite(current) || new Date(end).toISOString().slice(0, 10) !== record.endsAt || new Date(current).toISOString().slice(0, 10) !== asOf) return 'unknown';
  const days = Math.round((end - current) / 86400000);
  return days < 0 ? 'past' : days <= 365 ? 'within-year' : 'later';
}
