import type { MarketRecord } from './integration-types';
import { foldSourceText, isoSourceDate, publicLinks, readPublicXlsx } from './source-parsers';
import { fetchMunicipalBytes, fetchMunicipalText, municipalBatch, municipalItEvidence, municipalRecord,
  type MunicipalAdapter, type MunicipalMeta, type MunicipalParsed } from './municipal-core';
import { municipalPlanPassed, municipalPlanPeriod } from './municipal-open-sources';

export const OSTERAKER_PLAN_URL = 'https://www.osteraker.se/naringsliv/etableravaxaochupphandla/leverantorerochupphandling/pagaendeochplaneradeupphandlingar.4.44fe6fa019e40e754cdc648.html';
const meta: MunicipalMeta = { id: 'municipal-osteraker-planned', municipalityId: 'osteraker', municipalityName: 'Österåkers kommun',
  phase: 'planned', label: 'Österåkers kommun · inköpsplan', url: OSTERAKER_PLAN_URL };

function planDate(raw: string, format: string, date1904: boolean): { exact?: string; period?: string; label: string } {
  const exact = isoSourceDate(raw, date1904);
  if (exact) {
    const tokens = format.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').toLowerCase();
    if (tokens.includes('y') && !tokens.includes('d')) {
      const period = exact.slice(0, tokens.includes('m') ? 7 : 4); return { period, label: period };
    }
    return { exact, label: exact };
  }
  return { period: municipalPlanPeriod(raw), label: raw };
}

export function parseOsterakerPlans(bytes: Uint8Array, documentUrl: string, fetchedAt: string): MunicipalParsed {
  const book = readPublicXlsx(bytes);
  const tables = book.sheets.flatMap(sheet => {
    const header = sheet.rows.find(row => ['namnd', 'upphandling', 'startdatum', 'upphandlingstyp']
      .every(value => Object.values(row.cells).some(cell => foldSourceText(cell) === value)));
    return header ? [{ sheet, header }] : [];
  });
  if (tables.length !== 1) throw new Error('Österåkers planfil saknar entydiga kolumner för nämnd, upphandling, startdatum och upphandlingstyp.');
  const { sheet, header } = tables[0];
  const columns = new Map(Object.entries(header.cells).map(([column, label]) => [foldSourceText(label), column]));
  const rows = sheet.rows.filter(row => row.number > header.number && row.cells[columns.get('upphandling')!]);
  const items: MarketRecord[] = [];
  const sourcePeriod = sheet.rows.filter(row => row.number < header.number).flatMap(row => Object.values(row.cells)).join(' ').match(/\b(20\d{2})\s*[-–]\s*(20\d{2})\b/);
  for (const row of rows) {
    const get = (name: string) => row.cells[columns.get(name)!] || '';
    const title = get('upphandling'), unit = get('namnd'), procurementType = get('upphandlingstyp');
    // A generic software/system name is not proof of an IT service or consulting contract.
    // "Webbyrå" does explicitly procure a web agency service; preserve its text-only evidence.
    const itEvidence = municipalItEvidence(title) || (/\bwebbyra\b/.test(foldSourceText(title))
      ? { kind: 'text' as const, text: `Källan anger webbyråtjänst: ${title}. CPV saknas i planfilen.` } : null);
    if (!itEvidence) continue;
    const when = planDate(get('startdatum'), row.formats[columns.get('startdatum')!] || '', book.date1904);
    const passed = municipalPlanPassed(when.period, when.exact, fetchedAt);
    items.push(municipalRecord(meta, fetchedAt, {
      title, description: [unit && `Ansvarig nämnd/enhet: ${unit}.`, procurementType && `Källans upphandlingstyp: ${procurementType}.`].filter(Boolean).join(' '),
      kind: 'planned', buyer: 'Österåkers kommun', buyerId: '2120002890', documentUrl, cpv: [], itEvidence,
      plannedAt: when.exact, plannedPeriod: when.period, sourcePeriod: sourcePeriod ? `${sourcePeriod[1]}–${sourcePeriod[2]}` : undefined,
      dateNote: `Startdatum i planen: ${when.label || 'saknas'}. Datumet är planering och inte en anbudsfrist.${passed ? ' Planperioden har passerat; kontrollera aktuell status hos kommunen.' : ''}`,
      scopeNote: 'Kommunens plan är inte uttömmande och innebär ingen garanti för en kommande upphandling. CPV, värde och tjänstedel för generiskt benämnda system saknas i källan.',
      originalLinks: [{ label: 'Kommunens aktuella plansida', url: OSTERAKER_PLAN_URL }, { label: 'Originalplan i Excel', url: documentUrl }],
      details: [
        { label: 'Nämnd/enhet enligt planen', value: unit || 'Saknas' },
        { label: 'Upphandlingstyp enligt planen', value: procurementType || 'Saknas' },
        { label: 'Startdatum enligt planen', value: when.label || 'Saknas' },
        { label: 'Källrad', value: `${sheet.name}, rad ${row.number}` },
        { label: 'Dokument och tilldelningsbeslut', value: 'Planen är ett tidigt underlag. Följ kommunens inköpssida till aktuell annons för dokument. Kontakta upphandlingsfunktionen med planpostens titel och nämnd/enhet om annons, diarienummer eller tidigare tilldelningsbeslut saknas.' },
      ],
    }));
  }
  return { items, inspected: rows.length, warnings: ['Österåkers fil innehåller års- och kvartalsplanering samt äldre perioder. En äldre planpost visas med förbehåll om passerad period; den bekräftar inte en pågående eller ny upphandling.', 'Generiska systemanskaffningar utan CPV eller uttrycklig IT-tjänst har inte klassificerats som tjänsteaffärer.'] };
}

export const CENTRAL_MUNICIPAL_ADAPTERS: MunicipalAdapter[] = [{ ...meta, load: () => municipalBatch(meta, async () => {
  const fetchedAt = new Date().toISOString();
  const html = await fetchMunicipalText(OSTERAKER_PLAN_URL, ['www.osteraker.se']);
  const candidates = publicLinks(html, OSTERAKER_PLAN_URL).filter(link => new URL(link.url).hostname === 'www.osteraker.se'
    && /\.xlsx(?:[?#]|$)/i.test(link.url) && /inkopsplan|upphandling.{0,15}inkopsplan/.test(foldSourceText(decodeURIComponent(`${link.text} ${link.url}`))));
  const urls = [...new Set(candidates.map(link => link.url))];
  if (urls.length !== 1) throw new Error('Österåkers aktuella Excel-plan kunde inte identifieras entydigt på kommunens inköpssida.');
  const documentUrl = urls[0], bytes = await fetchMunicipalBytes(documentUrl, ['www.osteraker.se']);
  return parseOsterakerPlans(bytes, documentUrl, fetchedAt);
}) }];
