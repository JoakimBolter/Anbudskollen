import type {
  BiAggregate, BiAnchor, BiAreaId, BiAreas, BiContract, BiDateBasis, BiMoneyTotal,
  BiPlanRow, BiPlanningFilters, BiPlanningOptions, BiPlanningResult, BiPlanningSummary,
  BiResolvedOptions, BiSummaryWindow,
} from './bi-types';

export const BI_AREAS: readonly { id: BiAreaId; label: string }[] = [
  { id: 'infrastructure', label: 'Infrastruktur' },
  { id: 'workplace', label: 'Digital arbetsplats' },
  { id: 'cloud', label: 'Moln & plattform' },
  { id: 'security', label: 'Cybersäkerhet' },
  { id: 'applications', label: 'Applikationer & utveckling' },
  { id: 'data-ai', label: 'Data, BI & AI' },
  { id: 'consulting', label: 'IT-konsulter & rådgivning' },
  { id: 'other-it', label: 'Övriga IT-tjänster' },
];
export const DEFAULT_BI_OPTIONS: Readonly<Omit<BiResolvedOptions, 'today'>> = {
  scenario: 'published', procurementLeadMonths: 12,
  operationsTransitionMinMonths: 6, operationsTransitionMaxMonths: 12, otherTransitionMonths: 0,
};
const AREA_IDS = new Set(BI_AREAS.map(area => area.id));
const fold = (text: string) => text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const unique = <T>(values: readonly T[]) => [...new Set(values)];

/** Date-only source values are calendar dates, never publication/signature proxies. */
export function validBiDate(value?: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1000) return null;
  const date = new Date(`${value}T12:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
}
export function stockholmToday(at = new Date()): string {
  if (!Number.isFinite(at.getTime())) throw new Error('Dagens datum kunde inte fastställas.');
  return at.toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
}
/** Month arithmetic clamps 31 January to February's last day; it never overflows into March. */
export function addCalendarMonths(value: string, months: number): string {
  if (!validBiDate(value) || !Number.isInteger(months) || Math.abs(months) > 12000) throw new Error('Ogiltigt kalenderdatum eller månadsintervall.');
  const [year, month, day] = value.split('-').map(Number);
  const total = year * 12 + month - 1 + months, nextYear = Math.floor(total / 12), nextMonth = total - nextYear * 12;
  if (nextYear < 1000 || nextYear > 9999) throw new Error('Kalenderberäkningen ligger utanför det stödda datumintervallet.');
  const lastDay = new Date(Date.UTC(nextYear, nextMonth + 1, 0)).getUTCDate();
  return `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`;
}
function addCalendarDays(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00Z`); date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Analytical areas are explained tags, not assertions about the source's main CPV. */
export function classifyBiAreas(text: string, cpvs: readonly string[] = []): BiAreas {
  const value = fold(text);
  const rules: { id: BiAreaId; pattern: RegExp }[] = [
    { id: 'security', pattern: /\b(?:cyber|informationssaker|it[- ]?saker|sakerhetsovervak|security|soc\b|penetrationstest|identitets.?och.?atkomst)/ },
    { id: 'data-ai', pattern: /\b(?:dataplattform|data warehouse|data engineering|data science|business intelligence|databass|datalager|dataanalys|maskininlarning|artificiell intelligens|ai\b|bi\b)/ },
    { id: 'workplace', pattern: /\b(?:arbetsplats|workplace|servicedesk|service desk|helpdesk|slutanvandar|klienthantering|microsoft 365|m365|office 365)/ },
    { id: 'cloud', pattern: /\b(?:moln|cloud|azure|aws\b|kubernetes|plattformstjanst|paas\b|iaas\b)/ },
    { id: 'infrastructure', pattern: /\b(?:infrastruktur|infrastructure|server|datacenter|datahall|natverk|network|it[- ]?drift|kommunikationsnat|lan\b|wan\b)/ },
    { id: 'applications', pattern: /\b(?:systemutveck|programvaruutveck|mjukvaruutveck|applikation|systemforvalt|programvara|software|webbutveck|webbplats|verksamhetssystem)/ },
    { id: 'consulting', pattern: /\b(?:it[- ]?konsult|konsulttjanst|consulting|radgivning|verksamhetsutveck|projektledning|arkitekt)/ },
  ];
  const matches = rules.flatMap(rule => rule.pattern.test(value) ? [rule.id] : []);
  const codeAreas: BiAreaId[] = [];
  // Broad CPV families are a fallback for analytical grouping, never a new CPV code.
  for (const cpv of cpvs.filter(code => /^72\d{6}$/.test(code))) {
    if (cpv.startsWith('723')) codeAreas.push('data-ai');
    else if (cpv.startsWith('727')) codeAreas.push('infrastructure');
    else if (cpv.startsWith('726')) codeAreas.push('workplace');
    else if (cpv.startsWith('722')) codeAreas.push('applications');
    else if (cpv.startsWith('721')) codeAreas.push('consulting');
  }
  const tags = unique([...matches, ...codeAreas]);
  const primary = tags[0] || 'other-it';
  return { primary, tags: tags.length ? tags : [primary], reason: matches.length
    ? `Analytisk indelning utifrån källans titel/beskrivning. Primärt område: ${BI_AREAS.find(area => area.id === primary)!.label}. Flera områdestaggar kan förekomma; posten räknas bara en gång i primärområdet.`
    : codeAreas.length ? 'Analytisk indelning med stöd av publicerade CPV-koder. Kodernas ordning tolkas inte som huvudklassificering.'
      : 'Källan avser IT-tjänster men underlaget räcker inte för ett mer precist verksamhetsområde.' };
}
function normalizeAreas(record: BiContract): BiAreas {
  const fallback = classifyBiAreas(`${record.title}. ${record.description || ''}`);
  const primary = AREA_IDS.has(record.areas?.primary) ? record.areas.primary : fallback.primary;
  return { primary, tags: unique([primary, ...(record.areas?.tags || fallback.tags).filter(area => AREA_IDS.has(area))]), reason: record.areas?.reason || fallback.reason };
}
function partyKey(party: { name: string; id: string }): string {
  return party.id.trim() ? `id:${party.id.trim().replace(/(?<=\d)[\s-](?=\d)/g, '')}` : `name:${fold(party.name)}`;
}
function normalizedContract(record: BiContract): BiContract {
  return { ...record, areas: normalizeAreas(record), suppliers: [...new Map(record.suppliers.map(party => [partyKey(party), { ...party }])).values()],
    warnings: [...record.warnings], fieldEvidence: { ...record.fieldEvidence } };
}

