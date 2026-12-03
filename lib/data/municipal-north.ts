import type { MarketRecord } from './integration-types';
import {
  fetchMunicipalText, municipalBatch, municipalItEvidence, municipalRecord,
  type MunicipalAdapter, type MunicipalMeta, type MunicipalParsed,
} from './municipal-core';
import { foldSourceText, htmlSourceText, isoSourceDate, publicLinks } from './source-parsers';

export const NORTH_PLAN_URLS = {
  sollentuna: 'https://www.sollentuna.se/jobb--foretagande/upphandling-och-inkop/upphandlingar/',
  taby: 'https://www.taby.se/naringsliv-och-arbete/etablera-utveckla-och-upphandla/inkop-och-upphandling/aktuella-och-planerade-upphandlingar',
  vallentuna: 'https://www.vallentuna.se/kommun-och-politik/upphandling-och-avtal/planerade-upphandlingar',
} as const;

const META: Record<keyof typeof NORTH_PLAN_URLS, MunicipalMeta> = {
  sollentuna: { id: 'municipal-sollentuna-planned', municipalityId: 'sollentuna', municipalityName: 'Sollentuna kommun', phase: 'planned', label: 'Sollentuna · upphandlingsplan', url: NORTH_PLAN_URLS.sollentuna },
  taby: { id: 'municipal-taby-planned', municipalityId: 'taby', municipalityName: 'Täby kommun', phase: 'planned', label: 'Täby · upphandlingsplan', url: NORTH_PLAN_URLS.taby },
  vallentuna: { id: 'municipal-vallentuna-planned', municipalityId: 'vallentuna', municipalityName: 'Vallentuna kommun', phase: 'planned', label: 'Vallentuna · upphandlingsplan', url: NORTH_PLAN_URLS.vallentuna },
};
const ORG = { sollentuna: '2120000134', taby: '2120000118', vallentuna: '2120000027' } as const;

