import type { IntegrationBatch, IntegrationState } from './integration-types';
import { stockholmWorkbookUrl, stockholmOriginalLinks } from './stockholm-plan-links';
import {
  PLANNING_URLS, foldSourceText, publicLinks,
  parseAvropaFrameworks, parseAvropaPlans, parseAddaPlans, parseStockholmPlans, parseTrafikverketPlans,
  type ParsedSource,
} from './source-parsers';

const MAX_FILE_BYTES = 8 * 1024 * 1024;
const SOURCE_STATES: Record<string, Omit<IntegrationState, 'status' | 'message'>> = {
  'avropa-frameworks': { id: 'avropa-frameworks', label: 'Avropa · ramavtal', url: PLANNING_URLS.avropaFrameworks,
    license: 'CC0', cadence: 'Källan anger månadsvis uppdatering av öppna data.' },
  'avropa-plans': { id: 'avropa-plans', label: 'Avropa · upphandlingsplan', url: PLANNING_URLS.avropaPlans,
    license: 'Publik webb och officiellt RSS-flöde; CC0 gäller ramavtalsfilen, inte automatiskt dessa sidor.' },
  'adda-plans': { id: 'adda-plans', label: 'Adda · IT-upphandlingar', url: PLANNING_URLS.addaPlans,
    license: 'Publik webb; öppen licens eller öppet API har inte verifierats.' },
  'stockholm-plans': { id: 'stockholm-plans', label: 'Stockholms stad · IT-plan', url: PLANNING_URLS.stockholmPlans,
    license: 'Offentligt publicerad planfil; separat öppen licens har inte verifierats.' },
  'trafikverket-plans': { id: 'trafikverket-plans', label: 'Trafikverket · inköpsplan', url: PLANNING_URLS.trafikverketPlans,
    license: 'Offentligt publicerad planfil; separat öppen licens har inte verifierats.', cadence: 'Källans daterade inköpsplan uppdateras normalt månadsvis.' },
};