/** Only explicit common framework identities can unite supplier-specific contracts.
 * Current Avropa rows without such an identity remain separate contract relationships. */
export function groupBiContracts(records: readonly BiContract[]): BiContract[] {
  const latest = new Map<string, BiContract>();
  for (const raw of records) {
    const record = normalizedContract(raw), key = `${record.source}\u001f${record.id}`;
    const previous = latest.get(key);
    if (!previous || record.fetchedAt > previous.fetchedAt) latest.set(key, record);
  }
  const groups = new Map<string, BiContract[]>();
  for (const record of latest.values()) {
    const hasPeriod = Boolean(validBiDate(record.startAt) || validBiDate(record.endAt) || validBiDate(record.maxEndAt));
    const groupable = ['avropa', 'avropa-frameworks'].includes(record.source) && record.kind === 'framework' && record.frameworkId?.trim() && hasPeriod;
    const key = groupable ? JSON.stringify(['avropa-framework', record.frameworkId!.trim(), partyKey({ name: record.buyer, id: record.buyerId }), fold(record.title),
      record.startAt || '', record.endAt || '', record.maxEndAt || '', record.duration ? [record.duration.amount, record.duration.unit, record.duration.includesOptions ?? null] : null]) : JSON.stringify([record.source, record.id]);
    groups.set(key, [...(groups.get(key) || []), record]);
  }
  return [...groups.values()].map(group => {
    if (group.length === 1) return group[0];
    const sorted = group.slice().sort((a, b) => a.id.localeCompare(b.id)), first = sorted[0];
    const members = unique(sorted.flatMap(record => record.memberIds || [record.id]));
    const commonCeiling = first.valueScope === 'framework-ceiling' && first.value !== null
      && sorted.every(record => record.value === first.value && record.currency === first.currency && record.valueScope === first.valueScope);
    const conflictingValues = sorted.some(record => record.value !== null) && !commonCeiling;
    return { ...first, id: `bi-framework:${JSON.stringify([first.source, first.frameworkId, first.buyerId || first.buyer, first.title, first.startAt || '', first.endAt || '', first.maxEndAt || '', first.duration ? [first.duration.amount, first.duration.unit, first.duration.includesOptions ?? null] : null])}`,
      memberIds: members, contractId: undefined, contractIds: unique(sorted.flatMap(record => record.contractIds || (record.contractId ? [record.contractId] : []))),
      suppliers: [...new Map(sorted.flatMap(record => record.suppliers).map(party => [partyKey(party), party])).values()],
      value: commonCeiling ? first.value : null, currency: commonCeiling ? first.currency : '', valueScope: commonCeiling ? 'framework-ceiling' as const : 'unknown' as const,
      areas: { ...first.areas, tags: unique(sorted.flatMap(record => record.areas.tags)) },
      warnings: unique([...sorted.flatMap(record => record.warnings),
        'Leverantörsrader har grupperats med stöd av samma verifierade ramavtalsidentitet och avtalsperiod. Ramavtalet är inte ett enskilt avropskontrakt.',
        ...(conflictingValues ? ['Leverantörsradernas belopp kan inte verifieras som ett gemensamt ramavtalstak och summeras därför inte.'] : [])]),
      fetchedAt: sorted.map(record => record.fetchedAt).sort().at(-1)!,
    };
  });
}

