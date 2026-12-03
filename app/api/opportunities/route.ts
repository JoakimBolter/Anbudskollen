import { errorResponse } from '../../../lib/data/cache';
import { InputError, SourcesUnavailableError, parseOpportunityFilters, searchOpportunities } from '../../../lib/data/opportunities';
import { recordSourceChecks } from '@/lib/data/source-store';
import type { SourceState } from '@/lib/types';

async function saveChecks(sources: SourceState[] = []) {
  // Municipal readers persist their complete IntegrationState themselves.
  // A filtered search must not erase stale, inspected, licence or source dates.
  await recordSourceChecks(sources.filter(source => ['ted', 'mercell'].includes(source.id)).map(source => ({
    ...source, status: source.status === 'not-connected' ? 'requires-access' as const : source.status,
    message: source.message || 'Status från senaste annonssökningen. Antalet avser det sökta urvalet.',
    lastAttemptAt: new Date().toISOString(),
  })));
}

export async function GET(request: Request) {
  try {
    const filters = parseOpportunityFilters(new URL(request.url).searchParams);
    const result = await searchOpportunities(filters);
    await saveChecks(result.sources);
    const allFailed = result.sources?.length && result.sources.every(source => source.status === 'error');
    if (allFailed) return Response.json({ ...result, error: 'Datakällorna kunde inte nås. Försök igen om en stund.' }, { status: 502 });
    return Response.json(result, { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error) {
    if (error instanceof InputError) return Response.json({ error: error.message }, { status: 400 });
    if (error instanceof SourcesUnavailableError) {
      await saveChecks(error.result.sources);
      return Response.json({ ...error.result, error: error.message }, { status: 502 });
    }
    return errorResponse(error);
  }
}
