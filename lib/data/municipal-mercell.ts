import type { IntegrationBatch, MarketKind, MarketRecord } from './integration-types';
import {
  fetchMunicipalText, municipalBatch, municipalItEvidence, municipalRecord,
  type MunicipalAdapter, type MunicipalMeta, type MunicipalParsed,
} from './municipal-core';
import { foldSourceText, htmlSourceText, isoSourceDate } from './source-parsers';

/** Observed on the supplied public organization pages on 2026-12-03.
 * search_management/4557.24ad3fdfdb96a438.js exposes the no-auth buyer-page and search readers;
 * 8813.6688a737e391fa09.js passes profile.registryNumbers to BuyerOrganizationIds;
 * 6803.6575b8290d6407e7.js defines buyer_organization_ids and
 * 9083.a928a5163c4dd374.js encodes a facet as field + ':' + values.join(',').
 * No paid API, session token, challenge bypass or direct Kommers extraction is used.
 */
export const MERCELL_PUBLIC_SEARCH = 'https://search-service-api.discover.app.mercell.com/public/api/v1/search';
export const MERCELL_PUBLIC_BUYERS = 'https://user-service.discover.app.mercell.com/public/api/v1/buyer-page';
const PAGE_SIZE = 200;
const PAGE_LIMIT = 5;
const REGISTRY_ID = /^SE-\d{10}$/;
type ObjectValue = Record<string, unknown>;
export type MercellMunicipalityConfig = {
  meta: MunicipalMeta;
  registryNumber: string;
  buyerNames: readonly string[];
  profileSlug?: string;
  profileTitle?: string;
  supplementary?: boolean;
};
export type MercellMunicipalPage = MunicipalParsed & {
  page: number; perPage: number; total: number; lastPage: number; rowIds: string[];
};

function config(id: string, name: string, registryNumber: string, official: string, profileSlug?: string, profileTitle?: string, supplementary = false): MercellMunicipalityConfig {
  const buyerName = id === 'solna' ? 'Solna stad' : `${name}${id === 'danderyd' ? 's' : ''} kommun`;
  return {
    meta: { id: `municipal-${id}-mercell-open`, municipalityId: id, municipalityName: buyerName, phase: 'open', label: `${name} · ${supplementary ? 'komplement via Mercell' : 'Mercell-annonser'}`, url: official },
    registryNumber, buyerNames: [buyerName], profileSlug, profileTitle, supplementary,
  };
}
/** Exact registry IDs were checked against the public buyer profile or an official municipal page.
 * A municipal filter can include a coordinated purchase by another authority; it never replaces that buyer.
 */
export const MERCELL_MUNICIPAL_CONFIGS: MercellMunicipalityConfig[] = [
  config('jarfalla', 'Järfälla', 'SE-2120000043', 'https://www.jarfalla.se/foretagochnaringsliv/startaochdrivaforetag/blileverantortilljarfallakommun.4.897687319613c51ae66ccd5.html', 'jarfalla_kommun', 'Järfälla kommun'),
  config('danderyd', 'Danderyd', 'SE-2120000126', 'https://www.danderyd.se/naringsliv/upphandling-och-inkop2/', 'danderyds_kommun', 'Danderyds kommun'),
  config('haninge', 'Haninge', 'SE-2120000084', 'https://www.haninge.se/naringsliv-och-foretag/upphandling/', 'haninge_kommun', 'Haninge kommun'),
  config('solna', 'Solna', 'SE-2120000183', 'https://www.solna.se/naringsliv/bli-leverantor-till-solna-stad', 'solna_stads_upphandlingar', 'Solna stads upphandlingar'),
  config('tyreso', 'Tyresö', 'SE-2120000092', 'https://www.tyreso.se/foretagare/upphandling--inkop/for-anbudsgivare.html', 'tyreso_kommun', 'Tyresö kommun'),
  config('botkyrka', 'Botkyrka', 'SE-2120002882', 'https://www.botkyrka.se/naringsliv-och-foretag/upphandlingar-och-inkop', 'botkyrka_kommun', 'Botkyrka kommun', true),
  config('upplands-vasby', 'Upplands Väsby', 'SE-2120000019', 'https://www.upplandsvasby.se/jobb-och-foretagande/upphandling-och-inkop/upphandlingar', 'upplands_vasby_kommuns_upphandlingar', 'Upplands Väsby kommuns upphandlingar', true),
  config('nacka', 'Nacka', 'SE-2120000167', 'https://www.nacka.se/naringsliv-foretag/upphandling-och-inkop/bli-leverantor-till-nacka-kommun/lamna-anbud/', undefined, undefined, true),
  config('upplands-bro', 'Upplands-Bro', 'SE-2120000100', 'https://www.upplands-bro.se/foretagare-och-naringsliv/upphandling.html', undefined, undefined, true),
  config('varmdo', 'Värmdö', 'SE-2120000035', 'https://www.varmdo.se/jobbochforetagande/foretagare/foretagare/upphandlingochinkop.4.38bac56168c8a32a9c4fcad.html', undefined, undefined, true),
];