function resolveOptions(options: BiPlanningOptions): BiResolvedOptions {
  const resolved = { ...DEFAULT_BI_OPTIONS, ...options, today: options.today || stockholmToday() };
  if (!validBiDate(resolved.today)) throw new Error('Välj ett giltigt kalenderdatum för planeringen.');
  if (!['published', 'maximum'].includes(resolved.scenario)) throw new Error('Välj publicerat slut eller maximal uttrycklig förlängning.');
  for (const amount of [resolved.procurementLeadMonths, resolved.operationsTransitionMinMonths, resolved.operationsTransitionMaxMonths, resolved.otherTransitionMonths]) {
    if (!Number.isInteger(amount) || amount < 0 || amount > 120) throw new Error('Led- och övergångstider måste anges i hela månader mellan 0 och 120.');
  }
  if (resolved.operationsTransitionMinMonths > resolved.operationsTransitionMaxMonths) throw new Error('Tidigaste övergångstid får inte vara kortare än den senaste. Ange minsta tid före största tid.');
  return resolved;
}
function operational(record: BiContract): { operations: boolean; reason: string } {
  if (record.transitionClass) return { operations: record.transitionClass === 'operations', reason: record.transitionReason || 'Övergångsprofilen är uttryckligen angiven i underlaget eller av användaren.' };
  const text = fold(`${record.title}. ${record.description || ''}`);
  const operations = /\bit[- ]?drift\b|\b(?:serverdrift|natverksdrift|applikationsdrift|molndrift|webbdrift|hosting|outsourcing|servicedesk|service desk|helpdesk|arbetsplatstjanst)\b|\b(?:managed (?:it )?services|workplace services)\b|\b(?:datacenter|datahall)[- ]?tjanst|\b(?:it[- ]?)?arbetsplats\s+som\s+(?:en\s+)?tjanst\b|\bdrift(?:tjanst|leverans|entreprenad)|\bdrift (?:och |av )(?:support|forvaltning|it|infrastruktur|datacenter|natverk)/.test(text);
  return { operations, reason: operations
    ? 'Uttryckligt drift-/förvaltningstjänsteinnehåll i titeln eller beskrivningen. Övergångsintervallet är ett planeringsantagande och ingen källuppgift.'
    : 'Inget tydligt driftuppdrag identifierat. Övergångstid för övriga avtal används; standardvärdet är uttryckligen 0 månader.' };
}
function explicitDurationEnd(record: BiContract): { date: string; evidence: string } | null {
  const start = validBiDate(record.startAt), duration = record.duration;
  if (!start || !duration || !Number.isInteger(duration.amount) || duration.amount <= 0 || duration.amount > 36500) return null;
  let date: string;
  if (duration.unit === 'months') date = addCalendarMonths(start, duration.amount);
  else if (duration.unit === 'years') date = addCalendarMonths(start, duration.amount * 12);
  else if (duration.unit === 'days') date = addCalendarDays(start, duration.amount);
  else return null;
  return { date, evidence: `Beräknat från uttrycklig avtalsstart ${start} + ${duration.amount} ${duration.unit === 'months' ? 'månader' : duration.unit === 'years' ? 'år' : 'dagar'}. Exakta slutvillkor behöver kontrolleras i avtalet.` };
}
function dateEvidence(record: BiContract, field: 'endAt' | 'maxEndAt'): { basis: BiDateBasis; text: string } {
  const evidence = record.fieldEvidence[field];
  return { basis: evidence?.basis || 'unknown', text: evidence?.text || 'Datumet anges i källan; dess aktualitet och avtalsmässiga innebörd behöver verifieras.' };
}
function planContract(record: BiContract, options: BiResolvedOptions, horizonEnd: string): BiPlanRow {
  const warnings = [...record.warnings], start = validBiDate(record.startAt);
  let current = validBiDate(record.endAt), maximum = validBiDate(record.maxEndAt);
  let currentEvidence = dateEvidence(record, 'endAt'), maximumEvidence = dateEvidence(record, 'maxEndAt');
  for (const field of ['startAt', 'endAt', 'maxEndAt'] as const) if (record[field] && !validBiDate(record[field])) warnings.push(`Källfältet ${field} saknar ett giltigt exakt datum och används inte som beräkningsankare.`);
  if (start && current && current < start) { current = null; warnings.push('Publicerat slutdatum infaller före avtalsstart och används inte.'); }
  if (start && maximum && maximum < start) { maximum = null; warnings.push('Publicerat maximalt slutdatum infaller före avtalsstart och används inte.'); }
  let derived: ReturnType<typeof explicitDurationEnd> = null;
  try { derived = explicitDurationEnd(record); } catch { warnings.push('Källans uttryckliga löptid ligger utanför ett beräkningsbart kalenderintervall.'); }
  if (derived && record.duration?.includesOptions === true && !maximum) {
    maximum = derived.date; maximumEvidence = { basis: 'derived-duration', text: `${derived.evidence} Den publicerade löptiden inkluderar optioner; inga extra förlängningsår har lagts till.` };
  } else if (derived && record.duration?.includesOptions !== true && !current) {
    current = derived.date; currentEvidence = { basis: 'derived-duration', text: derived.evidence };
  }
  if (maximum && current && maximum < current) { maximum = null; warnings.push('Maximalt slutdatum infaller före publicerat slut. Förlängningsalternativet används inte.'); }
  const useMaximum = options.scenario === 'maximum' && Boolean(maximum);
  const fallback = options.scenario === 'maximum' && !maximum && Boolean(current);
  const contractEnd = useMaximum ? maximum : current;
  const evidence = useMaximum ? maximumEvidence : currentEvidence;
  if (useMaximum) warnings.push('Scenariot använder maximal uttrycklig förlängning. Det bekräftar inte att optioner har utnyttjats.');
  if (fallback) warnings.push('Uttryckligt maximalt slutdatum saknas. Beräkningen använder publicerat slut eller start + uttrycklig löptid som försiktigt reservscenario.');
  if (!current && maximum && options.scenario === 'published') warnings.push('Endast ett maximalt slut inklusive optioner är känt. Grundperiodens slut saknas; byt uttryckligen scenario för att analysera maximal löptid.');
  if (record.duration && !start) warnings.push('Löptiden saknar verifierad avtalsstart. Tilldelnings-, publicerings- och signeringsdatum ersätter inte avtalsstart.');
  if (record.renewalText && !maximum) warnings.push('Förlängningsvillkor finns som text men anger inget säkert maximalt slutdatum. Inga förlängningsår antas.');
  if (record.kind === 'framework') warnings.push('Posten beskriver ett ramavtal eller leverantörsavtal inom ett ramavtal. Perioden bekräftar inte slutdatum för enskilda avrop.');
  const operation = operational(record);
  const min = operation.operations ? options.operationsTransitionMinMonths : options.otherTransitionMonths;
  const max = operation.operations ? options.operationsTransitionMaxMonths : options.otherTransitionMonths;
  // Each boundary is calculated directly from the same expiry anchor. Chaining
  // clamped month arithmetic would shift dates such as a 31 August expiry.
  const transitionStartEarly = contractEnd ? addCalendarMonths(contractEnd, -max) : null;
  const transitionStartLatest = contractEnd ? addCalendarMonths(contractEnd, -min) : null;
  const procurementStartEarly = contractEnd ? addCalendarMonths(contractEnd, -(options.procurementLeadMonths + max)) : null;
  const procurementStartLatest = contractEnd ? addCalendarMonths(contractEnd, -(options.procurementLeadMonths + min)) : null;
  const expired = Boolean(contractEnd && contractEnd < options.today);
  const inHorizon = Boolean(contractEnd && !expired && procurementStartEarly! < horizonEnd);
  const urgency = !contractEnd ? 'missing-date' : expired ? 'expired' : !inHorizon ? 'outside-horizon'
    : procurementStartLatest! < options.today ? 'procurement-window-passed'
      : procurementStartEarly! <= options.today ? 'procurement-window-open' : 'upcoming';
  return {
    id: record.id, contract: record, planningDate: options.today, horizonEnd, procurementLeadMonths: options.procurementLeadMonths,
    contractEnd, expiryBasis: contractEnd ? evidence.basis : 'unknown', expiryEvidence: contractEnd ? evidence.text : 'Ett förankrat avtals- eller ramavtalsslut saknas.',
    scenario: options.scenario, scenarioUsed: useMaximum ? 'maximum' : fallback ? 'published-fallback' : contractEnd ? 'published' : 'unknown', scenarioFallback: fallback,
    procurementStartEarly, procurementStartLatest, transitionStartEarly, transitionStartLatest,
    transitionMinMonths: min, transitionMaxMonths: max, operations: operation.operations, operationsReason: operation.reason,
    urgency, inHorizon, warnings: unique(warnings),
  };
}

