import { availableIntegration, loadIntegration } from '@/lib/data/integrations';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const id = params.get('source') || '';
  if (!availableIntegration(id)) return Response.json({ error: 'Datakällan saknar en tillgänglig anslutning.' }, { status: 400 });
  try {
    const result = await loadIntegration(id, params.get('refresh') === '1');
    return Response.json(result, { headers: { 'Cache-Control': 'private, max-age=30' } });
  } catch {
    return Response.json({ items: [], warnings: [], source: { id, label: id, url: '', status: 'error', message: 'Underlaget kunde inte hämtas. Försök igen från källöversikten.' } }, { status: 502 });
  }
}
