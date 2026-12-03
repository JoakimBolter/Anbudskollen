import type { CompetitorAward, CompetitorProfile } from './data/competitor-types';

export type CompetitorSelection = { name: string; id: string; key?: string };
export type SavedCompetitor = CompetitorSelection & { savedAt: string };
export type CompetitorAwardFilters = { query: string; buyer: string; year: string; cpv: string; minValue: string; maxValue: string; includeUnknown: boolean };
export const EMPTY_COMPETITOR_AWARD_FILTERS: CompetitorAwardFilters = { query: '', buyer: '', year: '', cpv: '', minValue: '', maxValue: '', includeUnknown: true };
const foldIdentityName = (name: string) => name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLocaleLowerCase('sv-SE');
const canonicalKey = (key?: string) => typeof key === 'string' && key.length <= 500 && /^(?:org:|name:|unresolved:)[^\u0000-\u001f\u007f]+$/.test(key) ? key : '';
export const competitorKey = (identity: CompetitorSelection) => identity.id ? `org:${identity.id}` : canonicalKey(identity.key) || `name:${foldIdentityName(identity.name)}`;
export const competitorBuyerKey = (buyer: { name?: string; buyer?: string; id?: string; buyerId?: string; key?: string; buyerKey?: string }) => {
  const sourceKey = canonicalKey(buyer.buyerKey) || canonicalKey(buyer.key);
  if (sourceKey) return sourceKey;
  const id = buyer.id || buyer.buyerId;
  return id ? `org:${id}` : `name:${foldIdentityName(buyer.name || buyer.buyer || '')}`;
};
export function cleanCompetitor(value: unknown): CompetitorSelection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const name = typeof item.name === 'string' ? item.name.trim().slice(0, 180) : '';
  const id = typeof item.id === 'string' && /^\d{10}$/.test(item.id) ? item.id : '';
  const key = typeof item.key === 'string' ? canonicalKey(item.key) : '';
  return name || id ? { name, id, key: competitorKey({ name, id, key }) } : null;
}
export function parseCompetitorAmount(value: string): number | null {
  const raw = value.trim().replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!raw) return null;
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return NaN;
  const amount = Number(raw);
  return Number.isFinite(amount) && amount >= 0 ? amount : NaN;
}
export function competitorValueError(minValue: string, maxValue: string): string {
  const min = parseCompetitorAmount(minValue), max = parseCompetitorAmount(maxValue);
  if (Number.isNaN(min) || Number.isNaN(max)) return 'Ange belopp som ett positivt tal i kronor.';
  if (min !== null && max !== null && min > max) return 'Det lägsta beloppet måste vara mindre än eller lika med det högsta.';
  return '';
}
export function filterCompetitorAwards(awards: CompetitorAward[], filters: CompetitorAwardFilters): CompetitorAward[] {
  if (competitorValueError(filters.minValue, filters.maxValue)) return [];
  const query = filters.query.trim().toLocaleLowerCase('sv-SE');
  const min = parseCompetitorAmount(filters.minValue), max = parseCompetitorAmount(filters.maxValue);
  const hasRange = min !== null || max !== null;
  return awards.filter(award => {
    if (query && ![award.title, award.procurementId, award.buyer, ...(award.cpvs || [award.cpv]), award.cpvLabel].join(' ').toLocaleLowerCase('sv-SE').includes(query)) return false;
    if (filters.buyer && competitorBuyerKey(award) !== filters.buyer) return false;
    if (filters.year && String(award.year) !== filters.year) return false;
    if (filters.cpv && !(award.cpvs || [award.cpv]).some(cpv => cpv.startsWith(filters.cpv))) return false;
    const known = typeof award.contractValue === 'number' && Number.isFinite(award.contractValue) && award.currency === 'SEK';
    if (!known) return filters.includeUnknown;
    if (hasRange && min !== null && award.contractValue! < min) return false;
    if (hasRange && max !== null && award.contractValue! > max) return false;
    return true;
  });
}
export type SharedCompetitorBuyer = { id: string; name: string; counts: number[]; supplierCount: number };
export function sharedCompetitorBuyers(profiles: CompetitorProfile[]): SharedCompetitorBuyer[] {
  const buyers = new Map<string, SharedCompetitorBuyer>();
  profiles.forEach((profile, index) => {
    for (const buyer of profile.buyers) {
      if (!/^\d{10}$/.test(buyer.id)) continue;
      const entry = buyers.get(buyer.id) || { id: buyer.id, name: buyer.name, counts: profiles.map(() => 0), supplierCount: 0 };
      entry.counts[index] = buyer.wins;
      buyers.set(buyer.id, entry);
    }
  });
  return [...buyers.values()].map(item => ({ ...item, supplierCount: item.counts.filter(count => count > 0).length }))
    .filter(item => item.supplierCount >= 2)
    .sort((a, b) => b.supplierCount - a.supplierCount || b.counts.reduce((sum, n) => sum + n, 0) - a.counts.reduce((sum, n) => sum + n, 0) || a.name.localeCompare(b.name, 'sv'));
}
export function observedBuyerOverlap(a: CompetitorProfile, b: CompetitorProfile) {
  const aIds = new Set(a.buyers.map(item => item.id).filter(id => /^\d{10}$/.test(id)));
  const bIds = new Set(b.buyers.map(item => item.id).filter(id => /^\d{10}$/.test(id)));
  return { shared: [...aIds].filter(id => bIds.has(id)).length, union: new Set([...aIds, ...bIds]).size, a: aIds.size, b: bIds.size };
}