export function buildBiPlanning(records: readonly BiContract[], input: BiPlanningOptions = {}): BiPlanningResult {
  const options = resolveOptions(input), horizonEnd = addCalendarMonths(options.today, 36), grouped = groupBiContracts(records);
  const rows = grouped.map(record => planContract(record, options, horizonEnd));
  const horizonRows = rows.filter(row => row.inHorizon), missingDates = rows.filter(row => row.urgency === 'missing-date');
  const expired = rows.filter(row => row.urgency === 'expired'), outsideHorizon = rows.filter(row => row.urgency === 'outside-horizon');
  return {
    today: options.today, horizonEnd, horizonMonths: 36, options, rows, horizonRows, missingDates, expired, outsideHorizon,
    coverage: { inputRows: records.length, contracts: rows.length, groupedRows: records.length - rows.length, withExpiry: rows.length - missingDates.length,
      missingExpiry: missingDates.length, inHorizon: horizonRows.length, expired: expired.length, outsideHorizon: outsideHorizon.length,
      frameworks: rows.filter(row => row.contract.kind === 'framework').length, scenarioFallbacks: rows.filter(row => row.scenarioFallback).length,
      derivedExpiries: rows.filter(row => row.expiryBasis === 'derived-duration').length },
    warnings: [
      `Planeringsfönstret är ${options.today} till ${horizonEnd}, med slutdagen exkluderad. Det följer möjliga upphandlingsstarter; avtalet kan löpa längre än 36 månader.`,
      'Passerat upphandlingsfönster är en planeringssignal. Det betyder inte att avtalet har löpt ut eller att en ny upphandling är bekräftad.',
      'Antal avser planeringsposter/avtalsrelationer. Leverantörsavtal inom samma ramavtal är inte automatiskt separata affärsmöjligheter eller unika upphandlingar.',
      'Publicerade planerade datum och beräknade datum behöver kontrolleras mot tecknat avtal. Förlängningsscenarier bekräftar inte utnyttjade optioner.',
    ],
  };
}