function object(value: unknown): ObjectValue { return value && typeof value === 'object' && !Array.isArray(value) ? value as ObjectValue : {}; }
function string(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
function clean(value: unknown): string { return htmlSourceText(string(value)); }
function integer(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) throw new Error('Mercells offentliga sidmetadata har ändrat format.');
  return value;
}
function sourceDate(value: unknown): string | undefined {
  const raw = string(value);
  if (!isoSourceDate(raw)) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw) || !Number.isFinite(Date.parse(raw))) return undefined;
  return new Date(raw).toISOString();
}
function deadlinePassed(deadline: string | undefined, now: string): boolean {
  if (!deadline) return false;
  return /^\d{4}-\d{2}-\d{2}$/.test(deadline)
    ? deadline < new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' })
    : Date.parse(deadline) <= Date.parse(now);
}

export function mercellMunicipalPageUrl(registryNumbers: readonly string[], page: number): string {
  if (!registryNumbers.length || registryNumbers.length > 10 || registryNumbers.some(id => !REGISTRY_ID.test(id)) || !Number.isInteger(page) || page < 1 || page > PAGE_LIMIT) throw new Error('Ogiltigt verifierat Mercell-köparurval.');
  const url = new URL(MERCELL_PUBLIC_SEARCH);
  url.searchParams.set('filter', `buyer_organization_ids:${[...new Set(registryNumbers)].join(',')}`);
  url.searchParams.set('pageSize', String(PAGE_SIZE));
  url.searchParams.set('page', String(page));
  return url.href;
}
export function mercellMunicipalSourceUrl(settings: MercellMunicipalityConfig): string {
  return settings.profileSlug ? `https://app.mercell.com/org/${settings.profileSlug}/` : mercellMunicipalPageUrl([settings.registryNumber], 1);
}
export function parseMercellBuyerProfile(payload: unknown, settings: MercellMunicipalityConfig): string[] {
  const profile = object(payload);
  if (!settings.profileTitle || foldSourceText(clean(profile.title)) !== foldSourceText(settings.profileTitle)
    || !Array.isArray(profile.registryNumbers) || profile.registryNumbers.length !== 1 || profile.registryNumbers[0] !== settings.registryNumber) {
    throw new Error('Mercells organisationsprofil matchar inte kommunens verifierade namn och organisationsnummer.');
  }
  return [settings.registryNumber];
}

function phase(row: ObjectValue, title: string): MarketKind | null | undefined {
  const type = string(row.docTypeCode), status = string(row.tenderStatus);
  if (/Award|VoluntaryExAnte|Cancellation|Cancel|Modification|ContractChange/i.test(type)
    || ['Cancelled', 'DeadlinePassed', 'Awarded', 'AwardedNotAllLots', 'AwardDecisionMade'].includes(status)) return null;
  if (type === 'RequestForInformation' || type === 'MarketConsultation') return 'dialogue';
  if (row.boppCategory === 'UpcomingTenders' || ['PriorInformation', 'Planning'].includes(type)) return 'planned';
  if (!['Open', 'OpenNotAllLots', 'NoTimeLimit'].includes(status) || !['Contract', 'ContractLov', 'DirectProcurement'].includes(type)) return undefined;
  const heading = foldSourceText(title);
  if (type === 'ContractLov' || /\bdynamiskt inkopssystem\b|\bauktorisationssystem\b|^dis\b/.test(heading)) return 'qualification';
  return 'open';
}

