import { MUNICIPALITIES } from '@/lib/data/municipal-registry';
import { SOURCE_REGISTRY } from '@/lib/data/source-registry';
import { readSourceChecks } from '@/lib/data/source-store';

export async function GET() {
  return Response.json({ sources: SOURCE_REGISTRY, municipalities: MUNICIPALITIES, states: await readSourceChecks(), fetchedAt: new Date().toISOString() }, { headers: { 'Cache-Control': 'private, max-age=15' } });
}
