export const STOCKHOLM_PLAN_PAGE = 'https://upphandling.stockholm/planerade-upphandlingar/';
/** Reference supplied by the user; runtime discovery follows the official page. */
export const STOCKHOLM_IT_PLAN_REFERENCE = 'https://upphandling.stockholm/globalassets/foretag-och-organisationer/stockholms-stads-upphandlingar/planerade-upphandlingar/planerade-upphandlingar-2026--it-och-kommunikation.xlsx';
const DOCUMENT_PATH = '/globalassets/foretag-och-organisationer/stockholms-stads-upphandlingar/planerade-upphandlingar/';

/** Office is a viewing link, never the download host or an arbitrary proxy. */
export function stockholmWorkbookUrl(input: string): string {
  let url = new URL(input, STOCKHOLM_PLAN_PAGE);
  if (url.protocol !== 'https:' || url.username || url.password || url.port) throw new Error('Stockholms plan kräver en offentlig HTTPS-länk.');
  if (url.hostname === 'view.officeapps.live.com' && url.pathname === '/op/view.aspx') {
    const source = url.searchParams.get('src');
    if (!source) throw new Error('Excel-visningen saknar en källfil.');
    url = new URL(source);
  }
  const filename = decodeURIComponent(url.pathname).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (url.protocol !== 'https:' || url.hostname !== 'upphandling.stockholm' || url.username || url.password || url.port
    || !url.pathname.startsWith(DOCUMENT_PATH) || !/it[- ]och[- ]kommunikation\.xlsx$/i.test(filename)) {
    throw new Error('Excel-länken avser inte Stockholms officiella plan för IT och kommunikation.');
  }
  url.hash = '';
  return url.href;
}

export function stockholmViewerUrl(documentUrl: string): string {
  const source = stockholmWorkbookUrl(documentUrl);
  return `https://view.officeapps.live.com/op/view.aspx?src=${encodeURIComponent(source)}&wdOrigin=BROWSELINK`;
}

export function stockholmOriginalLinks(documentUrl?: string): { label: string; url: string }[] {
  return [
    ...(documentUrl ? [
      { label: 'Läs Excel-originalet i webbläsaren', url: stockholmViewerUrl(documentUrl) },
      { label: 'Hämta Excel-originalet', url: stockholmWorkbookUrl(documentUrl) },
    ] : []),
    { label: 'Stockholms planeringssida och aktuella planer', url: STOCKHOLM_PLAN_PAGE },
  ];
}
