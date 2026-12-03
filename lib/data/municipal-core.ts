import type { IntegrationBatch, MarketRecord } from './integration-types';
import { foldSourceText, isItServiceText } from './source-parsers';
import { marketRecordYears } from './market-filter';

export type MunicipalAdapter = {
  id: string;
  municipalityId: string;
  municipalityName?: string;
  phase: 'open' | 'planned';
  phases?: ('open' | 'planned')[];
  label: string;
  url: string;
  load: () => Promise<IntegrationBatch>;
};
export type MunicipalMeta = Omit<MunicipalAdapter, 'load'>;
export type MunicipalParsed = { items: MarketRecord[]; inspected: number; sourceUpdatedAt?: string; warnings?: string[]; partial?: boolean };

const MAX_BYTES = 8 * 1024 * 1024;
const ALLOWED_REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** Fixed known public hosts only; no cookies, credentials or arbitrary proxy input. */
export async function fetchMunicipalDocument(url: string, allowedHosts: readonly string[], accept = 'text/html'): Promise<{ bytes: Uint8Array; url: string; contentType: string }> {
  let current = url;
  for (let redirects = 0; redirects < 4; redirects++) {
    const parsed = new URL(current);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port || !allowedHosts.includes(parsed.hostname)) throw new Error('Källan pekar inte på en verifierad offentlig värd.');
    const response = await fetch(parsed.href, { redirect: 'manual', signal: AbortSignal.timeout(18000), headers: { Accept: accept } });
    if (ALLOWED_REDIRECTS.has(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('Källans omdirigering saknar adress.');
      current = new URL(location, parsed).href;
      continue;
    }
    if (!response.ok) throw new Error(`Kommunens källsida svarade HTTP ${response.status}.`);
    if (Number(response.headers.get('content-length')) > MAX_BYTES || !response.body) throw new Error('Källans innehåll saknas eller överskrider storleksgränsen.');
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_BYTES) { await reader.cancel(); throw new Error('Källfilen överskrider storleksgränsen.'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    if (!length) throw new Error('Källan svarade med tomt innehåll.');
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { bytes, url: parsed.href, contentType: response.headers.get('content-type') || '' };
  }
  throw new Error('Källsidan omdirigerade för många gånger.');
}
export async function fetchMunicipalText(url: string, hosts: readonly string[], accept = 'text/html'): Promise<string> {
  const result = await fetchMunicipalDocument(url, hosts, accept);
  if (result.contentType && !/(?:text\/|application\/(?:xhtml\+xml|xml|json))/i.test(result.contentType)) throw new Error('Källan svarade inte med ett läsbart textformat.');
  const encoding = /charset\s*=\s*["']?(windows-1252|iso-8859-1)/i.test(result.contentType) ? 'windows-1252' : 'utf-8';
  return new TextDecoder(encoding).decode(result.bytes);
}
export async function fetchMunicipalBytes(url: string, hosts: readonly string[], accept = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'): Promise<Uint8Array> {
  return (await fetchMunicipalDocument(url, hosts, accept)).bytes;
}
export function municipalStableId(sourceId: string, parts: string[]) {
  const text = parts.join('\u001f'); let first = 2166136261, second = 5381;
  for (let index = 0; index < text.length; index++) { first = Math.imul(first ^ text.charCodeAt(index), 16777619); second = Math.imul(second, 33) ^ text.charCodeAt(index); }
  return `${sourceId}:${(first >>> 0).toString(16)}${(second >>> 0).toString(16)}`;
}
export function municipalItEvidence(text: string, cpvs: string[] = []): MarketRecord['itEvidence'] | null {
  const codes = [...new Set(cpvs.filter(code => /^\d{8}$/.test(code)))];
  const it = codes.filter(code => code.startsWith('72'));
  if (it.length) return { kind: 'cpv', text: `Publicerade IT-koder: ${it.join(', ')}. Kodernas ordning tolkas inte som huvudklassificering.` };
  const folded = foldSourceText(text);
  const explicitService = isItServiceText(text)
    || /\bserverdrift\b|\bwebbutveckling\b|\bwebbyra\b|\b(?:elektronisk|digital)\s+(?:underskrift|signering)s?tjanst|\bsigneringstjanst\b|\bruttoptimering.*\btjanst\b|\bit-sakerhetsovervakning/.test(folded)
    || /\b(?:upphandlingssystem|it-system|programvara|applikation)\s+som\s+(?:en\s+)?tjanst\b|\bdrift\s+av\s+webbplatser\b|\b(?:konsultstod|support|vidareutveckling)\b.*\b(?:cms-verktyg|webbplatser|webbpubliceringsverktyg)\b/.test(folded);
  if (/\b(?:licens(?:er)?|hardvara|skrivare|datorer|skrivarpartner)\b/.test(folded) && !explicitService) return null;
  if (explicitService) {
    return { kind: 'text', text: `IT-tjänst enligt källans rubrik/beskrivning: ${text.trim().slice(0, 700)}` };
  }
  return null;
}
export function municipalRecord(meta: MunicipalMeta, fetchedAt: string, input: Partial<MarketRecord> & Pick<MarketRecord, 'title' | 'kind' | 'itEvidence'>): MarketRecord {
  const municipalityName = meta.municipalityName || meta.label.split(' · ')[0];
  const sourceUrl = input.sourceUrl || meta.url;
  return {
    id: municipalStableId(meta.id, [input.procurementId || input.noticeId || input.title, sourceUrl]),
    sourceId: meta.id, sourceLabel: meta.label, sourceUrl,
    buyer: municipalityName, buyerId: '', description: '', cpv: [],
    value: null, currency: '', valueScope: 'unknown', fetchedAt,
    municipalityId: meta.municipalityId, municipalityName, discoveryUrl: meta.url,
    sourceYears: marketRecordYears(input),
    ...input,
  };
}
export async function municipalBatch(meta: MunicipalMeta, load: () => Promise<MunicipalParsed>, warnings: string[] = []): Promise<IntegrationBatch> {
  const fetchedAt = new Date().toISOString();
  try {
    const result = await load();
    if (!Number.isInteger(result.inspected) || result.inspected < 0 || !Array.isArray(result.items)) throw new Error('Kommunens källa har ändrat dataformat.');
    const items = [...new Map(result.items.map(item => [item.id, { ...item, municipalityId: meta.municipalityId, municipalityName: item.municipalityName || meta.municipalityName || meta.label.split(' · ')[0], discoveryUrl: item.discoveryUrl || meta.url }])).values()];
    return { items, source: { id: meta.id, label: meta.label, url: meta.url, status: result.partial ? 'partial' : 'ok', fetchedAt, count: items.length, inspected: result.inspected, sourceUpdatedAt: result.sourceUpdatedAt,
      message: `${result.inspected} källposter kontrollerade; ${items.length} IT-poster i underlaget. ${items.length && items.every(item => item.kind === 'signal') ? 'Registeruppgifter med oklar upphandlingsfas. Datumen är inte bekräftade anbudsfrister eller avtalsperioder.' : meta.phase === 'planned' ? 'Planering kan ändras och är inte en bekräftad öppen anbudstävling.' : 'Kontrollera status, dokument och tidsfrister i originalannonsen.'}`,
      license: 'Publikt publicerat kommunalt underlag eller kommunens anvisade annonslista. Ingen generell öppen datalicens har verifierats.' }, warnings: [...warnings, ...(result.warnings || [])] };
  } catch (error) {
    return { items: [], source: { id: meta.id, label: meta.label, url: meta.url, status: 'error', lastAttemptAt: fetchedAt,
      message: error instanceof Error ? error.message.slice(0, 260) : 'Kommunens underlag kunde inte läsas.' }, warnings: ['Hämtningen misslyckades. Det betyder inte att kommunen saknar IT-upphandlingar.'] };
  }
}
