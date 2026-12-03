import { XMLParser, XMLValidator } from 'fast-xml-parser';
import type { BiContract, BiFieldEvidence } from './bi-types';
import type { BiNoticeOutcome, BiSourcePage } from './bi-api-types';
import type { IntegrationBatch, IntegrationState } from './integration-types';
import { classifyBiAreas } from './bi-planning';
import { requestMemo } from './request-cache';
import { PLANNING_URLS } from './source-parsers';

const TED_SEARCH = 'https://api.ted.europa.eu/v3/notices/search';
const TED_FIELDS = ['publication-number', 'procedure-identifier', 'publication-date', 'form-type'];
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const MAX_XML_OBJECTS = 60000;
const BATCH_BUDGET_MS = 45000;
const XML_TIMEOUT_MS = 12000;
const DURATION_REFERENCE = 'https://eur-lex.europa.eu/legal-content/SV/TXT/?uri=celex%3A32019R1780';

type XmlNode = Record<string, unknown>;
export type BiTedNotice = { noticeId: string; publishedAt?: string; procedureId?: string; fetchedAt: string };
export type BiTedParsed = { contracts: BiContract[]; warnings: string[]; unsupported: boolean; omittedContracts: number };
export type BiTedPageOptions = { year: number; page?: number; limit?: number; previous?: BiSourcePage };

