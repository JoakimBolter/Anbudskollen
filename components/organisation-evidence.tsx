'use client';

import { useEffect, useState } from 'react';
import { Building2, ExternalLink, Info, RefreshCw, ShieldCheck } from 'lucide-react';
import type { OrganisationEvidenceResult } from '@/lib/data/organisation-evidence';
import { date } from '@/lib/format';
import './organisation-evidence.css';

type Props = { name: string; id: string; refresh?: number };
const entityStatuses: Record<string, string> = { ACTIVE: 'Aktiv enligt GLEIF', INACTIVE: 'Inaktiv enligt GLEIF', NULL: 'Ej angiven' };
const registrationStatuses: Record<string, string> = { ISSUED: 'Utfärdad', LAPSED: 'Förnyelse saknas', RETIRED: 'Avslutad', ANNULLED: 'Makulerad', DUPLICATE: 'Dubblett', PENDING_TRANSFER: 'Överföring pågår', PENDING_ARCHIVAL: 'Arkivering pågår', MERGED: 'Sammanslagen' };

export default function OrganisationEvidence({ name, id, refresh = 0 }: Props) {
  const [opened, setOpened] = useState(false);
  const [data, setData] = useState<OrganisationEvidenceResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const compact = id.trim().replace(/[\s-]/g, '').replace(/^SE(\d{10})01$/i, '$1');
  const valid = /^\d{2}[2-9]\d{7}$/.test(compact);
  useEffect(() => { setData(null); setError(''); setOpened(false); }, [id, name]);
  useEffect(() => {
    if (!opened || !valid) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true); setError(''); setData(null);
    fetch('/api/organisation-evidence?' + new URLSearchParams({ id: compact }), { signal: controller.signal })
      .then(async response => {
        const result = await response.json() as OrganisationEvidenceResult & { error?: string };
        if (!response.ok) throw new Error(result.error || 'Företagsidentiteten kunde inte hämtas.');
        return result;
      })
      .then(setData)
      .catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : 'GLEIF kunde inte nås.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [opened, compact, valid, retry, refresh]);

  return <section className="organisation-evidence" aria-label="Företagsidentitet från GLEIF">
    <div className="organisation-evidence-heading"><span className="organisation-evidence-icon"><Building2 size={21}/></span><div><h3>Företagsidentitet</h3><p>Kontrollera organisationsnumret i GLEIF:s öppna LEI-register.</p></div><button className="button secondary small" disabled={!valid || loading} onClick={() => { if (opened) setRetry(value => value + 1); else setOpened(true); }}><RefreshCw size={14} className={loading ? 'spin' : ''}/>{loading ? 'Hämtar…' : opened ? 'Uppdatera' : 'Hämta identitet'}</button></div>
    {!valid && <p className="organisation-evidence-note">Ett svenskt organisationsnummer behövs för en exakt matchning. Namnet används inte som automatisk ersättning.</p>}
    {opened && <div className="organisation-evidence-content">
      {loading && <p role="status">Kontrollerar {compact} hos GLEIF…</p>}
      {error && <div className="organisation-evidence-notice" role="alert"><Info size={17}/><span>{error} Detta är ett hämtningsfel, inte ett besked om att företagsuppgifter saknas.</span></div>}
      {data && <>
        <div className="organisation-evidence-match"><ShieldCheck size={16}/><span>{data.source.message}</span></div>
        {data.records.map(record => <article key={record.lei} className="organisation-evidence-record"><div><h4>{record.name}</h4>{name && record.name.toLocaleLowerCase('sv-SE') !== name.toLocaleLowerCase('sv-SE') && <p className="organisation-evidence-name-note">GLEIF anger detta namn för organisationsnumret. Tilldelningshistorikens namn visas separat.</p>}</div><dl><div><dt>Organisationsnummer</dt><dd>{record.organisationId}</dd></div><div><dt>LEI</dt><dd className="organisation-evidence-lei">{record.lei}</dd></div><div><dt>Organisationens status i GLEIF</dt><dd>{entityStatuses[record.entityStatus] || record.entityStatus || 'Ej angiven'}</dd></div><div><dt>LEI-registreringens status</dt><dd>{registrationStatuses[record.registrationStatus] || record.registrationStatus || 'Ej angiven'}</dd></div>{record.city && <div><dt>Registrerad ort</dt><dd>{record.city}</dd></div>}<div><dt>Posten uppdaterad hos GLEIF</dt><dd>{date(record.updatedAt)}</dd></div></dl><a className="source-link" href={record.sourceUrl} target="_blank" rel="noreferrer">Läs LEI-posten hos GLEIF<ExternalLink size={13}/></a></article>)}
        <p className="organisation-evidence-note">GLEIF omfattar organisationer med LEI, inte alla svenska företag. Ingen träff betyder inte att företaget saknas. LEI-status och organisationsstatus används inte som ekonomisk riskbedömning.</p>
        <p className="organisation-evidence-attribution">Källa: GLEIF · CC0 · Hämtat {data.source.fetchedAt ? new Date(data.source.fetchedAt).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short', timeStyle: 'short' }) : 'ej angivet'}.</p>
      </>}
    </div>}
  </section>;
}