type Heading = { level: number; text: string; start: number; end: number };
function headings(html: string): Heading[] {
  return [...html.matchAll(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .map(match => ({ level: Number(match[1]), text: htmlSourceText(match[2]), start: match.index!, end: match.index! + match[0].length }));
}
function headingSection(html: string, level: number, title: RegExp): { heading: Heading; html: string } {
  const all = headings(html), matches = all.filter(item => item.level === level && title.test(foldSourceText(item.text)));
  if (matches.length !== 1) throw new Error('Kommunens planrubrik saknas eller är inte entydig. Källformatet behöver kontrolleras.');
  const heading = matches[0];
  const next = all.find(item => item.start > heading.start && item.level <= level);
  return { heading, html: html.slice(heading.end, next?.start ?? html.length) };
}
function withoutExecutableMarkup(html: string): string {
  return html.replace(/<(script|style|template|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
}
function firstList(html: string): { text: string; html: string }[] {
  const list = html.match(/<ul\b[^>]*>([\s\S]*?)<\/ul>/i);
  if (!list) {
    if (/\binga planerade upphandlingar\b/.test(foldSourceText(htmlSourceText(html)))) return [];
    throw new Error('Kommunens planlista saknas. Ett saknat underlag räknas inte som noll IT-upphandlingar.');
  }
  if (/<ul\b/i.test(list[1])) throw new Error('Kommunens planlista har ändrat struktur.');
  const items = [...list[1].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(match => ({ text: htmlSourceText(match[1]), html: match[1] }));
  if (!items.length || items.some(item => !item.text)) throw new Error('Kommunens planlista innehåller inga läsbara rader.');
  return items;
}
function singleSourceYear(period: string): string | undefined {
  const years = [...new Set(period.match(/\b20\d{2}\b/g) || [])];
  return years.length === 1 ? years[0] : undefined;
}
function originalLinks(meta: MunicipalMeta, rowHtml: string): NonNullable<MarketRecord['originalLinks']> {
  const links = [{ label: 'Kommunens originalplan', url: meta.url }, ...publicLinks(rowHtml, meta.url).map(link => ({ label: link.text || 'Länk i originalplanen', url: link.url }))];
  return [...new Map(links.map(link => [link.url, link])).values()];
}
function lastUpdated(html: string): string | undefined {
  const match = html.match(/Sidan\s+uppdaterades[\s\S]{0,250}?<time\b[^>]*datetime=["']([^"']+)["']/i);
  return match ? isoSourceDate(match[1]) : undefined;
}
function planItem(key: keyof typeof META, title: string, rowHtml: string, category: string, period: string, fetchedAt: string): MarketRecord | null {
  const evidence = municipalItEvidence(title);
  if (!evidence) return null;
  const meta = META[key];
  return municipalRecord(meta, fetchedAt, {
    title, kind: 'planned', buyerId: ORG[key], itEvidence: evidence,
    description: `Kommunens publicerade plan${category ? `, kategori ${category}` : ''}. Planeringen är preliminär. Upphandlingsdokument och tidsfrister behöver kontrolleras när en annons publiceras.`,
    sourcePeriod: singleSourceYear(period), plannedPeriod: period || undefined,
    dateNote: period ? `Planerad annonsering/planperiod enligt källan: ${period}. Källan anger ingen exakt annonseringsdag eller anbudsfrist.` : 'Källan anger ingen planperiod, annonseringsdag eller anbudsfrist.',
    details: [
      ...(category ? [{ label: 'Kategori i kommunens plan', value: category }] : []),
      ...(period ? [{ label: 'Planperiod enligt källan', value: period }] : []),
      { label: 'Upphandlingsdokument', value: 'Planposten är en tidig signal. Följ kommunens originalplan och annonsportal för publicerade underlag och eventuellt diarienummer.' },
    ],
    originalLinks: originalLinks(meta, rowHtml),
  });
}

/** Official HTML list; the page's multi-year heading is retained without choosing a year. */
export function parseSollentunaPlans(input: string, fetchedAt: string): MunicipalParsed {
  const html = withoutExecutableMarkup(input);
  const page = headingSection(html, 1, /^planerade upphandlingar(?:\s+20\d{2}(?:\s*[/–-]\s*20\d{2})?)?$/);
  const category = headingSection(page.html, 2, /^it och tekniska tjanster$/);
  const rows = firstList(category.html);
  const period = page.heading.text.replace(/^Planerade upphandlingar\s*/i, '').trim();
  const items = rows.map(row => planItem('sollentuna', row.text, row.html, category.heading.text, period, fetchedAt)).filter((item): item is MarketRecord => item !== null);
  return { items, inspected: rows.length, sourceUpdatedAt: lastUpdated(html) };
}

/** Official categorized HTML tables. A software/hardware heading alone is insufficient service evidence. */
export function parseTabyPlans(input: string, fetchedAt: string): MunicipalParsed {
  const html = withoutExecutableMarkup(input);
  headingSection(html, 1, /^aktuella och planerade upphandlingar$/);
  const page = headingSection(html, 2, /^planerade upphandlingar$/);
  const sectionHeads = headings(page.html);
  const tables = [...page.html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)];
  if (!tables.length) throw new Error('Täbys offentliga plantabeller saknas.');
  const items: MarketRecord[] = [];
  let inspected = 0;
  for (const table of tables) {
    const category = sectionHeads.filter(heading => heading.start < table.index! && heading.level === 3).at(-1)?.text;
    if (!category) throw new Error('Täbys plantabell saknar läsbar kategori.');
    const rows = [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(row =>
      [...row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(cell => ({ html: cell[1], text: htmlSourceText(cell[1]) })),
    );
    if (rows[0]?.length !== 2 || foldSourceText(rows[0][0].text) !== 'upphandling' || foldSourceText(rows[0][1].text) !== 'planerad annonsering') throw new Error('Täbys plantabell har ändrat kolumnrubriker.');
    if (rows.length < 2) throw new Error('Täbys plantabell saknar planrader.');
    for (const row of rows.slice(1)) {
      if (row.length !== 2 || !row[0].text || !row[1].text) throw new Error('En rad i Täbys plan saknar rubrik eller publicerad planperiod.');
      inspected++;
      const item = planItem('taby', row[0].text, row[0].html, category, row[1].text, fetchedAt);
      if (item) items.push(item);
    }
  }
  return { items, inspected, warnings: ['Täbys IT-kategori kan även omfatta hårdvara och programvaruköp. Endast rader med uttryckligt tjänsteinnehåll tas med; se originalplanen för övriga IT-relaterade inköp.'] };
}

/** A verified non-IT plan list is a successful read with zero matches, not a fetch failure. */
export function parseVallentunaPlans(input: string, fetchedAt: string): MunicipalParsed {
  const html = withoutExecutableMarkup(input);
  const page = headingSection(html, 1, /^planerade upphandlingar$/);
  const section = headingSection(page.html, 2, /^planerade upphandlingar$/);
  const rows = firstList(section.html);
  const items = rows.map(row => planItem('vallentuna', row.text, row.html, '', '', fetchedAt)).filter((item): item is MarketRecord => item !== null);
  return { items, inspected: rows.length };
}

const parsers = { sollentuna: parseSollentunaPlans, taby: parseTabyPlans, vallentuna: parseVallentunaPlans };
export const NORTH_MUNICIPAL_ADAPTERS: MunicipalAdapter[] = (Object.keys(META) as (keyof typeof META)[]).map(key => {
  const meta = META[key];
  return { ...meta, load: () => municipalBatch(meta, async () => {
    const html = await fetchMunicipalText(meta.url, [new URL(meta.url).hostname]);
    return parsers[key](html, new Date().toISOString());
  }) };
});