/** The public buyer filter indicates association with this municipal feed, not the legal identity of every buyer. */
export function parseMercellMunicipalPage(payload: unknown, settings: MercellMunicipalityConfig, fetchedAt: string, expectedPage = 1): MercellMunicipalPage {
  const root = object(payload);
  if (!Array.isArray(root.results)) throw new Error('Mercells offentliga svar saknar en läsbar annonslista.');
  const page = integer(root.page, 1, 100000), perPage = integer(root.pageSize, 1, PAGE_SIZE), total = integer(root.numRes, 0, 1000000);
  const lastPage = Math.max(1, Math.ceil(total / perPage));
  if (page !== expectedPage || page > lastPage || perPage !== PAGE_SIZE) throw new Error('Mercells sidindelning matchar inte det avgränsade köparurvalet.');
  const expectedRows = total === 0 ? 0 : page < lastPage ? perPage : total - (page - 1) * perPage;
  if (root.results.length !== expectedRows) throw new Error('Mercells annonsantal stämmer inte med sidmetadata. Underlaget kan ha ändrats.');
  const failedShards = integer(root.failedShards, 0, 10000);
  const items: MarketRecord[] = [], rowIds: string[] = [];
  let unsupported = 0;
  for (const raw of root.results) {
    const row = object(raw), id = String(row.id ?? ''), title = clean(row.title), buyer = clean(row.authority);
    if (!/^-?\d+$/.test(id) || !title || !buyer || !Array.isArray(row.cpvCodes)) throw new Error('En Mercell-annons har ändrat identitets- eller klassificeringsformat.');
    if (rowIds.includes(id)) throw new Error('Mercells offentliga annonslista innehåller upprepade annons-ID:n.');
    rowIds.push(id);
    if (string(row.authorityCountryCode).toUpperCase() !== 'SE') throw new Error('Mercells svenska köparurval innehåller en köpare med annat eller okänt land.');
    const cpv = row.cpvCodes.map(string);
    if (cpv.some(code => !/^\d{8}$/.test(code))) throw new Error('Mercells offentliga CPV-format har ändrats.');
    // Published codes are not assumed to be ordered by primary classification.
    // A definite non-service contract category cannot be promoted by incidental IT wording.
    if (/goods|supplies|works/i.test(string(row.documentCategory))) continue;
    const description = clean(row.description), evidence = municipalItEvidence(`${title}. ${description}`, cpv);
    if (!evidence || cpv.length > 0 && !cpv.some(code => code.startsWith('72'))) continue;
    const kind = phase(row, title);
    if (!kind) { if (kind === undefined) unsupported++; continue; }
    const publishedAt = sourceDate(row.publicationDate), plannedAt = kind === 'planned' ? sourceDate(row.expectedPublicationDate) : undefined;
    if (row.publicationDate && !publishedAt || kind === 'planned' && row.expectedPublicationDate && !plannedAt) { unsupported++; continue; }
    if (publishedAt && Date.parse(publishedAt) > Date.parse(fetchedAt)) continue;
    const multipleDeadlines = row.variousTimeLimit === true, unknownClock = row.deadlineTimeIsUnknown === true;
    const rawDeadline = multipleDeadlines ? undefined : unknownClock ? row.deadlineDate : row.deadline || row.deadlineDate;
    let deadline = sourceDate(rawDeadline);
    if (rawDeadline && !deadline) { unsupported++; continue; }
    if (unknownClock && deadline) deadline = deadline.slice(0, 10);
    if (deadlinePassed(deadline, fetchedAt)) continue;
    const origin = clean(row.sourceId), originalId = string(row.sourceNoticeId);
    const tedId = origin.toUpperCase() === 'TED' && /^\d{1,8}-\d{4}$/.test(originalId) ? originalId.replace(/^0+(?=\d)/, '') : undefined;
    const sourceUrl = `https://app.mercell.com/tender/${id}`;
    const sourcePage = mercellMunicipalSourceUrl(settings);
    const ownBuyer = settings.buyerNames.some(name => foldSourceText(name) === foldSourceText(buyer));
    const currency = /^[A-Z]{3}$/.test(string(row.valueUnit)) ? string(row.valueUnit) : '';
    const amount = typeof row.value === 'number' && Number.isFinite(row.value) && row.value >= 0
      ? `${new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 2 }).format(row.value)}${currency ? ` ${currency}` : ''}` : undefined;
    const timing = kind === 'qualification' ? 'Ansökan till dynamiskt inköpssystem eller auktorisationssystem. Detta är inte ett enskilt öppet avrop.'
      : kind === 'dialogue' ? 'RFI eller marknadsdialog. Tidsfristen avser svar i dialogen.'
      : kind === 'planned' ? 'Förhandsinformation eller planering. Ingen bekräftad öppen anbudstävling.'
      : 'Öppen annons enligt källans status; kontrollera aktuell fas och kompletteringar i originalet.';
    const dateNote = [timing,
      multipleDeadlines ? 'Olika delområden har olika tidsfrister. Ett samlat datum visas därför inte; läs originalannonsen.' : unknownClock ? 'Klockslag saknas i källan; endast en uttryckligt publicerad sista dag används.' : '',
      !deadline && kind !== 'planned' ? 'Ingen entydig sista dag är verifierad i detta offentliga flöde.' : '',
      row.tenderStatus === 'OpenNotAllLots' ? 'Endast vissa delområden är öppna enligt källan.' : '',
    ].filter(Boolean).join(' ');
    const originalLinks = [
      { label: 'Läsbar annons och vägen till upphandlingsdokument', url: sourceUrl },
      { label: 'Kommunens inköpssida', url: settings.meta.url },
      { label: settings.profileSlug ? 'Mercells organisationslista' : 'Mercells datakälla (JSON)', url: sourcePage },
      ...(tedId ? [{ label: 'Originalmeddelande hos TED', url: `https://ted.europa.eu/sv/notice/-/detail/${tedId}` }] : []),
    ];
    items.push(municipalRecord(settings.meta, fetchedAt, {
      title, description, kind, buyer, buyerId: ownBuyer ? settings.registryNumber.slice(3) : '', cpv: [...new Set(cpv)], itEvidence: evidence,
      sourceUrl, noticeId: tedId ? `ted:${tedId}` : `mercell:${id}`, publishedAt, plannedAt, deadline,
      location: Array.isArray(row.deliveryPlaceNames) ? row.deliveryPlaceNames.map(clean).filter(Boolean).join(', ') || undefined : undefined,
      value: null, currency, valueScope: 'unknown', valueText: amount ? `Källans belopp: ${amount}. Värdetypen är inte verifierad.` : undefined,
      scopeNote: amount ? 'Det offentliga beloppsfältet skiljer inte verifierat mellan uppskattning, ramavtalstak och andra värden. Beloppet används därför inte som uppskattat affärsvärde i filtreringen.' : undefined,
      dateNote, originalLinks,
      details: [
        { label: 'Källans publiceringssystem', value: origin || 'Ej angivet' },
        ...(originalId ? [{ label: 'Ursprungligt annons-ID i källan', value: originalId }] : []),
        { label: 'Annons-ID hos Mercell', value: id },
        { label: 'Annonstyp och status i källan', value: `${string(row.docTypeCode)} · ${string(row.tenderStatus)}` },
        { label: 'Kommunurval', value: `Mercells verifierade filter ${settings.registryNumber}. ${ownBuyer ? 'Annonsens köparnamn matchar kommunen.' : 'Annonsens angivna köpare är en annan organisation. Kommunens organisationsnummer har inte överförts till köparen.'}` },
        ...(amount ? [{ label: 'Källans beloppsfält – värdetyp ej verifierad', value: amount }] : []),
        { label: 'Hämta dokument och beslut', value: 'Öppna annonsen och följ länken till den ursprungliga upphandlingsportalen för dokument, frågor och anbud. Konto kan krävas där. Begär eventuella kompletterande handlingar eller tilldelningsbeslut hos den angivna köparen med annonsens referensnummer.' },
      ],
    }));
  }
  return { items, inspected: rowIds.length, page, perPage, total, lastPage, rowIds,
    partial: failedShards > 0 || unsupported > 0,
    warnings: [
      ...(failedShards ? ['Mercell rapporterade ofullständiga sökdelar. Annonser kan saknas i underlaget.'] : []),
      ...(unsupported ? [`${unsupported} relevanta Mercell-poster saknade verifierbar tidsinformation eller upphandlingsfas och ingår inte i urvalet.`] : []),
    ],
  };
}