export function biAnchorDate(row: BiPlanRow, anchor: BiAnchor = 'procurementStart'): string | null {
  return anchor === 'contractEnd' ? row.contractEnd : row.procurementStartEarly;
}
function knownValue(record: BiContract): boolean {
  return record.value !== null && Number.isFinite(record.value) && record.value >= 0 && /^[A-Z]{3}$/.test(record.currency)
    && ['contract', 'framework-ceiling', 'estimated'].includes(record.valueScope);
}
export function filterBiPlanning(rows: readonly BiPlanRow[], filters: BiPlanningFilters = {}): BiPlanRow[] {
  const terms = fold(filters.query || '').split(' ').filter(Boolean), year = filters.year === '' ? undefined : filters.year;
  const areas = new Set(filters.areas || []), currency = (filters.currency || 'SEK').toUpperCase();
  const range = filters.minValue !== undefined || filters.maxValue !== undefined;
  if ([filters.minValue, filters.maxValue].some(value => value !== undefined && (!Number.isFinite(value) || value < 0))
    || filters.minValue !== undefined && filters.maxValue !== undefined && filters.minValue > filters.maxValue) throw new Error('Ange ett giltigt värdeintervall.');
  if (range && !/^[A-Z]{3}$/.test(currency)) throw new Error('Välj en valuta för värdefiltret.');
  return rows.filter(row => {
    const record = row.contract, date = biAnchorDate(row, filters.anchor);
    if (filters.inHorizonOnly && !row.inHorizon) return false;
    if (year !== undefined && (!date || date.slice(0, 4) !== String(year))) return false;
    if (areas.size && !record.areas.tags.some(area => areas.has(area))) return false;
    if (filters.source && filters.source !== 'all' && record.source !== filters.source) return false;
    if (filters.buyer && !fold(`${record.buyer} ${record.buyerId}`).includes(fold(filters.buyer))) return false;
    if (filters.supplier && !record.suppliers.some(supplier => fold(`${supplier.name} ${supplier.id}`).includes(fold(filters.supplier!)))) return false;
    if (filters.urgency && filters.urgency !== 'all' && row.urgency !== filters.urgency) return false;
    if (filters.includeUnknownValues === false && !knownValue(record)) return false;
    if (range) {
      if (!knownValue(record)) { if (!filters.includeUnknownValues) return false; }
      else if (record.currency !== currency || filters.minValue !== undefined && record.value! < filters.minValue || filters.maxValue !== undefined && record.value! > filters.maxValue) return false;
    }
    const text = fold([record.title, record.description, record.buyer, record.buyerId, record.procurementId, record.noticeId, record.contractId,
      ...record.suppliers.flatMap(supplier => [supplier.name, supplier.id])].join(' '));
    return terms.every(term => text.includes(term));
  });
}
function aggregate(rows: readonly BiPlanRow[]): BiAggregate {
  const values = new Map<string, BiMoneyTotal>(); let known = 0;
  for (const row of rows) {
    const record = row.contract;
    if (!knownValue(record)) continue;
    known++;
    const scope = record.valueScope as BiMoneyTotal['scope'], key = `${record.currency}:${scope}`;
    const group = values.get(key) || { currency: record.currency, scope, amount: 0, count: 0 };
    group.amount += record.value!; group.count++; values.set(key, group);
  }
  return { count: rows.length, knownValueCount: known, unknownValueCount: rows.length - known,
    values: [...values.values()].sort((a, b) => a.currency.localeCompare(b.currency) || a.scope.localeCompare(b.scope)) };
}
function quarter(date: string): string { return `${date.slice(0, 4)}-Q${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`; }

