import { errorResponse } from '../../../lib/data/cache';
import { InputError, itCpv } from '../../../lib/data/opportunities';
import { searchTedBuyerAwards } from '../../../lib/data/ted-awards';
import { normalizeOrganisationId } from '../../../lib/data/uhm';

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const buyer = params.get('buyer')?.trim() || '';
    const buyerId = params.get('buyerId')?.trim() || '';
    if (buyer.length > 180 || buyerId.length > 80) throw new InputError('Köparnamn eller organisationsnummer är för långt.');
    if (!buyer && !normalizeOrganisationId(buyerId)) throw new InputError('Ange ett köparnamn eller ett giltigt svenskt organisationsnummer.');
    const rawLimit = params.get('limit');
    if (rawLimit && (!/^\d+$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > 20)) throw new InputError('Antalet efterannonser måste vara mellan 1 och 20.');
    const result = await searchTedBuyerAwards({ buyer, buyerId, cpv: itCpv(params.get('cpv')?.trim()), limit: rawLimit ? Number(rawLimit) : 10 });
    return Response.json(result, { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error) {
    if (error instanceof InputError) return Response.json({ error: error.message }, { status: 400 });
    return errorResponse(error);
  }
}
