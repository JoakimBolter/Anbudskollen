import { errorResponse } from '../../../../lib/data/cache';
import { CompetitorInputError, getCompetitorAwardDetail, parseCompetitorAwardFilters } from '../../../../lib/data/competitors';

export async function GET(request: Request) {
  try {
    const filters = parseCompetitorAwardFilters(new URL(request.url).searchParams);
    return Response.json(await getCompetitorAwardDetail(filters), { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error) {
    return error instanceof CompetitorInputError ? Response.json({ error: error.message }, { status: 400 }) : errorResponse(error);
  }
}