/** One anchor and one primary area per row. Intervals/tags do not multiply counts. */
export function summarizeBiPlanning(rows: readonly BiPlanRow[], anchor: BiAnchor = 'procurementStart', window?: BiSummaryWindow): BiPlanningSummary {
  if (window && (!validBiDate(window.start) || !validBiDate(window.endExclusive) || window.start >= window.endExclusive)) throw new Error('Ogiltigt summeringsfönster.');
  const dated = rows.flatMap(row => { const date = biAnchorDate(row, anchor); return date ? [{ row, date }] : []; });
  const before = window ? dated.filter(item => item.date < window.start).length : 0;
  const after = window ? dated.filter(item => item.date >= window.endExclusive).length : 0;
  const within = dated.filter(item => !window || item.date >= window.start && item.date < window.endExclusive);
  const years = new Set(within.map(item => Number(item.date.slice(0, 4)))), quarters = new Set(within.map(item => quarter(item.date)));
  if (window) {
    // Calendar bucket boundaries are display metadata, not synthetic source dates.
    let cursor = `${window.start.slice(0, 4)}-${String(Math.floor((Number(window.start.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0')}-01`;
    for (let count = 0; cursor < window.endExclusive && count < 404; count++, cursor = addCalendarMonths(cursor, 3)) {
      quarters.add(quarter(cursor)); years.add(Number(cursor.slice(0, 4)));
    }
  }
  const sortedYears = [...years].sort((a, b) => a - b);
  return { anchor, totals: aggregate(rows), unanchoredCount: rows.length - dated.length, beforeWindowCount: before, afterWindowCount: after,
    years: sortedYears.map(year => ({ year, ...aggregate(within.filter(item => Number(item.date.slice(0, 4)) === year).map(item => item.row)) })),
    areas: BI_AREAS.map(area => ({ area: area.id, ...aggregate(rows.filter(row => row.contract.areas.primary === area.id)) })),
    crosstab: sortedYears.flatMap(year => BI_AREAS.map(area => ({ year, area: area.id,
      ...aggregate(within.filter(item => Number(item.date.slice(0, 4)) === year && item.row.contract.areas.primary === area.id).map(item => item.row)) }))),
    quarters: [...quarters].sort().map(key => ({ quarter: key, ...aggregate(within.filter(item => quarter(item.date) === key).map(item => item.row)) })),
  };
}

