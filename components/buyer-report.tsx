'use client';

import { useEffect, useId, useState } from 'react';
import { AlertCircle, Building2, CheckCircle2, Database, ExternalLink, History, LoaderCircle, RefreshCw, ShieldCheck, Trophy, Users } from 'lucide-react';
import type { BuyerHistory } from '../lib/types';
import { category, date, number, safeUrl } from '../lib/format';

type Props = { buyer: string; buyerId?: string; cpv?: string; compact?: boolean; onSupplier?: (name: string, id: string) => void };

const decimal = (value: number) => new Intl.NumberFormat('sv-SE', { maximumFractionDigits: 1 }).format(value);
const timestamp = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 'Tidpunkt saknas' : parsed.toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export default function BuyerReport({ buyer, buyerId = '', cpv = '72', compact = false, onSupplier }: Props) {
  const [data, setData] = useState<BuyerHistory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [chosenBuyer, setChosenBuyer] = useState<{ parentKey: string; name: string; id: string } | null>(null);
  const headingId = useId();
  const winnersId = useId();
  const yearsId = useId();
  const tableId = useId();
  const suppliedCpv = cpv.trim().replace(/\*$/, '');
  const selectedCpv = /^72\d{0,6}$/.test(suppliedCpv) ? (suppliedCpv.length === 8 ? suppliedCpv.replace(/0+$/, '') : suppliedCpv) : '72';
  const parentKey = JSON.stringify([buyer, buyerId, selectedCpv]);
  const selection = chosenBuyer?.parentKey === parentKey ? chosenBuyer : null;
  const effectiveBuyer = selection?.name || buyer;
  const effectiveBuyerId = selection?.id || buyerId;

  useEffect(() => {
    setData(null); setError('');
    if (!effectiveBuyer.trim() && !effectiveBuyerId.trim()) { setLoading(false); return; }
    const controller = new AbortController();
    let timedOut = false;
    let active = true;
    setLoading(true);
    const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 65000);
    const query = new URLSearchParams({ buyer: effectiveBuyer, buyerId: effectiveBuyerId, cpv: selectedCpv });
    async function load() {
      try {
        const response = await fetch(`/api/buyer?${query}`, { signal: controller.signal, headers: { Accept: 'application/json' } });
        const body = await response.json() as Partial<BuyerHistory> & { error?: unknown };
        if (!response.ok) throw new Error(typeof body.error === 'string' ? body.error : 'Köparhistoriken kunde inte hämtas.');
        if (!Array.isArray(body.items) || !Array.isArray(body.suppliers) || !Array.isArray(body.years)) throw new Error('Datakällan returnerade ett oväntat svar.');
        if (active && !controller.signal.aborted) setData(body as BuyerHistory);
      } catch (reason) {
        if (active && (!controller.signal.aborted || timedOut)) setError(timedOut ? 'Det tar för lång tid att hämta historiken just nu. Försök igen.' : reason instanceof Error ? reason.message : 'Köparhistoriken kunde inte hämtas.');
      } finally {
        clearTimeout(timeout);
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [effectiveBuyer, effectiveBuyerId, selectedCpv, attempt]);

  if (!buyer.trim() && !buyerId.trim()) return <div className="empty"><Building2 aria-hidden="true" size={28} /><h3>Välj en köpare</h3><p>Öppna en upphandling eller sök på köparens namn för att utforska tidigare IT-tilldelningar.</p></div>;

  if (loading) return <div className="buyer-loading" role="status" aria-live="polite"><LoaderCircle className="spin" size={24} aria-hidden="true" /><div><strong>Hämtar köparens IT-historik</strong><p className="fine">Tilldelningar, vinnare och antal anbud från Upphandlingsmyndigheten.</p></div></div>;

  if (error) return <div className="error-state" role="alert"><AlertCircle size={24} aria-hidden="true" /><div><h3>Historiken kunde inte hämtas</h3><p>{error}</p><button className="button secondary" type="button" onClick={() => setAttempt(value => value + 1)}><RefreshCw size={16} aria-hidden="true" />Försök igen</button></div></div>;

  if (!data) return null;

  const hasRows = data.items.length > 0;
  const candidates = data.candidates || [];
  const ambiguous = candidates.length > 0;
  const partial = data.inspectedRows < data.totalRows;
  const topSuppliers = data.suppliers.slice(0, 6);
  const allYears = [...data.years].sort((a, b) => a.year - b.year);
  const years = allYears.slice(-5);
  const maxYear = Math.max(1, ...years.map(value => value.procurements));
  const period = allYears.length ? allYears[0].year === allYears.at(-1)?.year ? String(allYears[0].year) : `${allYears[0].year}–${allYears.at(-1)?.year}` : 'År saknas';
  const visibleAwards = data.items.slice(0, 20);

  return <section className={`buyer-report${compact ? ' compact' : ''}`} aria-labelledby={headingId}>
    <div className="report-heading">
      <div><span className="eyebrow">KÖPARANALYS</span><h2 id={headingId}>Köparens IT-historik</h2><p>{data.buyer || effectiveBuyer}{data.buyerId ? ` · ${data.buyerId}` : ''}</p>{selection && <button className="button text small" type="button" onClick={() => setChosenBuyer(null)}>Byt köparmatchning</button>}</div>
      <span className={`tag ${hasRows && data.matchType === 'organisation' ? 'green' : 'amber'}`}>
        {ambiguous ? <><AlertCircle size={14} aria-hidden="true" />Välj köparidentitet</> : hasRows && data.matchType === 'organisation' ? <><ShieldCheck size={14} aria-hidden="true" />Matchat organisationsnummer</> : hasRows && data.matchType === 'name' ? <><AlertCircle size={14} aria-hidden="true" />Namnmatchning · kontrollera</> : <><Database size={14} aria-hidden="true" />Ingen IT-historik hittad</>}
      </span>
    </div>

    {hasRows && data.matchType === 'name' && <p className="source-note">Kopplingen bygger på exakt köparnamn. Kontrollera organisationsnumret innan ni använder historiken för ett affärsbeslut.</p>}

    {ambiguous ? <section className="inner-card" aria-label="Välj vilken köpare historiken avser"><h3>Flera köparidentiteter har samma namn</h3><p>Välj rätt organisationsnummer för att se en separat analys. {number(data.inspectedRows)} av {number(data.totalRows)} namnträffar har granskats.</p><div className="table-scroll"><table className="data-table compact-table"><thead><tr><th scope="col">Köpare</th><th scope="col">Org.nr</th><th scope="col">Hämtade rader</th><th scope="col">Välj</th></tr></thead><tbody>{candidates.map(candidate => <tr key={candidate.id || candidate.sourceUrl}><td>{candidate.name}</td><td>{candidate.id || 'Saknas eller kan inte tolkas'}</td><td>{number(candidate.observedRows)}</td><td>{candidate.id && <button className="button secondary small" type="button" onClick={() => setChosenBuyer({ parentKey, name: candidate.name, id: candidate.id })}>Analysera köparen</button>}<a className="source-link" href={safeUrl(candidate.sourceUrl)} target="_blank" rel="noopener noreferrer" aria-label={`Kontrollera källrader för ${candidate.name}, ${candidate.id || 'okänt organisationsnummer'}`}>Källrader <ExternalLink size={14} aria-hidden="true" /></a></td></tr>)}</tbody></table></div></section> : !hasRows ? <div className="empty"><History size={30} aria-hidden="true" /><h3>Inga tidigare IT-tilldelningar i detta urval</h3><p>Det kan bero på hur köparen är registrerad eller på källans täckning. Det betyder inte att köparen saknar tidigare leverantörer.</p><a className="source-link" href={safeUrl(data.sourceUrl)} target="_blank" rel="noopener noreferrer">Kontrollera urvalet hos Upphandlingsmyndigheten <ExternalLink size={14} aria-hidden="true" /></a></div> : <>
      <p className="fine">{category(selectedCpv)} · {period} · {partial ? `Delurval: ${number(data.inspectedRows)} av ${number(data.totalRows)} tilldelningsrader analyserade.` : `Samtliga ${number(data.inspectedRows)} tilldelningsrader i urvalet analyserade.`}</p>

      <div className="report-stats">
        <div><span><History size={16} aria-hidden="true" />IT-upphandlingar</span><strong>{number(data.uniqueProcurements)}</strong><small>Unika upphandlingar i analyserat urval</small></div>
        <div><span><Trophy size={16} aria-hidden="true" />Vinnande leverantörer</span><strong>{number(data.suppliers.length)}</strong><small>Identifierade leverantörer i urvalet</small></div>
        <div><span><Users size={16} aria-hidden="true" />Genomsnittligt antal anbud</span><strong>{data.averageBids === null ? '—' : decimal(data.averageBids)}</strong><small>{data.bidsSample ? `Per matchat anbudsområde · ${number(data.bidsSample)} områden` : 'Inga säkert matchade anbudsuppgifter'}</small></div>
      </div>

      <div className="report-grid">
        <section className="inner-card" aria-labelledby={winnersId}>
          <div className="section-heading"><h3 id={winnersId}>Återkommande IT-vinnare</h3><span className="fine">{Math.min(6, data.suppliers.length)} av {number(data.suppliers.length)}</span></div>
          {topSuppliers.length ? topSuppliers.map((supplier, index) => <div className="winner-bar" key={supplier.id || supplier.name}>
            <span className="rank" aria-hidden="true">{index + 1}</span>
            <div><div><strong>{onSupplier?<button className="supplier-link" onClick={()=>onSupplier(supplier.name,supplier.id)}>{supplier.name}</button>:supplier.name}</strong><span>{number(supplier.wins)} {supplier.wins === 1 ? 'upphandling' : 'upphandlingar'} · {decimal(supplier.share)} %</span></div><div className="bar-track" aria-hidden="true"><span style={{ width: `${Math.min(100, Math.max(0, supplier.share))}%` }} /></div></div>
          </div>) : <p className="fine">Leverantörernas identitet saknas i det hämtade urvalet.</p>}
          <p className="fine">Andel av analyserade upphandlingar med tilldelning till leverantören. En upphandling kan ha flera vinnare.</p>
        </section>

        <section className="inner-card" aria-labelledby={yearsId}>
          <div className="section-heading"><h3 id={yearsId}>IT-tilldelningar per år</h3><History size={17} aria-hidden="true" /></div>
          <div className="year-chart" role="list" aria-label="Antal unika IT-upphandlingar per annonseringsår">
            {years.map(value => <div className="year-column" key={value.year} role="listitem" aria-label={`${value.year}: ${value.procurements} unika upphandlingar`}><strong>{number(value.procurements)}</strong><div aria-hidden="true" style={{ height: `${Math.max(4, value.procurements / maxYear * 120)}px` }} /><span>{value.year}</span></div>)}
          </div>
          <p className="fine">Unika upphandlingar med tilldelning i urvalet. År avser annonseringsår enligt UHM.{allYears.length > 5 ? ' Diagrammet visar de fem senaste åren i urvalet.' : ''}</p>
        </section>
      </div>

      <section className="inner-card" aria-labelledby={tableId}>
        <div className="section-heading"><h3 id={tableId}>Tidigare tilldelningar</h3><span className="fine">Visar {number(visibleAwards.length)} av {number(data.inspectedRows)} analyserade rader</span></div>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Tidigare IT-tilldelningar, rullbar tabell">
          <table className={`data-table${compact ? ' compact-table' : ''}`}>
            <thead><tr><th scope="col">Upphandling</th><th scope="col">Vinnare</th><th scope="col">Annonseringsår</th><th scope="col">Anbud</th><th scope="col">Källa</th></tr></thead>
            <tbody>{visibleAwards.map(award => <tr key={award.id}>
              <td><strong>{award.title}</strong><span className="fine">{award.contractType || 'Avtalstyp saknas'} · CPV {award.cpv || 'saknas'}</span><span className="fine">{award.procurementId} · {date(award.publicationDate)}</span></td>
              <td><strong>{onSupplier&&award.supplier!=='Leverantör saknas'?<button className="supplier-link" onClick={()=>onSupplier(award.supplier,award.supplierId)}>{award.supplier}</button>:award.supplier}</strong>{award.supplierId && <span className="fine">{award.supplierId}</span>}</td>
              <td>{award.year || '—'}</td>
              <td title="Antal inkomna anbud på samma anbudsområde">{award.bids === null ? '—' : number(award.bids)}</td>
              <td><a className="source-link" href={safeUrl(award.sourceUrl)} target="_blank" rel="noopener noreferrer" aria-label={`Visa källpost för ${award.title}, ${award.supplier}`}>UHM <ExternalLink size={14} aria-hidden="true" /></a></td>
            </tr>)}</tbody>
          </table>
        </div>
        <p className="fine">En rad avser en leverantör på ett anbudsområde. Flera rader kan tillhöra samma upphandling. Anbud avser inkomna anbud på det matchade anbudsområdet.</p>
      </section>
    </>}

    <div className="source-note">
      <p><CheckCircle2 size={14} aria-hidden="true" /> Uppgifter: Upphandlingsmyndigheten · Bearbetning: Anbudskollen</p>
      <p className="fine">Hämtat {timestamp(data.fetchedAt)} (svensk tid) · {hasRows ? `Analyserad period ${period}` : 'Årsvis publicerad historik'} · Huvud-CPV {selectedCpv}</p>
      <a className="source-link" href={safeUrl(data.sourceUrl)} target="_blank" rel="noopener noreferrer">Öppna underlaget hos Upphandlingsmyndigheten <ExternalLink size={14} aria-hidden="true" /></a>
      {data.warnings.length > 0 && <details><summary>Om täckning och tolkning ({data.warnings.length})</summary><ul>{data.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details>}
    </div>
  </section>;
}