const list = (value: unknown): unknown[] => value == null ? [] : Array.isArray(value) ? value : [value];
const node = (value: unknown): XmlNode => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as XmlNode : {};
const compact = (value: string) => value.replace(/\s+/g, ' ').trim();
function text(value: unknown): string {
  if (typeof value === 'string') return compact(value);
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return value && typeof value === 'object' && !Array.isArray(value) ? text(node(value)['#text']) : '';
}
const texts = (value: unknown) => list(value).map(text).filter(Boolean);
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
function single(value: unknown): string {
  const found = unique(texts(value));
  return found.length === 1 ? found[0] : '';
}
function language(value: unknown): string {
  const values = list(value);
  for (const preferred of ['SWE', 'SV', 'ENG', 'EN']) {
    const match = values.find(item => text(node(item)['@_languageID']).toUpperCase() === preferred);
    if (match) return text(match);
  }
  return values.map(text).find(Boolean) || '';
}
function direct(parent: XmlNode, name: string): XmlNode[] { return list(parent[name]).map(node); }
function one(parent: XmlNode, name: string): XmlNode {
  const entries = direct(parent, name);
  if (entries.length > 1) throw new Error(`TED-XML: fältet ${name} är inte entydigt.`);
  return entries[0] || {};
}
function references(parent: XmlNode, name: string): string[] {
  return unique(direct(parent, name).map(item => single(item.ID)));
}
function organizationReferences(parent: XmlNode, name: string): string[] {
  return unique(direct(parent, name).flatMap(item => direct(item, 'PartyIdentification').map(identity => single(identity.ID))));
}
function byId(entries: XmlNode[], label: string, maximum = 1000): Map<string, XmlNode> {
  if (entries.length > maximum) throw new Error(`TED-XML: för många ${label}.`);
  const result = new Map<string, XmlNode>();
  for (const entry of entries) {
    const id = single(entry.ID);
    if (!id || result.has(id)) throw new Error(`TED-XML: ${label} saknar entydiga identifierare.`);
    result.set(id, entry);
  }
  return result;
}
function publicationId(value: unknown): string {
  const raw = text(value);
  return /^\d{1,8}-20\d{2}$/.test(raw) ? `${Number(raw.split('-')[0])}-${raw.split('-')[1]}` : '';
}
function organizationId(value: string): string {
  const normalized = value.replace(/[\s-]/g, '');
  if (/^SE\d{10}01$/i.test(normalized)) return normalized.slice(2, 12);
  if (/^SE\d{10}$/i.test(normalized)) return normalized.slice(2);
  if (/^16\d{10}$/.test(normalized)) return normalized.slice(2);
  return /^\d{10}$/.test(normalized) ? normalized : value;
}
function safeDocumentUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}
function exactDate(value: string): string | undefined {
  const match = value.match(/^((?:19|20)\d{2}-\d{2}-\d{2})(?:Z|[+-]\d{2}:\d{2})?$/);
  if (!match) return undefined;
  const timestamp = Date.parse(`${match[1]}T12:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === match[1] ? match[1] : undefined;
}
function xmlSize(raw: string): void {
  if (!raw || raw.length > MAX_SOURCE_BYTES || new TextEncoder().encode(raw).byteLength > MAX_SOURCE_BYTES) throw new Error('TED-XML: originalannonsen överskrider storleksgränsen eller är tom.');
  if (/<!DOCTYPE|<!ENTITY/i.test(raw)) throw new Error('TED-XML med DTD eller egna entiteter importeras inte.');
  if (XMLValidator.validate(raw) !== true) throw new Error('TED-XML: originalannonsen är inte giltig XML.');
}
function boundTree(root: XmlNode): void {
  let count = 0;
  const pending: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }];
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (value === null || typeof value !== 'object') continue;
    if (++count > MAX_XML_OBJECTS || depth > 50) throw new Error('TED-XML: originalannonsens struktur överskrider importgränsen.');
    for (const child of Object.values(value)) if (child !== null && typeof child === 'object') pending.push({ value: child, depth: depth + 1 });
  }
}

type Organization = { reference: string; name: string; id: string; rawIds: string[]; country: string };
function organizations(extension: XmlNode): Map<string, Organization> {
  const entries = direct(one(extension, 'Organizations'), 'Organization');
  if (entries.length > 1000) throw new Error('TED-XML: för många organisationer.');
  const result = new Map<string, Organization>();
  for (const entry of entries) {
    const company = one(entry, 'Company');
    const reference = unique(direct(company, 'PartyIdentification').map(identity => single(identity.ID)))[0] || '';
    if (!reference || result.has(reference)) throw new Error('TED-XML: organisationerna saknar entydiga identifierare.');
    const rawIds = unique(direct(company, 'PartyLegalEntity').map(entity => single(entity.CompanyID)));
    const ids = unique(rawIds.map(organizationId));
    result.set(reference, {
      reference, name: language(one(company, 'PartyName').Name), id: ids.length === 1 ? ids[0] : '', rawIds,
      country: single(one(one(company, 'PostalAddress'), 'Country').IdentificationCode),
    });
  }
  return result;
}

/**
 * One row is one verified settled-contract/lot association. The API's flattened
 * winner, date and value arrays are deliberately not used to construct these rows.
 */
export function parseBiTedNoticeXml(raw: string, notice: BiTedNotice): BiTedParsed {
  const noticeId = publicationId(notice.noticeId);
  if (!noticeId) throw new Error('TED-XML: ogiltigt publiceringsnummer.');
  xmlSize(raw);
  const parsed = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true,
    parseTagValue: false, parseAttributeValue: false, trimValues: true }).parse(raw) as XmlNode;
  boundTree(parsed);
  const root = node(parsed.ContractAwardNotice);
  const extensions = direct(one(root, 'UBLExtensions'), 'UBLExtension')
    .map(entry => one(one(entry, 'ExtensionContent'), 'EformsExtension'));
  const resultExtensions = extensions.filter(entry => Object.hasOwn(entry, 'NoticeResult'));
  if (!Object.keys(root).length || !raw.includes('eforms-ubl-extension-aggregate-components') || resultExtensions.length === 0) {
    return { contracts: [], warnings: [`TED ${noticeId}: äldre TED-XML eller annat resultatformat saknar den stödda eForms-kontraktskedjan.`], unsupported: true, omittedContracts: 0 };
  }
  if (resultExtensions.length !== 1) throw new Error('TED-XML: tilldelningsresultatet är inte entydigt.');
  if (text(node(root.NoticeTypeCode)['@_listName']) !== 'result') {
    return { contracts: [], warnings: [`TED ${noticeId}: originalet är inte en efterannons av typen result.`], unsupported: true, omittedContracts: 0 };
  }
  const extension = resultExtensions[0], result = one(extension, 'NoticeResult');
  const publication = one(extension, 'Publication');
  const originalPublicationId = publicationId(single(publication.NoticePublicationID));
  if (originalPublicationId && originalPublicationId !== noticeId) throw new Error('TED-XML: originalets publiceringsnummer skiljer sig från sökträffen.');
  const xmlProcedureId = single(root.ContractFolderID);
  if (notice.procedureId && xmlProcedureId && notice.procedureId !== xmlProcedureId) throw new Error('TED-XML: originalets förfarande skiljer sig från sökträffen.');
  const procedureId = xmlProcedureId || notice.procedureId || '';
  const sourceUrl = `https://ted.europa.eu/sv/notice/-/detail/${noticeId}`;
  const rawSourceUrl = `https://ted.europa.eu/en/notice/${noticeId}/xml`;
  const orgs = organizations(extension);
  const lots = byId(direct(root, 'ProcurementProjectLot'), 'delområden', 500);
  const tenders = byId(direct(result, 'LotTender'), 'anbud');
  const parties = byId(direct(result, 'TenderingParty'), 'anbudsgivande parter');
  const contracts = byId(direct(result, 'SettledContract'), 'kontrakt');
  const results = direct(result, 'LotResult');
  if (results.length > 1000) throw new Error('TED-XML: för många delområdesresultat.');
  const rootBuyerRefs = unique(direct(root, 'ContractingParty').flatMap(party => organizationReferences(party, 'Party')));
  const allBuyerOrgs = rootBuyerRefs.map(ref => orgs.get(ref)).filter((org): org is Organization => Boolean(org));
  if (allBuyerOrgs.length && allBuyerOrgs.every(org => org.country) && !allBuyerOrgs.some(org => org.country === 'SWE')) {
    return { contracts: [], warnings: [`TED ${noticeId}: originalets köparorganisationer kunde inte verifieras som svenska.`], unsupported: false, omittedContracts: 0 };
  }
  const tenderUses = new Map<string, Set<string>>();
  for (const [contractId, contract] of contracts) for (const tender of references(contract, 'LotTender')) {
    const ids = tenderUses.get(tender) || new Set<string>(); ids.add(contractId); tenderUses.set(tender, ids);
  }
  const output = new Map<string, BiContract>();
  const warnings: string[] = [];
  let omittedContracts = 0;
  const omit = (reason: string) => { omittedContracts++; warnings.push(`TED ${noticeId}: ${reason}`); };
  for (const lotResult of results) {
    if (single(lotResult.TenderResultCode) !== 'selec-w') continue;
    const lotRefs = references(lotResult, 'TenderLot');
    const contractRefs = references(lotResult, 'SettledContract');
    if (lotRefs.length !== 1 || !/^LOT-\d+$/.test(lotRefs[0]) || !lots.has(lotRefs[0])) { omit('ett vinnande resultat saknar en entydig länk till ett enskilt delområde.'); continue; }
    const lotId = lotRefs[0], lot = lots.get(lotId)!;
    const project = one(lot, 'ProcurementProject');
    const mainCpv = single(one(project, 'MainCommodityClassification').ItemClassificationCode);
    // A broad IT procedure can contain supplies/non-IT lots. Classify the actual lot.
    if (!/^\d{8}$/.test(mainCpv)) { omit(`${lotId} saknar entydig huvud-CPV på delområdesnivå; dess IT-tjänsteomfattning kunde inte verifieras.`); continue; }
    if (!/^72\d{6}$/.test(mainCpv)) continue;
    const cpvs = unique([mainCpv, ...direct(project, 'AdditionalCommodityClassification').flatMap(classification => texts(classification.ItemClassificationCode))]);
    if (!contractRefs.length) { omit(`${lotId} saknar ett publicerat SettledContract; inget tecknat kontrakt antas.`); continue; }
    for (const contractId of contractRefs) {
      const contract = contracts.get(contractId);
      if (!contract) { omit(`${contractId} i ${lotId} saknar kontraktsdefinition.`); continue; }
      const contractTenderRefs = references(contract, 'LotTender');
      if (contractTenderRefs.some(id => !tenders.has(id))) { omit(`${contractId} saknar definition för ett refererat anbud; vinnarkedjan är ofullständig.`); continue; }
      const selectedTenders = contractTenderRefs.map(id => ({ id, entry: tenders.get(id) }))
        .filter((entry): entry is { id: string; entry: XmlNode } => Boolean(entry.entry))
        .filter(({ entry }) => {
          const refs = references(entry, 'TenderLot'); return refs.length === 1 && refs[0] === lotId;
        });
      const listedTenders = references(lotResult, 'LotTender');
      if (!selectedTenders.length || selectedTenders.some(tender => single(tender.entry.RankCode) === '0')
        || (listedTenders.length && selectedTenders.some(tender => !listedTenders.includes(tender.id)))) {
        omit(`${contractId} saknar en verifierbar vinnande anbudskedja för ${lotId}.`); continue;
      }
      const supplierRefs: string[] = [];
      let brokenChain = false;
      for (const { entry } of selectedTenders) {
        const refs = references(entry, 'TenderingParty');
        const party = refs.length === 1 ? parties.get(refs[0]) : undefined;
        const tenderers = party ? references(party, 'Tenderer') : [];
        if (!party || !tenderers.length || tenderers.some(ref => !orgs.get(ref)?.name)) { brokenChain = true; break; }
        supplierRefs.push(...tenderers);
      }
      if (brokenChain) { omit(`${contractId} i ${lotId} saknar fullständig koppling till de vinnande organisationerna.`); continue; }
      const winningOrgs = unique(supplierRefs).map(ref => orgs.get(ref)!);
      const rowWarnings: string[] = ['Avtalstid i TED är publicerad uppskattning på delområdesnivå. Efterannonsen bekräftar inte att avtalstiden fortfarande gäller idag.'];
      const evidence: Record<string, BiFieldEvidence> = {};
      const setDate = (field: string, value: unknown, label: string): string | undefined => {
        const rawDate = single(value);
        if (!rawDate) return undefined;
        evidence[field] = { text: `${label}: ${rawDate}`, url: rawSourceUrl, basis: 'published-estimate' };
        const date = exactDate(rawDate);
        if (!date) rowWarnings.push(`${label} har ofullständigt eller ogiltigt datum och används inte i beräkningen.`);
        return date;
      };
      const period = one(project, 'PlannedPeriod');
      const startAt = setDate('startAt', period.StartDate, `${lotId} · PlannedPeriod/StartDate (BT-536)`);
      const endAt = setDate('endAt', period.EndDate, `${lotId} · PlannedPeriod/EndDate (BT-537)`);
      const signedAt = setDate('signedAt', contract.IssueDate, `${contractId} · datum då avtalet ingicks (BT-145; inte avtalsstart)`);
      const awardedAt = setDate('awardedAt', contract.AwardDate, `${contractId} · tilldelningsbeslut (BT-1451)`);
      const publishedAt = setDate('publishedAt', publication.PublicationDate || notice.publishedAt, 'Annonsens publiceringsdatum (inte avtalsstart)');
      let duration: BiContract['duration'];
      const durationNode = one(period, 'DurationMeasure');
      const rawDuration = text(period.DurationMeasure), unitCode = text(durationNode['@_unitCode']).toUpperCase();
      const units = { DAY: 'days', MONTH: 'months', YEAR: 'years' } as const;
      if (rawDuration) {
        evidence.duration = { text: `${lotId} · DurationMeasure (BT-36): ${rawDuration} ${unitCode}. Total möjlig löptid inklusive optioner och förlängningar.`, url: rawSourceUrl, basis: 'published-estimate' };
        evidence.durationDefinition = { text: 'BT-36 omfattar samtliga optioner och förlängningar; de adderas inte igen.', url: DURATION_REFERENCE, basis: 'published-estimate' };
        const amount = Number(rawDuration), unit = units[unitCode as keyof typeof units];
        if (/^\d+(?:\.\d+)?$/.test(rawDuration) && Number.isFinite(amount) && amount > 0 && unit
          && (unit === 'days' ? amount <= 36525 : unit === 'months' ? amount <= 1200 : amount <= 100)) {
          duration = { amount, unit, includesOptions: true };
        } else rowWarnings.push('Löptiden har en enhet eller omfattning som inte säkert kan användas i beräkningen.');
      }
      const durationOther = single(period.DescriptionCode);
      if (durationOther) {
        evidence.durationOther = { text: `${lotId} · Duration Other (BT-538): ${durationOther}`, url: rawSourceUrl, basis: 'published-estimate' };
        duration = undefined;
        rowWarnings.push(`Källan anger löptid ${durationOther}${rawDuration ? ' tillsammans med en numerisk löptid' : ''}; inget slutdatum härleds från dessa tidsfält.`);
      }
      const extensionTerms = one(project, 'ContractExtension');
      const renewalCount = single(extensionTerms.MaximumNumberNumeric);
      const renewalDescription = direct(extensionTerms, 'Renewal').flatMap(renewal => direct(renewal, 'Period').map(value => language(value.Description))).filter(Boolean);
      const optionDescription = language(extensionTerms.OptionsDescription);
      const renewalText = [renewalCount ? `Maximalt antal förlängningar enligt BT-58: ${renewalCount}.` : '', ...renewalDescription, optionDescription].filter(Boolean).join(' ');
      if (renewalText) evidence.renewalText = { text: renewalText, url: rawSourceUrl, basis: 'published-estimate' };
      if (!endAt && !(startAt && duration)) rowWarnings.push('Slutdatum kan inte beräknas säkert från källan. Signeringsdatum, publicering och fri förlängningstext används inte som start eller löptid.');
      const signatories = organizationReferences(contract, 'SignatoryParty').filter(ref => rootBuyerRefs.includes(ref));
      const buyerRefs = signatories.length ? signatories : rootBuyerRefs;
      const buyers = buyerRefs.map(ref => orgs.get(ref)).filter((org): org is Organization => Boolean(org?.name));
      const buyer = buyers.map(org => org.name).join(' · ') || 'Köpare saknas i originalets organisationskoppling';
      const buyerId = buyerRefs.length === 1 && buyers.length === 1 ? buyers[0].id : '';
      if (buyers.length !== 1 || buyerRefs.length !== 1) rowWarnings.push('Köparkopplingen är gemensam eller ofullständig; inget enskilt köparorganisationsnummer antas.');
      evidence.buyer = { text: `Köparreferenser ${buyerRefs.join(', ') || 'saknas'}: ${buyers.map(org => `${org.name} (${org.rawIds.join(', ') || 'ID saknas'})`).join('; ')}.`, url: rawSourceUrl };
      evidence.suppliers = { text: `${contractId} → ${selectedTenders.map(tender => tender.id).join(', ')} → anbudsgivande part → ${winningOrgs.map(org => `${org.reference}: ${org.name} (${org.rawIds.join(', ') || 'ID saknas'})`).join('; ')}. Endast organisationer i kontraktets vinnande anbudskedja.`, url: rawSourceUrl };
      if (winningOrgs.some(org => !org.id)) rowWarnings.push('En vinnande organisation saknar entydigt publicerat organisationsnummer.');
      const frameworkTypes = direct(one(lot, 'TenderingProcess'), 'ContractingSystem').flatMap(system => list(system.ContractingSystemTypeCode))
        .filter(code => text(node(code)['@_listName']) === 'framework-agreement').map(text);
      // Official BT-765 codelist: fa-mix, fa-w-rc, fa-wo-rc, none.
      const kind = frameworkTypes.some(code => ['fa-mix', 'fa-w-rc', 'fa-wo-rc'].includes(code)) ? 'framework' : 'contract';
      if (frameworkTypes.some(code => !['fa-mix', 'fa-w-rc', 'fa-wo-rc', 'none'].includes(code))) rowWarnings.push('Ramavtalstypen har en okänd kod och används inte som bevis för ett ramavtal.');
      evidence.kind = { text: `Delområdets framework-agreement-kod: ${frameworkTypes.join(', ') || 'saknas'}. Ett kontrakt som avropats inom ett ramavtal är fortfarande ett individuellt kontrakt.`, url: rawSourceUrl };
      let value: number | null = null, currency = '', valueScope: BiContract['valueScope'] = 'unknown';
      if (selectedTenders.length === 1) {
        const tender = selectedTenders[0], amountNode = one(one(tender.entry, 'LegalMonetaryTotal'), 'PayableAmount');
        const rawAmount = text(one(tender.entry, 'LegalMonetaryTotal').PayableAmount);
        const rawCurrency = text(amountNode['@_currencyID']).toUpperCase();
        if (rawAmount) evidence.value = { text: `${tender.id} · vinnande anbudsvärde BT-720: ${rawAmount} ${rawCurrency}. Inkluderar optioner och förlängningar; är inte garanterad omsättning eller fakturerat belopp.`, url: rawSourceUrl };
        if (tenderUses.get(tender.id)?.size === 1 && /^\d+(?:\.\d+)?$/.test(rawAmount) && /^[A-Z]{3}$/.test(rawCurrency)
          && Number.isFinite(Number(rawAmount)) && Number(rawAmount) <= Number.MAX_SAFE_INTEGER) {
          value = Number(rawAmount); currency = rawCurrency; valueScope = 'contract';
        } else if (rawAmount) rowWarnings.push('Anbudsvärdet saknar entydig valuta eller delas av flera kontraktsreferenser och räknas inte som individuellt kontraktsvärde.');
      } else rowWarnings.push('Flera anbud leder till samma kontrakt/delområde; inget gemensamt eller summerat värde antas.');
      const title = language(project.Name) || language(contract.Title) || `TED ${noticeId} · ${lotId}`;
      const description = language(project.Description).slice(0, 20000);
      const localReference = single(one(contract, 'ContractReference').ID);
      evidence.contractId = { text: `${contractId}${localReference ? ` · publicerad avtalsreferens: ${localReference}` : ''}`, url: rawSourceUrl };
      evidence.classification = { text: `${lotId} · huvud-CPV ${mainCpv}${cpvs.length > 1 ? `; övriga koder ${cpvs.slice(1).join(', ')}` : ''}`, url: rawSourceUrl };
      const documentReferences = unique(direct(one(lot, 'TenderingTerms'), 'CallForTendersDocumentReference')
        .flatMap(reference => texts(one(one(reference, 'Attachment'), 'ExternalReference').URI)));
      const documentUrls = unique(documentReferences.map(safeDocumentUrl).filter((url): url is string => Boolean(url)));
      const documentUrl = documentUrls.length === 1 ? documentUrls[0] : undefined;
      if (documentReferences.length) evidence.documents = { text: `${lotId} · publicerade länkar till upphandlingsdokument: ${documentReferences.join('; ')}`, url: rawSourceUrl };
      if (documentReferences.length !== documentUrls.length || documentUrls.length > 1) rowWarnings.push('Dokumentreferenserna saknar en entydig säker https-länk. Följ originalannonsen för samtliga dokument.');
      const id = `bi-ted:${noticeId}:${contractId}:${lotId}`;
      const record: BiContract = {
        id, title, description, buyer, buyerId, suppliers: winningOrgs.map(org => ({ name: org.name, id: org.id })),
        areas: classifyBiAreas(`${title} ${description}`, cpvs), source: 'ted', sourceLabel: 'TED · verifierad kontraktskedja',
        sourceUrl, rawSourceUrl, documentUrl, noticeId, procurementId: procedureId || undefined, lotId, contractId,
        awardedAt, publishedAt, signedAt, startAt, endAt, duration, renewalText: renewalText || undefined,
        kind, value, currency, valueScope, fieldEvidence: evidence, warnings: rowWarnings, fetchedAt: notice.fetchedAt,
      };
      const previous = output.get(id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(record)) throw new Error('TED-XML: samma kontrakt och delområde har motstridiga resultat.');
      output.set(id, record);
    }
  }
  return { contracts: [...output.values()], warnings: unique(warnings), unsupported: false, omittedContracts };
}

class BiHttpError extends Error {
  status: number;
  constructor(status: number) { super(`TED svarade HTTP ${status}.`); this.status = status; }
}
class BiEmptyResponseError extends Error {
  constructor(response: Response, bytes = 0) {
    const header = (name: string, limit: number) => compact((response.headers.get(name) || 'saknas').replace(/[^a-zA-Z0-9/;= ._+-]/g, '')).slice(0, limit);
    super(`TED svarade HTTP ${response.status} med tomt innehåll (${bytes} lästa byte). Content-Type=${header('content-type', 40)}; Content-Length=${header('content-length', 12)}; Content-Encoding=${header('content-encoding', 16)}.`);
  }
}
async function sourceText(url: string, init: RequestInit, timeoutMs: number): Promise<string> {
  const host = new URL(url).hostname;
  if (!['api.ted.europa.eu', 'ted.europa.eu'].includes(host)) throw new Error('Källan måste vara en officiell TED-värd.');
  let current = url;
  const deadline = Date.now() + timeoutMs;
  for (let redirects = 0; redirects < 3; redirects++) {
    const parsed = new URL(current);
    if (parsed.protocol !== 'https:' || parsed.hostname !== host || parsed.port || parsed.username || parsed.password) throw new Error('TED omdirigerade till en oväntad adress.');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('TED:s källa svarade inte inom tidsgränsen.');
    const response = await fetch(parsed.href, { ...init, redirect: 'manual', signal: AbortSignal.timeout(Math.max(1, Math.floor(remaining))) });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || (init.method && init.method !== 'GET')) throw new Error('TED svarade med en oväntad omdirigering.');
      current = new URL(location, parsed).href; continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new BiHttpError(response.status); }
    if (Number(response.headers.get('content-length')) > MAX_SOURCE_BYTES) {
      await response.body?.cancel(); throw new Error('TED:s svar överskrider storleksgränsen.');
    }
    if (!response.body) throw new BiEmptyResponseError(response);
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let length = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_SOURCE_BYTES) { await reader.cancel(); throw new Error('TED:s svar överskrider storleksgränsen.'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    if (!length) throw new BiEmptyResponseError(response);
    const bytes = new Uint8Array(length); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!decoded) throw new BiEmptyResponseError(response, length);
    return decoded;
  }
  throw new Error('TED omdirigerade för många gånger.');
}

