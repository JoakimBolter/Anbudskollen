import { loadBiAvropaContracts, loadBiTedContractPage } from '@/lib/data/bi-sources';
import { withBiSourceCache } from '@/lib/data/bi-source-store';
import { recordSourceChecks } from '@/lib/data/source-store';

/** Fixed public publishers only. Neither URLs nor arbitrary TED queries are accepted. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const source = params.get('source') || 'avropa';
  const refresh = params.get('refresh') === '1';
  const currentYear = Number(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric' }).format(new Date()));
  const rawYear = params.get('year') || String(currentYear);
  const rawPage = params.get('page') || '1';
  const year = Number(rawYear), page = Number(rawPage);
  if (!['ted', 'avropa'].includes(source) || source === 'ted' && (!/^20\d{2}$/.test(rawYear) || year < 2023 || year > currentYear
      || !/^\d{1,4}$/.test(rawPage) || !Number.isInteger(page) || page < 1 || page > 750)
      || params.has('limit') && params.get('limit') !== '20') {
    return Response.json({ error: 'Välj Avropa eller ett TED-år från 2023 till innevarande år. Varje TED-sida omfattar högst 20 annonser.' }, { status: 400 });
  }
  try {
    const data = source === 'avropa' ? await loadBiAvropaContracts(refresh)
      : await withBiSourceCache(`ted:${year}:${page}:20`, previous => loadBiTedContractPage({ year, page, limit: 20, previous }), refresh);
    if (source === 'ted' && data.sources[0]) {
      const state = data.sources[0];
      await recordSourceChecks([{ ...state, id: 'bi-ted-contracts', label: 'TED · avtalsunderlag för BI Planering',
        count: data.contracts.length, message: `Senast lästa årssida: ${year}, sida ${page}. ${state.message} Detta är sidans underlag, inte hela marknaden.` }]);
    }
    return Response.json(data, { headers: { 'Cache-Control': 'private, max-age=30' } });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 500) : 'Avtalsunderlaget kunde inte hämtas.';
    if (source === 'ted') await recordSourceChecks([{ id: 'bi-ted-contracts', label: 'TED · avtalsunderlag för BI Planering',
      status: 'error', url: 'https://ted.europa.eu/sv/', lastAttemptAt: new Date().toISOString(), message }]);
    return Response.json({ error: message }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
}