/** Fixed, official hosts only. No user supplied proxy URL, auth or protected API. */
async function fetchPublicFile(url: string, allowedHosts: string[], accept: string): Promise<Uint8Array> {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:' || !allowedHosts.includes(parsed.hostname)) throw new Error('Källfilens länk pekar inte på en godkänd officiell värd.');
  const response = await fetch(url, { signal: AbortSignal.timeout(18000), headers: { Accept: accept } });
  if (!response.ok) throw new Error(`Källan svarade HTTP ${response.status}${response.status === 403 ? ' (åtkomsten till den publika sidan nekades)' : ''}.`);
  if (response.url && !allowedHosts.includes(new URL(response.url).hostname)) throw new Error('Källan omdirigerade till en oväntad värd.');
  if (Number(response.headers.get('content-length')) > MAX_FILE_BYTES) throw new Error('Källfilen överskrider importens storleksgräns.');
  if (!response.body) throw new Error('Källan svarade utan innehåll.');
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FILE_BYTES) { await reader.cancel(); throw new Error('Källfilen överskrider importens storleksgräns.'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (!total) throw new Error('Källan svarade med en tom fil.');
  const data = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  return data;
}
async function fetchPublicText(url: string, hosts: string[], accept = 'text/html'): Promise<string> {
  return new TextDecoder('utf-8', { fatal: true }).decode(await fetchPublicFile(url, hosts, accept));
}
function successful(id: string, parsed: ParsedSource, fetchedAt: string, message: string, warnings: string[] = []): IntegrationBatch {
  return { items: parsed.items, source: { ...SOURCE_STATES[id], status: 'ok', message,
    fetchedAt, count: parsed.items.length, inspected: parsed.inspected, sourceUpdatedAt: parsed.sourceUpdatedAt }, warnings };
}
async function attempt(id: string, run: (fetchedAt: string) => Promise<IntegrationBatch>): Promise<IntegrationBatch> {
  const fetchedAt = new Date().toISOString();
  try { return await run(fetchedAt); }
  catch (error) {
    const reason = error instanceof Error ? error.message : 'Okänt hämtningsfel.';
    const message = `${SOURCE_STATES[id].label}: ${reason.slice(0, 300)} Inga nya poster kunde verifieras. Öppna källan för manuell kontroll.`;
    return { items: [], source: { ...SOURCE_STATES[id], status: 'error', message, lastAttemptAt: fetchedAt }, warnings: [message] };
  }
}

export function loadAvropaFrameworks(): Promise<IntegrationBatch> {
  return attempt('avropa-frameworks', async fetchedAt => {
    const csv = await fetchPublicText(PLANNING_URLS.avropaCsv, ['www.avropa.se'], 'text/csv');
    const parsed = parseAvropaFrameworks(csv, fetchedAt);
    return successful('avropa-frameworks', parsed, fetchedAt,
      `${parsed.items.length} IT-tjänsteavtal i Avropas CC0-fil. Samma avtal med flera avropsmetoder är sammanfört.`,
      ['Avropa visar ramavtalsleverantörer och giltighetstider. CSV-filen saknar kontraktsvärden, faktiska avropsköpare och tilldelningsdatum. Ett avtalsslut bekräftar inte en kommande upphandling.']);
  });
}

export function loadAvropaPlans(): Promise<IntegrationBatch> {
  return attempt('avropa-plans', async fetchedAt => {
    const [page, feed] = await Promise.allSettled([
      fetchPublicText(PLANNING_URLS.avropaPlans, ['www.avropa.se']),
      fetchPublicText(PLANNING_URLS.avropaRss, ['www.avropa.se'], 'application/rss+xml, application/xml, text/xml'),
    ]);
    if (page.status === 'rejected') throw page.reason;
    let parsed: ParsedSource;
    const warnings = ['Avropas planer är tidiga signaler. Månader och planerade avtalsstarter presenteras med källans datumetiketter, inte som anbudsfrister. Blandade områden som Bemanningstjänster tas endast med när källan uttryckligen nämner en IT-del; hela området ska inte räknas som IT.'];
    let partial = feed.status === 'rejected';
    if (feed.status === 'fulfilled') {
      try { parsed = parseAvropaPlans(page.value, feed.value, fetchedAt); }
      catch {
        // The HTML table remains authoritative for phase/dates if RSS enrichment fails.
        parsed = parseAvropaPlans(page.value, undefined, fetchedAt); partial = true;
      }
    } else parsed = parseAvropaPlans(page.value, undefined, fetchedAt);
    if (partial) warnings.push('Avropas RSS kunde inte läsas. Faser och planering har hämtats från den publika tabellen; RSS-beskrivningar kan saknas.');
    const result = successful('avropa-plans', parsed, fetchedAt,
      `${parsed.items.length} signaler om IT-tjänster från Avropas upphandlingstabell${partial ? '' : ' och RSS'}.`, warnings);
    if (partial) result.source.status = 'partial';
    return result;
  });
}

export function loadAddaPlans(): Promise<IntegrationBatch> {
  return attempt('adda-plans', async fetchedAt => {
    const html = await fetchPublicText(PLANNING_URLS.addaPlans, ['www.adda.se']);
    const parsed = parseAddaPlans(html, fetchedAt);
    return successful('adda-plans', parsed, fetchedAt,
      `${parsed.items.length} tjänste-/konsultposter från Addas offentliga IT-tabell.`,
      ['Adda hämtas från publik HTML. Aktiva DIS avser ansökan om kvalificering; enskilda köp skickas till kvalificerade leverantörer. Datum i kategoritabellen ska stämmas av mot originalannonsen.']);
  });
}

function workbookLink(html: string, base: string, match: (url: string, text: string) => boolean): string {
  const host = new URL(base).hostname;
  const candidates = publicLinks(html, base).filter(link => new URL(link.url).hostname === host && /\.xlsx(?:[?#]|$)/i.test(link.url) && match(link.url, link.text));
  if (!candidates.length) throw new Error('Den officiella sidan saknar en identifierbar aktuell Excel-planfil.');
  // Never silently pick one of several different annual files and suggest complete coverage.
  const distinct = [...new Set(candidates.map(link => link.url))];
  if (distinct.length !== 1) throw new Error('Källan publicerar flera möjliga planfiler. Importens filval behöver uppdateras.');
  return distinct[0];
}

export function loadStockholmPlans(): Promise<IntegrationBatch> {
  return attempt('stockholm-plans', async fetchedAt => {
    const html = await fetchPublicText(PLANNING_URLS.stockholmPlans, ['upphandling.stockholm']);
    const url = stockholmPlanDocument(html);
    const bytes = await fetchPublicFile(url, ['upphandling.stockholm'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const parsed = parseStockholmPlans(bytes, url, fetchedAt);
    parsed.items = parsed.items.map(item => ({ ...item, originalLinks: stockholmOriginalLinks(item.documentUrl) }));
    return successful('stockholm-plans', parsed, fetchedAt,
      `${parsed.inspected} planrader kontrollerade; ${parsed.items.length} tydliga IT-tjänste-/konsultposter importerade. Resterande rader har inte tillräckligt tydligt IT-tjänsteinnehåll för portalens urval.`,
      ['Stockholms plan omfattar förvaltningarnas planerade upphandlingar över 1 miljon kronor; stadens bolag ingår inte. CPV saknas, så tjänsteinnehåll identifieras från rubrik och källkategori. Otydliga rubriker kan därför saknas.']);
  });
}

/** Both official download links and Office viewing links resolve to one source file. */
export function stockholmPlanDocument(html: string): string {
  const files = publicLinks(html, PLANNING_URLS.stockholmPlans).flatMap(link => {
    try { return [stockholmWorkbookUrl(link.url)]; } catch { return []; }
  });
  const unique = [...new Set(files)];
  if (unique.length !== 1) throw new Error('Stockholms planeringssida saknar en entydig aktuell Excel-plan för IT och kommunikation.');
  return unique[0];
}

export function loadTrafikverketPlans(): Promise<IntegrationBatch> {
  return attempt('trafikverket-plans', async fetchedAt => {
    const html = await fetchPublicText(PLANNING_URLS.trafikverketPlans, ['bransch.trafikverket.se']);
    const url = workbookLink(html, PLANNING_URLS.trafikverketPlans,
      (url, text) => /inkopsti[dm]s?plan|inkopstidsplan|inkopstidplan/.test(foldSourceText(`${url} ${text}`)));
    const bytes = await fetchPublicFile(url, ['bransch.trafikverket.se'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const parsed = parseTrafikverketPlans(bytes, url, fetchedAt);
    return successful('trafikverket-plans', parsed, fetchedAt,
      `${parsed.items.length} IT-relevanta planposter, granskade bland ${parsed.inspected} rader i Trafikverkets aktuellt länkade inköpsplan.`,
      ['Trafikverkets datum och kostnader är preliminära. Excel-cellernas datumprecision bevaras; en angiven månad blir inte en påhittad exakt dag. Kostnadsintervall förblir intervall. Planerade DIS visas som planer tills en originalannons bekräftar att kvalificeringen är öppen. Oväntade framtida behov kan saknas i planen.',
        'Trafikverkets CPV-kolumn markerar ingen huvudkod. Poster med både IT-koder och andra koder har blandad omfattning. Kostnadsintervallen och värdefiltret gäller hela planposten, inte ett verifierat värde för IT-delen.']);
  });
}

export async function loadPlanningSources(): Promise<IntegrationBatch[]> {
  return Promise.all([loadAvropaFrameworks(), loadAvropaPlans(), loadAddaPlans(), loadStockholmPlans(), loadTrafikverketPlans()]);
}
