import { errorResponse } from '../../../lib/data/cache';
import { CompetitorInputError, getCompetitorMarket, parseCompetitorFilters } from '../../../lib/data/competitors';

export async function GET(request: Request) {
  try {
    const filters = parseCompetitorFilters(new URL(request.url).searchParams);
    return Response.json(await getCompetitorMarket(filters), { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error) {
    return error instanceof CompetitorInputError ? Response.json({ error: error.message }, { status: 400 }) : errorResponse(error);
  }
}
