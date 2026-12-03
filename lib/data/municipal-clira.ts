import type { IntegrationBatch, MarketKind, MarketRecord } from './integration-types';
import {
  fetchMunicipalText, municipalBatch, municipalItEvidence, municipalRecord,
  type MunicipalAdapter, type MunicipalMeta, type MunicipalParsed,
} from './municipal-core';
import { htmlSourceText, publicLinks } from './source-parsers';

/** Observed in the municipal portals' public JavaScript on 2026-12-03.
 * This is the unauthenticated public advertisement reader, not the signed-in procurement API.
 * getProcurements: /procurements/externals; baseUrl: https://api.clira.io/api.
 * Public UI onRow links to /upphandlingAd/{external notice id}.
 */
export const CLIRA_EXTERNAL_URL = 'https://api.clira.io/api/procurements/externals';
const PAGE_LIMIT = 6;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
type JsonObject = Record<string, unknown>;
export type CliraMunicipalityConfig = {
  meta: MunicipalMeta;
  officialHosts: readonly string[];
  /** Only IDs already verified in the public payload against the municipality's legal identity. */
  verifiedOrganizationIds?: readonly string[];
  expectedOrgNr?: string;
};
export type CliraSelection = { portalUrl: string; organizationIds: string[]; expectedOrgNr?: string };
export type CliraParsedPage = MunicipalParsed & {
  page: number; lastPage: number; total: number; perPage: number; rowIds: string[];
};

export const CLIRA_MUNICIPAL_CONFIGS: CliraMunicipalityConfig[] = [
  { meta: { id: 'municipal-sollentuna-open', municipalityId: 'sollentuna', municipalityName: 'Sollentuna kommun', phase: 'open', label: 'Sollentuna · Clira-annonser', url: 'https://www.sollentuna.se/upphandling' }, officialHosts: ['www.sollentuna.se'] },
  { meta: { id: 'municipal-vallentuna-open', municipalityId: 'vallentuna', municipalityName: 'Vallentuna kommun', phase: 'open', label: 'Vallentuna · Clira-annonser', url: 'https://www.vallentuna.se/kommun-och-politik/upphandling-och-avtal/pagaende-upphandlingar' }, officialHosts: ['www.vallentuna.se'],
    verifiedOrganizationIds: ['9df9e684-bf5d-4e73-afb5-e8e546ccf5e2'], expectedOrgNr: '2120000027' },
  { meta: { id: 'municipal-nynashamn-open', municipalityId: 'nynashamn', municipalityName: 'Nynäshamns kommun', phase: 'open', label: 'Nynäshamn · Clira-annonser', url: 'https://nynashamn.se/service/naringsliv--foretagande/upphandling-och-inkop' }, officialHosts: ['nynashamn.se', 'www.nynashamn.se'],
    verifiedOrganizationIds: ['019c5260-f48f-70d1-8a2d-b2ec5f21e321'], expectedOrgNr: '2120000233' },
];

