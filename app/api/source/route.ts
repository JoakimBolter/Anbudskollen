import { errorResponse } from '../../../lib/data/cache';
import { readUhmSource, SourceInputError } from '../../../lib/data/uhm-source';

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    if (params.getAll('source').length !== 1 || params.getAll('page').length > 1) throw new SourceInputError('En giltig källänk krävs.');
    const rawPage = params.get('page') || '1';
    if (!/^\d{1,5}$/.test(rawPage)) throw new SourceInputError('Sidnumret är ogiltigt.');
    const result = await readUhmSource(params.get('source') || '', Number(rawPage));
    return Response.json(result, { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error) {
    if (error instanceof SourceInputError) return Response.json({ error: error.message }, { status: 400 });
    return errorResponse(error);
  }
}
