import type { MarketRecord } from './integration-types';
import {
  decodeSourceText, foldSourceText, htmlSourceText, isoSourceDate, publicLinks, readPublicXlsx,
} from './source-parsers';
import {
  fetchMunicipalBytes, fetchMunicipalText, municipalBatch, municipalItEvidence,
  municipalRecord, municipalStableId,
  type MunicipalAdapter, type MunicipalMeta, type MunicipalParsed,
} from './municipal-core';

export const SOUTH_MUNICIPAL_URLS = {
  huddinge: 'https://www.huddinge.se/upphandlingar',
  huddingeOpen: 'https://www.e-avrop.com/huddinge/e-Upphandling/Default.aspx',
  nynashamn: 'https://nynashamn.se/service/naringsliv--foretagande/upphandling-och-inkop',
  nynashamnOpen: 'https://public.clira.io/upphandling',
} as const;

const HUDDINGE: MunicipalMeta = {
  id: 'municipal-huddinge-planned', municipalityId: 'huddinge', municipalityName: 'Huddinge kommun',
  phase: 'planned', label: 'Huddinge · kommunens upphandlingsplan', url: SOUTH_MUNICIPAL_URLS.huddinge,
};
const NYNASHAMN: MunicipalMeta = {
  id: 'municipal-nynashamn-planned', municipalityId: 'nynashamn', municipalityName: 'Nynäshamns kommun',
  phase: 'planned', label: 'Nynäshamn · inköps- och avtalsregister', url: SOUTH_MUNICIPAL_URLS.nynashamn,
};