function object(value: unknown): JsonObject { return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}; }
function string(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function organisationId(value: unknown): string {
  const raw = string(value).replace(/[\s-]/g, '');
  return /^\d{10}$/.test(raw) ? raw : '';
}
function sourceTimestamp(value: unknown): string | undefined {
  const raw = string(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) return undefined;
  const stamp = Date.parse(raw);
  if (!Number.isFinite(stamp)) return undefined;
  // Date.parse normalizes impossible calendar dates; reject those instead of fixing the source.
  const calendar = Date.parse(`${raw.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(calendar) || new Date(calendar).toISOString().slice(0, 10) !== raw.slice(0, 10)) return undefined;
  return new Date(stamp).toISOString();
}
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error('Cliras offentliga sidmetadata har ändrat format.');
  return value;
}

/** Follow only the municipality's current published provider link. Never run an unfiltered national query. */
export function cliraSelectionFromOfficialPage(html: string, config: CliraMunicipalityConfig): CliraSelection {
  const links = publicLinks(html, config.meta.url).filter(link => {
    const url = new URL(link.url);
    return url.hostname === 'public.clira.io' && url.pathname.replace(/\/$/, '') === '/upphandling' && !url.username && !url.password;
  });
  const distinct = [...new Set(links.map(link => link.url))];
  if (distinct.length !== 1) throw new Error('Kommunens aktuella sida saknar en entydig publik Clira-länk.');
  const url = new URL(distinct[0]);
  const publishedIds = url.searchParams.get('organization_id')?.split(',').filter(Boolean) || [];
  const ids = [...new Set(publishedIds.length ? publishedIds : config.verifiedOrganizationIds || [])];
  if (!ids.length || ids.length > 40 || ids.some(id => !UUID.test(id))) throw new Error('Clira-länken saknar ett verifierat avgränsat organisationsurval. En fritextträff räcker inte för köparmatchning.');
  return { portalUrl: url.href, organizationIds: ids, expectedOrgNr: config.expectedOrgNr };
}

export function cliraPublicPageUrl(selection: CliraSelection, page: number): string {
  if (!Number.isInteger(page) || page < 1 || page > PAGE_LIMIT || !selection.organizationIds.length || selection.organizationIds.some(id => !UUID.test(id))) throw new Error('Ogiltigt offentligt Clira-urval.');
  const url = new URL(CLIRA_EXTERNAL_URL);
  url.searchParams.set('organization_id', selection.organizationIds.join(','));
  url.searchParams.set('page', String(page));
  url.searchParams.set('order_by_value', 'published_at');
  url.searchParams.set('order_by_direction', 'desc');
  return url.href;
}

function procedureKind(procedure: string): MarketKind | null {
  if (['rfi', 'ext-rem'].includes(procedure)) return 'dialogue';
  if (procedure === 'restricted-dis-1') return 'qualification';
  if (['open', 'simple', 'one-step-below', 'restricted', 'selection', 'neg-w-call', 'neg-w-call-step-1', 'restricted-step-1', 'innovation', 'comp-tend', 'comp-dial'].includes(procedure)) return 'open';
  // A call-off, a closed later step, or a voluntary ex-ante notice is not an open invitation.
  return null;
}
const NON_OPEN_PROCEDURES = new Set(['direct', 'neg-wo-call', 'preview', 'oth-single', 'call-off', 'renewed-competition', 'restricted-dis-2', 'neg-w-call-step-2', 'restricted-step-2', 'choice']);
function rawAmount(value: unknown, currency: string): string | undefined {
  const number = typeof value === 'number' ? value : typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? `${new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 2 }).format(number)}${currency ? ` ${currency}` : ''}` : undefined;
}

export function parseCliraPublicPage(payload: unknown, meta: MunicipalMeta, selection: CliraSelection, fetchedAt: string, expectedPage = 1): CliraParsedPage {
  const root = object(payload), pagination = object(root.meta);
  if (!Array.isArray(root.data)) throw new Error('Cliras publika svar saknar en läsbar annonslista.');
  const page = integer(pagination.current_page, 1, 100000), lastPage = integer(pagination.last_page, 1, 100000);
  const perPage = integer(pagination.per_page, 1, 100), total = integer(pagination.total, 0, 1000000);
  if (page !== expectedPage || page > lastPage || lastPage !== Math.max(1, Math.ceil(total / perPage)) || string(pagination.path) !== CLIRA_EXTERNAL_URL) throw new Error('Cliras publika sidindelning kan inte verifieras.');
  const expectedRows = total === 0 ? 0 : page < lastPage ? perPage : total - (page - 1) * perPage;
  if (root.data.length !== expectedRows) throw new Error('Cliras annonsantal stämmer inte med sidmetadata. Underlaget kan ha ändrats under hämtningen.');
  const items: MarketRecord[] = [], rowIds: string[] = [], allowedIds = new Set(selection.organizationIds);
  let unsupported = 0;
  for (const raw of root.data) {
    const row = object(raw), id = string(row.id), title = htmlSourceText(string(row.title));
    if (!UUID.test(id) || !title || !Array.isArray(row.cpvs)) throw new Error('En publik Clira-annons har ändrat identitets- eller klassificeringsformat.');
    if (rowIds.includes(id)) throw new Error('Cliras publika annonslista innehåller upprepade annons-ID:n.');
    rowIds.push(id);
    const procurement = object(row.procurement), organization = object(procurement.organization);
    if (!string(organization.id) || !string(organization.name) || !string(procurement.status)) { unsupported++; continue; }
    if (!allowedIds.has(string(organization.id))) throw new Error('Cliras svar innehåller en köpare utanför kommunens verifierade organisationsurval.');
    const buyerId = organisationId(organization.orgnr);
    if (selection.expectedOrgNr && buyerId !== selection.expectedOrgNr) throw new Error('Cliras organisations-ID kunde inte stämmas av mot kommunens verifierade organisationsnummer.');
    const codes = row.cpvs.map(value => string(object(value).name));
    if (codes.some(code => !/^\d{8}$/.test(code))) throw new Error('Cliras publika CPV-format har ändrats.');
    if (string(procurement.status) !== 'active' || row.is_hidden === true) continue;
    // Product/construction notices do not become IT services through a secondary code.
    const contractType = string(procurement.type);
    if (contractType && contractType !== 'services') continue;
    const description = htmlSourceText(string(row.description));
    const evidence = municipalItEvidence(`${title}. ${description}`, codes);
    if (!evidence) continue;
    const procedure = string(procurement.procedure) || string(row.type), kind = procedureKind(procedure);
    if (!kind) { if (!NON_OPEN_PROCEDURES.has(procedure)) unsupported++; continue; }
    const applicationStep = /step-1$/.test(procedure) && procedure !== 'restricted-dis-1';
    const rawDeadline = applicationStep ? procurement.request_end_date || procurement.bid_end_date || row.end_date : procurement.bid_end_date || row.end_date;
    const deadline = sourceTimestamp(rawDeadline), publishedAt = sourceTimestamp(row.published_at);
    if (rawDeadline && !deadline || row.published_at && !publishedAt) { unsupported++; continue; }
    if (deadline && Date.parse(deadline) <= Date.parse(fetchedAt) || publishedAt && Date.parse(publishedAt) > Date.parse(fetchedAt)) continue;
    if (!deadline && kind !== 'qualification') { unsupported++; continue; }
    const currency = /^[A-Z]{3}$/.test(string(row.currency)) ? string(row.currency) : '';
    const amount = rawAmount(row.value, currency), sourceUrl = `https://public.clira.io/upphandlingAd/${id}`;
    const reference = string(row.owner_specific_id) || string(procurement.owner_specific_id);
    const timing = kind === 'dialogue' ? 'RFI eller extern remiss: tidsfristen avser svar i dialogen.'
      : kind === 'qualification' ? 'Tidsfristen avser ansökan till ett dynamiskt inköpssystem; enskilda avrop publiceras inte som öppna affärer här.'
      : applicationStep ? 'Ansökningsfas i ett förfarande med flera steg. Kontrollera sista ansökningsdag och kvalificeringskrav i originalannonsen.'
      : 'Tidsfrist enligt den publicerade annonsen. Kontrollera originalet för kompletteringar.';
    items.push(municipalRecord(meta, fetchedAt, {
      title, description, kind, buyer: string(organization.name), buyerId, cpv: [...new Set(codes)], itEvidence: evidence,
      noticeId: id, procurementId: UUID.test(string(procurement.id)) ? string(procurement.id) : undefined,
      sourceUrl, publishedAt, deadline,
      value: null, valueScope: 'unknown', currency,
      valueText: amount ? `Källans belopp: ${amount}. Värdetypen är inte verifierad.` : undefined,
      scopeNote: amount ? 'Det publika beloppsfältet skiljer inte verifierat mellan uppskattning, ramavtalstak och andra värden. Beloppet används därför inte som uppskattat affärsvärde i filtreringen.' : undefined,
      dateNote: `${timing} Källans tidszon: ${string(row.timezone) || string(procurement.timezone) || 'ej angiven'}.`,
      originalLinks: [{ label: 'Originalannons och upphandlingsdokument', url: sourceUrl }, { label: 'Kommunens inköpssida', url: meta.url }, { label: 'Kommunens anvisade annonsportal', url: selection.portalUrl }],
      details: [
        ...(reference ? [{ label: 'Diarie-/referensnummer i källan', value: reference }] : []),
        { label: 'Förfarande i källan', value: procedure },
        { label: 'Upphandlingsfas', value: timing },
        ...(amount ? [{ label: 'Källans beloppsfält – värdetyp ej verifierad', value: amount }] : []),
        { label: 'Hämta dokument', value: 'Öppna originalannonsen för publicerade upphandlingsdokument. Inloggning kan krävas för frågor, bevakning och anbud. Begär eventuella kompletterande handlingar eller tilldelningsbeslut hos den angivna köparen med diarienumret.' },
      ],
    }));
  }
  return { items, inspected: root.data.length, page, lastPage, total, perPage, rowIds,
    partial: unsupported > 0,
    warnings: unsupported ? [`${unsupported} Clira-poster kunde inte verifieras till köpare, tidsfrist eller en öppen upphandlingsfas och ingår inte i urvalet.`] : [],
  };
}