type MercellLoadOptions = { fetchText?: typeof fetchMunicipalText; now?: string };
export function loadMercellMunicipality(settings: MercellMunicipalityConfig, options: MercellLoadOptions = {}): Promise<IntegrationBatch> {
  const reader = options.fetchText || fetchMunicipalText;
  return municipalBatch(settings.meta, async () => {
    const fetchedAt = options.now || new Date().toISOString();
    let registryNumbers = [settings.registryNumber];
    if (settings.profileSlug) {
      if (!/^[a-z0-9_]+$/.test(settings.profileSlug)) throw new Error('Ogiltig verifierad Mercell-organisationsprofil.');
      const body = await reader(`${MERCELL_PUBLIC_BUYERS}/${settings.profileSlug}`, ['user-service.discover.app.mercell.com'], 'application/json');
      registryNumbers = parseMercellBuyerProfile(JSON.parse(body), settings);
    }
    const readPage = async (page: number) => {
      const body = await reader(mercellMunicipalPageUrl(registryNumbers, page), ['search-service-api.discover.app.mercell.com'], 'application/json');
      let payload: unknown;
      try { payload = JSON.parse(body); } catch { throw new Error('Mercells offentliga köparflöde svarade inte med JSON.'); }
      return parseMercellMunicipalPage(payload, settings, fetchedAt, page);
    };
    const first = await readPage(1), pages = [first];
    const rest = await Promise.allSettled(Array.from({ length: Math.min(PAGE_LIMIT, first.lastPage) - 1 }, (_, index) => readPage(index + 2)));
    for (const result of rest) {
      if (result.status === 'rejected') throw result.reason;
      if (result.value.total !== first.total || result.value.perPage !== first.perPage) throw new Error('Mercells köparurval ändrades under hämtningen. Försök igen.');
      pages.push(result.value);
    }
    const ids = pages.flatMap(page => page.rowIds);
    if (new Set(ids).size !== ids.length) throw new Error('Mercell returnerade samma annons på flera sidor. Fullständig sidläsning kunde inte verifieras.');
    const limited = first.lastPage > PAGE_LIMIT || first.total >= 10000;
    return { items: pages.flatMap(page => page.items), inspected: ids.length,
      partial: Boolean(settings.supplementary) || limited || pages.some(page => page.partial),
      warnings: [...pages.flatMap(page => page.warnings || []),
        `${ids.length} av ${first.total} poster i Mercells offentliga köparurval har kontrollerats. Noll IT-träffar avser endast detta underlag och bevisar inte att kommunen saknar IT-upphandlingar.`,
        ...(limited ? [`Uttaget är begränsat till högst ${PAGE_LIMIT * PAGE_SIZE} poster per kommun. Äldre eller andra annonser kan saknas.`] : []),
      ],
    };
  }, [
    settings.supplementary ? 'Kompletterande källa via Mercells offentliga köparfilter. Detta är ingen direkt Kommers-import och ingen garanti för kommunens hela annonsutbud.'
      : 'Kommunens Mercell-organisationslista läses med dess verifierade organisationsnummer. Samordnade upphandlingar behåller den faktiska köparen.',
    'Detta är ett observerat offentligt JSON-flöde utan inloggning. Ett generellt öppet API-avtal eller en öppen datalicens har inte verifierats.',
  ]);
}

export const MERCELL_MUNICIPAL_ADAPTERS: MunicipalAdapter[] = MERCELL_MUNICIPAL_CONFIGS.map(settings => ({
  ...settings.meta, phases: ['open', 'planned'], load: () => loadMercellMunicipality(settings),
}));
