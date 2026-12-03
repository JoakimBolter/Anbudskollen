import { cached } from './cache';

const ORIGIN = 'https://catalog.upphandlingsmyndigheten.se';
const SOURCE_INFORMATION_URL = 'https://www.upphandlingsmyndigheten.se/om-oss/var-oppna-data/';
const PAGE_SIZE = 50;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export const UHM_SOURCE_DATASETS = {
  '582c2145-af7d-4eb5-a02d-dffd60585ff0': {
    kind: 'winners', title: 'Vinnande leverantörer',
    description: 'Kontrakterade leverantörer i efterannonserade upphandlingar.',
    grain: 'En rad avser en kontrakterad leverantör på ett anbudsområde. Flera rader kan tillhöra samma upphandling.',
    firstColumn: 'anbudsområdes-id',
  },
  '14137f50-c74a-4502-8814-75bf1dbe2a04': {
    kind: 'bids', title: 'Antal anbud',
    description: 'Rapporterade anbud i efterannonserade upphandlingar.',
    grain: 'En rad avser ett anbudsområde. Antalet anbud är inte antalet vinnande leverantörer.',
    firstColumn: 'år',
  },
  'a616c14a-3068-407f-a591-f1e2f142e1d2': {
    kind: 'values', title: 'Kontrakterade värden',
    description: 'Rapporterat kontrakterat värde för efterannonserade upphandlingar.',
    grain: 'Beloppet avser hela upphandlingen och kan omfatta flera anbudsområden, leverantörer och optioner. Det är inte en enskild leverantörs omsättning.',
    firstColumn: 'upphandlings-id',
  },
} as const;