/** Export raw numeric values with their currency/scope; absent values remain null. */
export function exportBiPlanningRows(rows: readonly BiPlanRow[], anchor: BiAnchor = 'procurementStart'): Record<string, string | number | null>[] {
  return rows.map(row => ({
    ID: row.id, Titel: row.contract.title, Köpare: row.contract.buyer, 'Köparens org.nr': row.contract.buyerId,
    Leverantörer: row.contract.suppliers.map(supplier => `${supplier.name}${supplier.id ? ` (${supplier.id})` : ''}`).join(' · '),
    Typ: row.contract.kind, Primärområde: BI_AREAS.find(area => area.id === row.contract.areas.primary)!.label,
    Områdestaggar: row.contract.areas.tags.map(tag => BI_AREAS.find(area => area.id === tag)!.label).join(' · '),
    'Valt scenario': row.scenario, Scenario: row.scenarioUsed, Datumgrund: row.expiryBasis, Datumförklaring: row.expiryEvidence,
    Beräkningsdatum: row.planningDate, 'Horisontslut (exklusive)': row.horizonEnd, 'Horisont (månader)': 36,
    'Upphandlingsledtid (månader)': row.procurementLeadMonths,
    'Minsta övergång (månader)': row.transitionMinMonths, 'Största övergång (månader)': row.transitionMaxMonths,
    Driftprofil: row.operations ? 'Drift' : 'Övriga tjänster', 'Grund för driftprofil': row.operationsReason,
    'Publicerad löptid': row.contract.duration?.amount ?? null, Löptidsenhet: row.contract.duration?.unit || '',
    'Löptiden inkluderar optioner': row.contract.duration?.includesOptions === true ? 'Ja' : row.contract.duration?.includesOptions === false ? 'Nej' : 'Ej verifierat',
    Förlängningsvillkor: row.contract.renewalText || '',
    Årsankare: anchor, Ankardatum: biAnchorDate(row, anchor),
    'Tidigaste upphandlingsstart': row.procurementStartEarly, 'Senaste upphandlingsstart': row.procurementStartLatest,
    'Tidigaste övergång': row.transitionStartEarly, 'Senaste övergång': row.transitionStartLatest,
    Avtalsslut: row.contractEnd, 'Publicerat slut': row.contract.endAt || null, 'Publicerat maxslut': row.contract.maxEndAt || null,
    Avtalsstart: row.contract.startAt || null, Tilldelningsdatum: row.contract.awardedAt || null,
    Publiceringsdatum: row.contract.publishedAt || null, Signeringsdatum: row.contract.signedAt || null,
    Värde: row.contract.value, Valuta: row.contract.currency, Värdeomfattning: row.contract.valueScope,
    'Upphandlings-ID': row.contract.procurementId || '', 'Annons-ID': row.contract.noticeId || '',
    'Delområdes-ID': row.contract.lotId || '', 'Kontrakts-ID': row.contract.contractIds?.join(' · ') || row.contract.contractId || '',
    'Ramavtals-ID': row.contract.frameworkId || '', Status: row.urgency, Källa: row.contract.sourceLabel || row.contract.source,
    Källänk: row.contract.sourceUrl, Dokumentlänk: row.contract.documentUrl || '', Råkälldata: row.contract.rawSourceUrl || '', Hämtat: row.contract.fetchedAt,
    Reservationer: row.warnings.join(' '),
  }));
}