type CliraLoadOptions = { fetchText?: typeof fetchMunicipalText; now?: string };
export function loadCliraMunicipality(config: CliraMunicipalityConfig, options: CliraLoadOptions = {}): Promise<IntegrationBatch> {
  const reader = options.fetchText || fetchMunicipalText;
  return municipalBatch(config.meta, async () => {
    const fetchedAt = options.now || new Date().toISOString();
    const official = await reader(config.meta.url, config.officialHosts);
    const selection = cliraSelectionFromOfficialPage(official, config);
    const readPage = async (page: number) => {
      const body = await reader(cliraPublicPageUrl(selection, page), ['api.clira.io'], 'application/json');
      let payload: unknown;
      try { payload = JSON.parse(body); } catch { throw new Error('Cliras offentliga annonslista svarade inte med JSON.'); }
      return parseCliraPublicPage(payload, config.meta, selection, fetchedAt, page);
    };
    const first = await readPage(1), pages = [first];
    const limit = Math.min(first.lastPage, PAGE_LIMIT);
    const rest = await Promise.allSettled(Array.from({ length: limit - 1 }, (_, index) => readPage(index + 2)));
    for (const result of rest) {
      if (result.status === 'rejected') throw result.reason;
      const page = result.value;
      if (page.total !== first.total || page.lastPage !== first.lastPage || page.perPage !== first.perPage) throw new Error('Cliras annonsurval ändrades under hämtningen. Försök igen.');
      pages.push(page);
    }
    const ids = pages.flatMap(page => page.rowIds);
    if (new Set(ids).size !== ids.length) throw new Error('Clira returnerade samma annons på flera sidor. Fullständig sidläsning kunde inte verifieras.');
    const truncated = first.lastPage > PAGE_LIMIT;
    return { items: pages.flatMap(page => page.items), inspected: ids.length,
      partial: truncated || pages.some(page => page.partial),
      warnings: [...pages.flatMap(page => page.warnings || []), ...(truncated ? [`Endast de första ${PAGE_LIMIT} sidorna (${ids.length} av ${first.total} annonser) ingår. Källan har fler annonser än det avgränsade uttaget.`] : [])],
    };
  }, ['Clira läses via den offentliga annonsportalens observerade JSON-flöde utan inloggning. Ett generellt öppet API-avtal eller en öppen datalicens har inte verifierats.']);
}

export const CLIRA_MUNICIPAL_ADAPTERS: MunicipalAdapter[] = CLIRA_MUNICIPAL_CONFIGS.map(config => ({ ...config.meta, load: () => loadCliraMunicipality(config) }));