type DatasetId = keyof typeof UHM_SOURCE_DATASETS;
export type UhmSourceRow = Record<string, string>;
export type UhmSourceResult = {
  dataset: { id: string; kind: 'winners' | 'bids' | 'values'; title: string; description: string; grain: string };
  rows: UhmSourceRow[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  fetchedAt: string;
  sourceUrl: string;
  sourceInformationUrl: string;
  period: string;
  filters: { label: string; value: string }[];
  warnings: string[];
};

export class SourceInputError extends Error {}

const ALLOWED_FIELDS = new Set([
  'huvudsaklig cpv-kod', 'år', 'upphandlings-id', 'anbudsområdes-id',
  'namn för köpare', 'organisationsnummer för köpare',
  'namn för leverantör', 'organisationsnummer för leverantör',
  'upphandlingens titel', 'annonsdatabas', 'typ av avtal', 'kontrakterad',
]);

function normalizedKey(value: string) { return value.replace(/^\uFEFF/, ''); }

// The competitor reader queries five standard spellings of the same Swedish
// organisation number. Accept that exact generated expression only, never a
// general regex or a union of different legal entities.
function equivalentOrganisationFilter(value: string): string | null {
  const id = value.match(/^\^\(\?:(\d{10})\|/)?.[1];
  if (!id) return null;
  const expected = `^(?:${id}|${id.slice(0, 6)}-${id.slice(6)}|SE${id}|SE${id}01|16${id})$`;
  return value === expected ? id : null;
}

// App-generated UHM filters contain literal text, optional anchors and (?i).
// Do not accept arbitrary regular expressions in the public source reader.
function isLiteralFilter(value: string) {
  let text = value.replace(/^\(\?i\)/, '').replace(/^\^/, '').replace(/\$$/, '');
  text = text.replace(/\\[.*+?^${}()|\[\]\\]/g, '');
  return text.length <= 300 && !/[.*+?^${}()|\[\]\\\u0000-\u001f\u007f]/.test(text);
}

function displayFilter(value: string) {
  return value.replace(/^\(\?i\)/, '').replace(/^\^/, '').replace(/\$$/, '').replace(/\\([.*+?^${}()|\[\]\\])/g, '$1');
}

/** Fixed-origin, fixed-dataset reader. Never fetch a user-selected arbitrary URL. */
export function validateUhmSource(source: string, page = 1) {
  if (!source || source.length > 6000) throw new SourceInputError('Källänken saknas eller är för lång. Öppna källunderlaget från en tilldelning i Anbudskollen.');
  if (!Number.isInteger(page) || page < 1 || page > 10000) throw new SourceInputError('Sidnumret måste vara mellan 1 och 10 000.');
  let input: URL;
  try { input = new URL(source); } catch { throw new SourceInputError('Källänken är inte en giltig webbadress.'); }
  const match = input.pathname.match(/^\/rowstore\/dataset\/([a-f0-9-]+)\/json$/);
  if (input.origin !== ORIGIN || input.username || input.password || input.port || input.hash || !match || !(match[1] in UHM_SOURCE_DATASETS)) {
    throw new SourceInputError('Endast de tre godkända datamängderna från Upphandlingsmyndigheten kan visas här.');
  }
  const id = match[1] as DatasetId;
  const dataset = UHM_SOURCE_DATASETS[id];
  const params = new URLSearchParams();
  const filters: { label: string; value: string }[] = [];
  const seen = new Set<string>();
  let cpv = '^72';
  let period = '2021–2025';
  for (const [rawKey, value] of input.searchParams) {
    const key = normalizedKey(rawKey);
    if (seen.has(key)) throw new SourceInputError('Källänken innehåller dubbla filter. Öppna länken igen från Anbudskollen.');
    seen.add(key);
    if (key === '_offset' || key === '_limit') {
      const maximum = key === '_limit' ? 500 : 500000;
      if (!/^\d{1,6}$/.test(value) || Number(value) > maximum || (key === '_limit' && Number(value) < 1)) throw new SourceInputError('Källänken innehåller en ogiltig sidindelning.');
      continue; // This readable view starts at page one and always limits each response to 50 records.
    }
    const orgVariantId = ['organisationsnummer för köpare', 'organisationsnummer för leverantör'].includes(key) ? equivalentOrganisationFilter(value) : null;
    if (!ALLOWED_FIELDS.has(key) || !value || value.length > 300 || (!isLiteralFilter(value) && !orgVariantId)) throw new SourceInputError('Källänken innehåller ett ogiltigt sökfilter. Öppna källunderlaget från Anbudskollen.');
    if (key === 'huvudsaklig cpv-kod') {
      if (!/^\^72\d{0,6}\$?$/.test(value)) throw new SourceInputError('Källunderlaget är avgränsat till IT-tjänster och IT-konsulter med huvud-CPV 72.');
      cpv = value;
      continue;
    }
    if (key === 'år') {
      if (!/^\^?20\d{2}\$?$/.test(value)) throw new SourceInputError('Årsfiltret måste avse ett enskilt annonseringsår.');
      period = displayFilter(value);
    }
    const sourceKey = key === dataset.firstColumn ? '\uFEFF' + key : key;
    params.set(sourceKey, value);
    filters.push({ label: key, value: orgVariantId ? `${orgVariantId} (samma nummer i olika skrivsätt)` : displayFilter(value) });
  }
  // Inject the IT scope even when an individual award/value source link omitted it.
  params.set('huvudsaklig cpv-kod', cpv);
  filters.unshift({ label: 'huvudsaklig CPV-kod', value: displayFilter(cpv) + (cpv.endsWith('$') ? '' : '…') });
  params.set('_offset', String((page - 1) * PAGE_SIZE));
  params.set('_limit', String(PAGE_SIZE));
  return { id, dataset, page, period, filters, sourceUrl: `${ORIGIN}/rowstore/dataset/${id}/json?${params}` };
}

async function boundedJson(response: Response): Promise<unknown> {
  if (Number(response.headers.get('content-length') || 0) > MAX_RESPONSE_BYTES) throw new Error('Upphandlingsmyndighetens svar var större än förväntat. Försök med en mer avgränsad sökning.');
  if (!response.body) throw new Error('Upphandlingsmyndigheten returnerade ett tomt svar.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Upphandlingsmyndighetens svar var större än förväntat. Försök med en mer avgränsad sökning.');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } finally { reader.releaseLock(); }
  try { return JSON.parse(text); } catch { throw new Error('Upphandlingsmyndigheten returnerade ett oväntat dataformat.'); }
}

export async function readUhmSource(source: string, page = 1): Promise<UhmSourceResult> {
  const validated = validateUhmSource(source, page);
  return cached(`uhm-readable:v1:${validated.sourceUrl}`, async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(validated.sourceUrl, {
        headers: { Accept: 'application/json' }, redirect: 'manual', signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) throw new Error('Upphandlingsmyndighetens datakälla försökte omdirigera anropet. Omdirigeringar följs inte.');
      if (!response.ok) throw new Error(`Upphandlingsmyndighetens API svarade med HTTP ${response.status}. Försök igen om en stund.`);
      const data = await boundedJson(response) as { results?: unknown; resultCount?: unknown };
      if (!Array.isArray(data?.results) || data.results.length > PAGE_SIZE || typeof data.resultCount !== 'number' || !Number.isInteger(data.resultCount) || data.resultCount < 0) throw new Error('Upphandlingsmyndigheten returnerade ett oväntat dataformat.');
      const rows = data.results.map((row): UhmSourceRow => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Upphandlingsmyndigheten returnerade ett oväntat radformat.');
        const fields = Object.entries(row);
        if (fields.length > 150 || fields.some(([key, value]) => key.length > 200 || !['string', 'number'].includes(typeof value) && value !== null)) throw new Error('Upphandlingsmyndigheten returnerade ett oväntat fältformat.');
        const normalized = Object.fromEntries(fields.map(([key, value]) => [normalizedKey(key), String(value ?? '').trim()]));
        if (!/^72\d{6}(?:\D|$)/.test(normalized['huvudsaklig cpv-kod'] || '')) throw new Error('Källsvaret innehöll en rad utanför avgränsningen till IT-tjänster. Inga uppgifter visas.');
        return normalized;
      });
      return {
        dataset: { id: validated.id, kind: validated.dataset.kind, title: validated.dataset.title, description: validated.dataset.description, grain: validated.dataset.grain },
        rows, total: data.resultCount, page, pageSize: PAGE_SIZE,
        hasMore: (page - 1) * PAGE_SIZE + rows.length < data.resultCount,
        fetchedAt: new Date().toISOString(), sourceUrl: validated.sourceUrl,
        sourceInformationUrl: SOURCE_INFORMATION_URL, period: validated.period, filters: validated.filters,
        warnings: [
          'År avser annonseringsår. Annonsdatum är ursprungsannonsens publiceringsdatum, inte datumet för tilldelningsbeslutet.',
          validated.dataset.grain,
          'Uppgifter som inte rapporterats visas som saknade. Noll kronor visas endast när källan faktiskt anger noll.',
        ],
      };
    } catch (error) {
      if (controller.signal.aborted) throw new Error('Upphandlingsmyndighetens API tog för lång tid att svara. Försök igen.');
      throw error;
    } finally { clearTimeout(timeout); }
  }, 300000);
}
