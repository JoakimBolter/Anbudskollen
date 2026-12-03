import { getOrganisationEvidence, normalizeSwedishOrganisationId } from '../../../lib/data/organisation-evidence';
import { recordSourceChecks } from '../../../lib/data/source-store';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  let id: string;
  try { id = normalizeSwedishOrganisationId((params.get('id') || '').slice(0, 40)); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Ogiltigt organisationsnummer.' }, { status: 400 }); }
  try {
    const result = await getOrganisationEvidence(id);
    await recordSourceChecks([{ ...result.source, message: `Senaste identitetskontrollen gäller org.nr ${id}. ${result.source.message}` }]);
    return Response.json(result, { headers: { 'Cache-Control': 'private, max-age=300' } });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : 'GLEIF kunde inte nås.';
    const source = { id: 'gleif', label: 'GLEIF · företagsidentitet', status: 'error' as const, message, url: 'https://www.gleif.org/en/lei-data/gleif-api', lastAttemptAt: new Date().toISOString() };
    await recordSourceChecks([source]);
    return Response.json({ error: message, source }, { status: 502 });
  }
}