function stockholmDate(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** Bounded, resumable source page. Persistent caching belongs to bi-source-store. */
export async function loadBiTedContractPage(options: BiTedPageOptions): Promise<BiSourcePage> {
  const today = stockholmDate(), currentYear = Number(today.slice(0, 4));
  const year = Number(options.year), page = Number(options.page ?? 1), limit = Number(options.limit ?? 20);
  if (!Number.isInteger(year) || year < 2023 || year > currentYear) throw new Error(`Välj ett publiceringsår från 2023 till ${currentYear}.`);
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 20 || page * limit > 15000) throw new Error('Välj en giltig TED-sida med högst 20 annonser.');
  return requestMemo(`bi-source:ted:${year}:${page}:${limit}`, async () => {
    const fetchedAt = new Date().toISOString(), deadline = Date.now() + BATCH_BUDGET_MS;
    const until = year === currentYear ? today.replaceAll('-', '') : `${year}1231`;
    const query = `buyer-country = SWE AND form-type = result AND main-classification-proc = 72* AND publication-date >= ${year}0101 AND publication-date <= ${until} SORT BY publication-date DESC`;
    const queryUrl = `https://ted.europa.eu/sv/search/result?query=${encodeURIComponent(query)}&search-scope=ALL`;
    const source: IntegrationState = { id: `bi-ted-${year}-p${page}-n${limit}`, label: `TED · efterannonser ${year} · sida ${page}`, url: queryUrl, status: 'error', message: '', fetchedAt };
    const coverage: BiSourcePage['coverage'] = { source: 'ted', year, page, pageSize: limit, queryUrl, inspectedNotices: 0, inspectedNoticeIds: [], reusedNoticeIds: [], noticeOutcomes: [], failedNotices: 0, unsupportedNotices: 0, unreadNotices: 0, omittedContracts: 0 };
    const contracts: BiContract[] = [], warnings: string[] = [];
    const failedIds: string[] = [], unreadIds: string[] = [];
    let firstFailure = '';
    try {
      const search = JSON.parse(await sourceText(TED_SEARCH, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, fields: TED_FIELDS, page, limit, scope: 'ALL', onlyLatestVersions: true, paginationMode: 'PAGE_NUMBER' }),
      }, Math.min(16000, deadline - Date.now()))) as { notices?: XmlNode[]; totalNoticeCount?: number; timedOut?: boolean };
      if (!Array.isArray(search.notices) || !Number.isInteger(search.totalNoticeCount) || search.totalNoticeCount! < 0 || search.notices.length > limit) throw new Error('TED:s söksvar har ett oväntat format.');
      const notices = search.notices;
      coverage.totalNotices = search.totalNoticeCount;
      coverage.totalIsExact = !search.timedOut;
      coverage.returnedNotices = notices.length;
      coverage.hasMore = page * limit < search.totalNoticeCount!;
      if (coverage.hasMore) coverage.nextPage = page + 1;
      const ids = notices.map(notice => publicationId(single(notice['publication-number'])));
      if (ids.some(id => !id) || new Set(ids).size !== ids.length) throw new Error('TED:s söksvar saknar entydiga publiceringsnummer.');
      // Reusing an exact published original lets a later refresh advance beyond a
      // rate-limited prefix. Failed/unread IDs never have an outcome to reuse.
      // A new search still determines page membership and latest notice versions.
      const previous = options.previous;
      const priorOutcomes = new Map<string, BiNoticeOutcome>();
      if (previous?.coverage.source === 'ted' && previous.coverage.year === year
        && previous.coverage.page === page && previous.coverage.pageSize === limit) {
        const inspected = new Set(previous.coverage.inspectedNoticeIds || []);
        const duplicated = new Set<string>();
        for (const outcome of previous.coverage.noticeOutcomes || []) {
          if (!inspected.has(outcome.noticeId) || publicationId(outcome.noticeId) !== outcome.noticeId
            || typeof outcome.unsupported !== 'boolean' || !Number.isInteger(outcome.omittedContracts) || outcome.omittedContracts < 0
            || !Array.isArray(outcome.warnings) || outcome.warnings.some(warning => typeof warning !== 'string')
            || !Number.isFinite(Date.parse(outcome.fetchedAt))) continue;
          if (priorOutcomes.has(outcome.noticeId)) duplicated.add(outcome.noticeId);
          priorOutcomes.set(outcome.noticeId, outcome);
        }
        for (const id of duplicated) priorOutcomes.delete(id);
      }
      const candidates = notices.map((notice, index) => ({ notice, id: ids[index] })).filter(({ id }) => {
        const prior = priorOutcomes.get(id);
        if (!prior || !previous) return true;
        const priorContracts = previous.contracts.filter(contract => contract.source === 'ted' && contract.noticeId === id);
        if (prior.unsupported && priorContracts.length) return true;
        contracts.push(...priorContracts);
        coverage.inspectedNotices!++;
        coverage.inspectedNoticeIds!.push(id);
        coverage.reusedNoticeIds!.push(id);
        coverage.noticeOutcomes!.push(prior);
        if (prior.unsupported) coverage.unsupportedNotices!++;
        coverage.omittedContracts! += prior.omittedContracts;
        warnings.push(...prior.warnings);
        return false;
      });
      if (coverage.reusedNoticeIds!.length) warnings.push(`${coverage.reusedNoticeIds!.length} tidigare kontrollerade original återanvändes med exakt publiceringsnummer. Kontraktens ursprungliga hämtdatum bevaras; misslyckade och olästa original försöks igen.`);
      let stopReason = '';
      for (let offset = 0; offset < candidates.length; offset += 2) {
        const remaining = deadline - Date.now();
        if (remaining <= 250) stopReason ||= 'Den gemensamma hämtningsbudgeten är förbrukad.';
        if (stopReason) { unreadIds.push(...candidates.slice(offset).map(candidate => candidate.id)); break; }
        const checked = await Promise.allSettled(candidates.slice(offset, offset + 2).map(async ({ notice, id }) => {
          const xml = await sourceText(`https://ted.europa.eu/en/notice/${id}/xml`, { headers: { Accept: 'application/xml' } }, Math.min(XML_TIMEOUT_MS, Math.max(1, deadline - Date.now())));
          return parseBiTedNoticeXml(xml, { noticeId: id, publishedAt: single(notice['publication-date']), procedureId: single(notice['procedure-identifier']), fetchedAt });
        }));
        for (const [relative, outcome] of checked.entries()) {
          const id = candidates[offset + relative].id;
          if (outcome.status === 'fulfilled') {
            coverage.inspectedNotices!++;
            coverage.inspectedNoticeIds!.push(id);
            coverage.noticeOutcomes!.push({ noticeId: id, fetchedAt, unsupported: outcome.value.unsupported,
              omittedContracts: outcome.value.omittedContracts, warnings: outcome.value.warnings });
            if (outcome.value.unsupported) coverage.unsupportedNotices!++;
            coverage.omittedContracts! += outcome.value.omittedContracts;
            contracts.push(...outcome.value.contracts); warnings.push(...outcome.value.warnings);
          } else {
            failedIds.push(id);
            const reason = compact((outcome.reason instanceof Error ? outcome.reason.message : typeof outcome.reason === 'string' ? outcome.reason : 'originalet kunde inte verifieras.').replace(/[\p{Cc}\p{Cf}]/gu, ' ')).slice(0, 220);
            const failure = `TED ${id}: ${reason}`;
            firstFailure ||= failure;
            warnings.push(failure);
            if (outcome.reason instanceof BiHttpError && outcome.reason.status === 429) stopReason = 'TED begränsar anropen (HTTP 429); återstående original har inte hämtats. Försök uppdatera samma sida senare.';
            if (outcome.reason instanceof BiEmptyResponseError) stopReason = 'TED returnerade ett tomt originalsvar; återstående original har inte hämtats. Försök uppdatera samma sida senare.';
          }
        }
      }
      coverage.failedNotices = failedIds.length; coverage.unreadNotices = unreadIds.length;
      coverage.failedNoticeIds = failedIds; coverage.unreadNoticeIds = unreadIds;
      if (stopReason) warnings.push(stopReason);
      if (search.timedOut) warnings.push('TED:s sökning avbröts innan alla träffar kunde räknas; totalen kan vara ofullständig.');
      const partial = Boolean(search.timedOut || failedIds.length || unreadIds.length || coverage.unsupportedNotices || coverage.omittedContracts || coverage.hasMore);
      source.status = notices.length > 0 && coverage.inspectedNotices === 0 ? 'error' : partial ? 'partial' : 'ok';
      source.count = contracts.length; source.inspected = coverage.inspectedNotices;
      source.message = `${coverage.inspectedNotices} av ${notices.length} original på sidan kontrollerade${coverage.reusedNoticeIds!.length ? `, varav ${coverage.reusedNoticeIds!.length} tidigare lästa original återanvändes` : ''}; ${contracts.length} kontrakt/delområden verifierade. ${search.totalNoticeCount} matchande efterannonser för publiceringsåret.${failedIds.length || unreadIds.length ? ` ${failedIds.length} misslyckade och ${unreadIds.length} olästa original kan hämtas igen på samma sida.` : ''}`;
      // The cache/API may surface only source.message. Keep the actual first
      // failure before the summary so downstream length limits do not hide it.
      if (firstFailure) source.message = `${firstFailure} ${source.message}`;
      if (!notices.length && (page - 1) * limit < search.totalNoticeCount!) {
        source.status = 'error'; source.message = 'TED returnerade en tom sida trots kvarvarande sökträffar. Det är inte ett verifierat nollresultat.';
      }
    } catch (error) {
      source.status = 'error'; source.message = error instanceof Error ? error.message.slice(0, 350) : 'TED:s avtalsunderlag kunde inte hämtas.';
      source.lastAttemptAt = fetchedAt; warnings.push(source.message);
    }
    warnings.push('Urvalet gäller svenska efterannonser med huvud-CPV 72 och valt publiceringsår från 2023. Äldre, oannonserade, nationella avtal och andra CPV-urval ingår inte. Antalet sökträffar avser annonser, inte alla gällande svenska IT-avtal.');
    warnings.push('Endast explicit verifierade eForms-kedjor kopplar kontrakt, delområde och vinnande organisation. Oklar avtalstid bevaras som saknad uppgift. Avtalets existens idag och utnyttjade optioner måste kontrolleras hos köparen.');
    return { contracts, sources: [source], warnings: unique(warnings), fetchedAt, coverage };
  });
}

