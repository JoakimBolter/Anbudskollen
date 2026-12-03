import type { HistoryFilters } from '../../../lib/types';
import { cached, errorResponse } from '../../../lib/data/cache';
import { InputError, itCpv } from '../../../lib/data/opportunities';
import { searchHistory, UHM_YEARS } from '../../../lib/data/uhm';

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const filters: HistoryFilters = { cpv: itCpv(params.get('cpv')?.trim()) };
    for (const key of ['query', 'buyer', 'buyerId', 'supplier'] as const) {
      const value = params.get(key)?.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
      if (value && value.length > 180) throw new InputError('Söktext får innehålla högst 180 tecken per fält.');
      if (value) filters[key] = value;
    }
    const year = params.get('year');
    if (year && year !== 'all') {
      if (!UHM_YEARS.some(y => String(y) === year)) throw new InputError('Välj ett år mellan 2021 och 2025 i den tillgängliga historiken.');
      filters.year = year;
    }
    for (const [key, fallback, maximum] of [['page', 1, 1000], ['limit', 25, 50]] as const) {
      const raw = params.get(key);
      if (raw && (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > maximum)) throw new InputError(`${key} måste vara mellan 1 och ${maximum}.`);
      filters[key] = raw ? Number(raw) : fallback;
    }
    const result = await cached(`history:${JSON.stringify(filters)}`, () => searchHistory(filters), 120000);
    return Response.json(result, { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error) {
    if (error instanceof InputError) return Response.json({ error: error.message }, { status: 400 });
    return errorResponse(error);
  }
}
