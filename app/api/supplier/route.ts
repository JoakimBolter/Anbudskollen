import { errorResponse } from '../../../lib/data/cache';
import { InputError, itCpv } from '../../../lib/data/opportunities';
import { normalizeOrganisationId } from '../../../lib/data/uhm';
import { getSupplier, type SupplierFilters } from '../../../lib/data/suppliers';

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const filters: SupplierFilters = { cpv: itCpv(params.get('cpv')?.trim()) };
    for (const key of ['name', 'id'] as const) {
      const value = params.get(key)?.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
      if (value && value.length > (key === 'id' ? 30 : 180)) throw new InputError('Leverantörens namn eller organisationsnummer är för långt.');
      if (value) filters[key] = value;
    }
    let identityWarning = '';
    if (filters.id && !normalizeOrganisationId(filters.id)) {
      if (!filters.name) throw new InputError('Ange ett svenskt organisationsnummer, eller ange leverantörens fullständiga namn för namnsökning.');
      identityWarning = 'Det angivna organisationsnumret kunde inte tolkas som ett svenskt organisationsnummer. Sökningen använder exakt leverantörsnamn; juridisk identitet är inte bekräftad.';
      delete filters.id;
    }
    if (!filters.name && !filters.id) throw new InputError('Ange leverantörens namn eller organisationsnummer.');
    const year = params.get('year');
    if (year && year !== 'all') {
      if (!/^20\d{2}$/.test(year) || Number(year) < 2021 || Number(year) > new Date().getUTCFullYear()) throw new InputError('Välj ett år från 2021 till innevarande år.');
      filters.year = year;
    }
    for (const key of ['page', 'limit'] as const) {
      const value = params.get(key); const max = key === 'page' ? 1000 : 25;
      if (value && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max)) throw new InputError(`${key} måste vara ett heltal mellan 1 och ${max}.`);
      filters[key] = value ? Number(value) : key === 'page' ? 1 : 25;
    }
    const data = await getSupplier(filters);
    return Response.json(identityWarning ? { ...data, warnings: [identityWarning, ...data.warnings] } : data, { headers: { 'Cache-Control': 'private, max-age=120' } });
  } catch (error) {
    if (error instanceof InputError) return Response.json({ error: error.message }, { status: 400 });
    return errorResponse(error);
  }
}