/** Preserve the existing Avropa snapshot's timestamps, errors, dates and row grain. */
export function biAvropaContracts(batch: IntegrationBatch): BiSourcePage {
  const contracts: BiContract[] = batch.items.filter(item => item.kind === 'framework').map(item => {
    const rawSourceUrl = item.documentUrl || PLANNING_URLS.avropaCsv;
    const evidence: Record<string, BiFieldEvidence> = {
      contractId: { text: `Avtalsnummer: ${item.procurementId || 'saknas'}. CSV-raden är ett leverantörsavtal; något gemensamt ramavtals-ID härleds inte ur namn eller nummerprefix.`, url: rawSourceUrl, basis: 'current-register' },
      suppliers: { text: (item.suppliers || []).map(supplier => `${supplier.name} (${supplier.id || 'ID saknas'})`).join('; '), url: rawSourceUrl, basis: 'current-register' },
    };
    if (item.startsAt) evidence.startAt = { text: `Avropa · Giltig från: ${item.startsAt}`, url: rawSourceUrl, basis: 'current-register' };
    if (item.endsAt) evidence.endAt = { text: `Avropa · Giltig till: ${item.endsAt}`, url: rawSourceUrl, basis: 'current-register' };
    if (item.maxEndsAt) evidence.maxEndAt = { text: `Avropa · Max förl. till: ${item.maxEndsAt}. En möjlig option, inte bekräftelse på att förlängningen utnyttjats.`, url: rawSourceUrl, basis: 'current-register' };
    if (batch.source.sourceUpdatedAt) evidence.sourceUpdatedAt = { text: `Ramavtalsfilens datum: ${batch.source.sourceUpdatedAt}`, url: rawSourceUrl, basis: 'current-register' };
    const warnings = ['Ramavtalsleverantörsavtal enligt Avropas register. Antalet är inte antalet nya upphandlingar eller kundspecifika avrop. CSV-filen innehåller inga kontraktsvärden eller faktiska avropsköpare.'];
    if (batch.source.stale) warnings.push('Källuppdateringen misslyckades; tidigare ramavtalsuppgifter visas med sitt ursprungliga hämtdatum.');
    return {
      id: `bi:${item.id}`, title: item.title, description: item.description, buyer: item.buyer, buyerId: item.buyerId,
      suppliers: item.suppliers || [], areas: classifyBiAreas(`${item.title} ${item.description}`, item.cpv),
      source: 'avropa', sourceLabel: 'Avropa · ramavtalsleverantörsavtal', sourceUrl: item.sourceUrl, rawSourceUrl,
      procurementId: item.procurementId, contractId: item.procurementId, kind: 'framework',
      startAt: item.startsAt, endAt: item.endsAt, maxEndAt: item.maxEndsAt,
      value: null, currency: '', valueScope: 'unknown', fieldEvidence: evidence, warnings, fetchedAt: item.fetchedAt,
    } satisfies BiContract;
  });
  return {
    contracts, sources: [batch.source], warnings: unique([...batch.warnings, 'Avropa omfattar Statens inköpscentrals ramavtal, inte samtliga offentliga kunders befintliga avtal.']),
    fetchedAt: batch.source.fetchedAt || batch.source.lastAttemptAt || new Date().toISOString(),
    coverage: { source: 'avropa', inspectedNotices: batch.source.inspected, returnedNotices: batch.items.length, hasMore: false, queryUrl: PLANNING_URLS.avropaFrameworks },
  };
}

export async function loadBiAvropaContracts(refresh = false): Promise<BiSourcePage> {
  const { loadIntegration } = await import('./integrations');
  return biAvropaContracts(await loadIntegration('avropa-frameworks', refresh));
}
