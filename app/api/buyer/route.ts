import type { HistoryFilters } from '../../../lib/types';
import { cached, errorResponse } from '../../../lib/data/cache';
import { InputError, itCpv } from '../../../lib/data/opportunities';
import { getBuyerHistory, normalizeOrganisationId, UHM_YEARS } from '../../../lib/data/uhm';

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const filters: HistoryFilters = { cpv: itCpv(params.get('cpv')?.trim()) };
    for (const key of ['buyer', 'buyerId', 'query', 'supplier'] as const) {
      const value = params.get(key)?.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
      if (value && value.length > 180) throw new InputError('Söktext får innehålla högst 180 tecken per fält.');
      if (value) filters[key] = value;
    }
    if (!filters.buyer && !normalizeOrganisationId(filters.buyerId)) throw new InputError('Ange köparens namn eller ett giltigt svenskt organisationsnummer.');
    const year = params.get('year');
    if (year && year !== 'all') {
      if (!UHM_YEARS.some(y => String(y) === year)) throw new InputError('Välj ett år mellan 2021 och 2025 i den tillgängliga historiken.');
      filters.year = year;
    }
    const result = await cached(`buyer:${JSON.stringify(filters)}`, () => getBuyerHistory(filters), 120000);
    return Response.json(result, { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error) {
    if (error instanceof InputError) return Response.json({ error: error.message }, { status: 400 });
    return errorResponse(error);
  }
}