/** The current municipal page publishes a category heading, a period heading and a list. */
export function parseHuddingePlans(html: string, fetchedAt: string): MunicipalParsed {
  const headings = [...html.matchAll(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi)];
  const index = headings.findIndex(match => foldSourceText(htmlSourceText(match[1])) === 'it och telekom');
  if (index < 0) throw new Error('Huddinges plan saknar den förväntade rubriken IT och telekom.');
  const heading = headings[index];
  const section = html.slice((heading.index || 0) + heading[0].length, headings[index + 1]?.index ?? html.length);
  const periodHeading = [...section.matchAll(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi)]
    .find(match => /^planerade upphandlingar\b/.test(foldSourceText(htmlSourceText(match[1]))));
  const periodLabel = periodHeading && htmlSourceText(periodHeading[1]);
  const period = periodLabel?.match(/\b(20\d{2})(?:\s*([–—-])\s*(20\d{2}))?\s*$/);
  if (!period || (period[3] && Number(period[3]) < Number(period[1]))) {
    throw new Error('Huddinges plan saknar en verifierbar planperiod.');
  }
  const afterHeading = section.slice((periodHeading!.index || 0) + periodHeading![0].length);
  const list = afterHeading.match(/^\s*<ul\b[^>]*>([\s\S]*?)<\/ul>/i);
  if (!list) throw new Error('Huddinges plan har ändrat listformat.');
  const titles = [...list[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(match => htmlSourceText(match[1])).filter(Boolean);
  if (!titles.length) throw new Error('Huddinges IT-plan svarade med en tom lista.');
  const anchor = heading[1].match(/\bhref\s*=\s*["'](#[^"']+)["']/i)?.[1];
  const sourceUrl = anchor ? new URL(decodeSourceText(anchor), HUDDINGE.url).href : HUDDINGE.url;
  const document = publicLinks(html, HUDDINGE.url).find(link => {
    const url = new URL(link.url);
    return url.hostname === 'www.huddinge.se' && /\.pdf$/i.test(url.pathname)
      && /upphandlingsplan/i.test(link.text);
  });
  const plannedPeriod = period[3] ? `${period[1]}–${period[3]}` : period[1];
  const items = titles.flatMap(title => {
    const evidence = municipalItEvidence(title);
    if (!evidence) return [];
    return [municipalRecord(HUDDINGE, fetchedAt, {
      title, kind: 'planned', sourceUrl, documentUrl: document?.url,
      buyerId: '2120000068', plannedPeriod,
      itEvidence: { kind: 'publisher-category', text: `Kommunens kategori IT och telekom. ${evidence.text}` },
      description: `Kommunens planpost under IT och telekom. ${periodLabel}. Kontakta kommunen eller följ originalannonserna för omfattning och status.`,
      dateNote: `Källan anger ${plannedPeriod}; någon exakt annonseringsdag eller sista anbudsdag publiceras inte i listan.`,
      scopeNote: 'Planpost med identifierat tjänsteinnehåll. Källan anger inga CPV-koder eller värden; publicerad planering bekräftar inte att anbud kan lämnas.',
      details: [{ label: 'Kategori i källan', value: 'IT och telekom' }, { label: 'Planperiod i källan', value: plannedPeriod }],
      originalLinks: [
        { label: 'Kommunens plan · IT och telekom', url: sourceUrl },
        ...(document ? [{ label: 'Kommunens upphandlingsplan · PDF', url: document.url }] : []),
        { label: 'Kommunens aktuella annonser i e-Avrop', url: SOUTH_MUNICIPAL_URLS.huddingeOpen },
      ],
    })];
  });
  return {
    items, inspected: titles.length,
    warnings: ['Huddinges lista innehåller även system, licenser och utrustning. Enbart tydligt tjänsteinnehåll importeras. Planperioden gäller kategorilistan och är inte en individuell anbudsfrist.'],
  };
}

/** Discover the currently linked file; never pin an old monthly workbook indefinitely. */
export function nynashamnWorkbookLink(html: string): string {
  const links = publicLinks(html, NYNASHAMN.url).filter(link => {
    const url = new URL(link.url);
    return url.hostname === 'nynashamn.se' && url.pathname.startsWith('/download/')
      && /\.xlsx$/i.test(url.pathname)
      && /(?:aktuella och kommande upphandlingar|befintliga avtal|avtalslista)/.test(foldSourceText(`${link.text} ${decodeURIComponent(url.pathname)}`));
  });
  const unique = [...new Set(links.map(link => link.url))];
  if (unique.length !== 1) throw new Error('Nynäshamns sida saknar en entydig länk till aktuellt inköps- och avtalsregister.');
  return unique[0];
}

function registerItEvidence(title: string): MarketRecord['itEvidence'] | null {
  const common = municipalItEvidence(title);
  if (common) return common;
  const text = foldSourceText(title);
  // Explicit software-as-a-service or technical consultancy wording in the source title.
  // The workbook's broad category also contains vehicles and food, so its label alone is insufficient.
  if (/\b(?:pa-system|lonesystem|hr-system|it-system|programvara)\s+som tjanst\b|\bkonsultmaklare digitalisering\b|\bkonsultstod\b.*\berp\b.*\bintegration|(?:forvaltning|support|vidareutveckling).*\b(?:extern- och internwebb|webbplatser|webbutveckling)\b/.test(text)) {
    return { kind: 'text', text: `IT-tjänst enligt registerpostens rubrik: ${title}` };
  }
  return null;
}

function registerDate(value: string, format: string, date1904: boolean): string {
  const parsed = isoSourceDate(value, date1904);
  if (!parsed) return value;
  const tokens = format.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '').replace(/\\./g, '').toLowerCase();
  if (tokens.includes('y') && !tokens.includes('d')) return parsed.slice(0, tokens.includes('m') ? 7 : 4);
  return parsed;
}

/** This file mixes existing contracts and procurement planning; its task dates are not tender deadlines. */
export function parseNynashamnRegister(bytes: Uint8Array, documentUrl: string, fetchedAt: string): MunicipalParsed {
  const url = new URL(documentUrl);
  if (url.protocol !== 'https:' || url.hostname !== 'nynashamn.se' || url.username || url.password || url.port || !url.pathname.startsWith('/download/') || !/\.xlsx$/i.test(url.pathname)) {
    throw new Error('Nynäshamns register måste vara en officiell XLSX-fil.');
  }
  const workbook = readPublicXlsx(bytes);
  const headers = ['Uppgiftens namn', 'Etiketter', 'Startdatum', 'Förfallodatum', 'Status'];
  const filename = decodeURIComponent(url.pathname.split('/').pop() || '');
  const sourcePeriod = filename.match(/\b(20\d{2}-(?:0[1-9]|1[0-2]))(?=[^\d]|$)/)?.[1];
  const items: MarketRecord[] = [];
  let inspected = 0;
  for (const sheet of workbook.sheets) {
    const headerIndex = sheet.rows.findIndex(row => headers.every(header => Object.values(row.cells).includes(header)));
    if (headerIndex < 0) throw new Error(`Nynäshamns register har ändrat kolumnrubriker i bladet ${sheet.name}.`);
    const header = sheet.rows[headerIndex];
    const columns = new Map(headers.map(label => [label, Object.entries(header.cells).find(([, text]) => text === label)![0]]));
    for (const row of sheet.rows.slice(headerIndex + 1)) {
      const get = (label: string) => row.cells[columns.get(label)!] || '';
      const title = get('Uppgiftens namn'), status = get('Status'), labels = get('Etiketter');
      if (!title) throw new Error('En uppgiftsrad i Nynäshamns register saknar namn.');
      inspected++;
      if (!['Ej påbörjat', 'Pågår', 'Slutförd'].includes(status)) throw new Error('Nynäshamns register har en oväntad uppgiftsstatus.');
      if (status === 'Slutförd') continue;
      const evidence = registerItEvidence(title);
      if (!evidence) continue;
      const start = registerDate(get('Startdatum'), row.formats[columns.get('Startdatum')!] || '', workbook.date1904);
      const due = registerDate(get('Förfallodatum'), row.formats[columns.get('Förfallodatum')!] || '', workbook.date1904);
      items.push(municipalRecord(NYNASHAMN, fetchedAt, {
        id: municipalStableId(NYNASHAMN.id, [sheet.name, title, labels, get('Startdatum'), get('Förfallodatum')]),
        title, kind: 'signal', documentUrl, sourcePeriod, itEvidence: evidence, buyerId: '2120000233',
        description: `Post ur kommunens gemensamma lista över aktuella och kommande upphandlingar samt befintliga avtal. Uppgiftsstatus: ${status}. Upphandlingsfasen är inte fastställd i detta underlag.`,
        dateNote: 'Startdatum och Förfallodatum är registerfält med oklar upphandlingsbetydelse. De används inte som anbudsfrist, annonseringsdatum, avtalsstart eller avtalsslut.',
        scopeNote: 'Inköps-/avtalssignal med IT-tjänsteinnehåll. En rad kan avse ett befintligt avtal, ett avrop eller en planeringsuppgift. Vinnare, värde och öppen anbudstävling är inte verifierade.',
        details: [
          { label: 'Uppgiftens namn', value: title }, { label: 'Etiketter', value: labels || 'Ej angivet' },
          { label: 'Startdatum (källfält)', value: start || 'Ej angivet' },
          { label: 'Förfallodatum (källfält)', value: due || 'Ej angivet' },
          { label: 'Status (uppgift i källan)', value: status },
          { label: 'Kalkylblad', value: sheet.name }, { label: 'Källrad', value: String(row.number) },
          ...(sourcePeriod ? [{ label: 'Filens period', value: sourcePeriod }] : []),
        ],
        originalLinks: [
          { label: 'Kommunens information och aktuella register', url: NYNASHAMN.url },
          { label: 'Originalregister · Excel', url: documentUrl },
          { label: 'Kommunens anvisade annonsportal · Clira', url: SOUTH_MUNICIPAL_URLS.nynashamnOpen },
        ],
      }));
    }
  }
  return {
    items, inspected,
    warnings: ['Nynäshamns register blandar upphandlingsplanering och befintliga avtal. Poster visas som inköps-/avtalssignaler med oklar upphandlingsfas; uppgiftsstatus och datum bekräftar ingen öppen upphandling. Slutförda uppgifter och otydligt tjänsteinnehåll tas inte med.'],
  };
}

export const SOUTH_MUNICIPAL_ADAPTERS: MunicipalAdapter[] = [
  {
    ...HUDDINGE,
    load: () => municipalBatch(HUDDINGE, async () => parseHuddingePlans(
      await fetchMunicipalText(HUDDINGE.url, ['www.huddinge.se']), new Date().toISOString(),
    )),
  },
  {
    ...NYNASHAMN,
    load: async () => {
      const batch = await municipalBatch(NYNASHAMN, async () => {
        const html = await fetchMunicipalText(NYNASHAMN.url, ['nynashamn.se']);
        const file = nynashamnWorkbookLink(html);
        return parseNynashamnRegister(await fetchMunicipalBytes(file, ['nynashamn.se']), file, new Date().toISOString());
      });
      if (batch.source.status === 'ok' || batch.source.status === 'partial') {
        batch.source.message = `${batch.source.inspected} registerposter kontrollerade; ${batch.items.length} IT-signaler. Register integrerat · upphandlingsfas oklar. Datum och uppgiftsstatus är källfält och bekräftar ingen öppen upphandling.`;
      }
      return batch;
    },
  },
];
