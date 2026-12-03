'use client';

import { useEffect, useState } from 'react';
import { Building2, Check, Copy, Database, Download, ExternalLink, FileSearch, Info, Trophy } from 'lucide-react';
import type { CompetitorAward, CompetitorAwardDetail } from '@/lib/data/competitor-types';
import { date, exportCsv, money, number, safeUrl, today } from '@/lib/format';
import { Empty, ErrorState, Modal, Skeleton, SourceNote, Tag } from './app-ui';
import ProcurementDocuments from './procurement-documents';
import './competitor-evidence.css';

type Props = {
  selection: CompetitorAward;
  onClose: () => void;
  onBuyer: (name: string, id: string) => void;
  onSupplier: (name: string, id: string) => void;
  onBuyerOpportunities: (name: string, id: string) => void;
};

const VALUE_STATUS = {
  known: 'Hela upphandlingens kontrakterade värde',
  missing: 'Inget entydigt kontraktsvärde i det hämtade underlaget',
  conflict: 'Motstridiga värden i källan – beloppet visas inte',
  error: 'Beloppskällan kunde inte hämtas',
};

export default function CompetitorAwardDetailView({ selection, onClose, onBuyer, onSupplier, onBuyerOpportunities }: Props) {
  const [data, setData] = useState<CompetitorAwardDetail | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [tab, setTab] = useState('overview'), [copy, setCopy] = useState('');
  const [shareFallback, setShareFallback] = useState('');
  const params = new URLSearchParams({ procurementId: selection.procurementId, buyer: selection.buyer, buyerId: selection.buyerId, year: String(selection.year), database: selection.advertisingDatabase });
  const query = params.toString();
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    setLoading(true); setError(''); setData(null); setTab('overview'); setCopy(''); setShareFallback('');
    fetch('/api/competitors/award?' + query, { signal: controller.signal }).then(async response => {
      const body = await response.json() as CompetitorAwardDetail & { error?: string };
      if (!response.ok) throw new Error(body.error || 'Tilldelningen kunde inte hämtas.');
      return body;
    }).then(result => { if (active) setData(result); }).catch(reason => {
      if (active && reason.name !== 'AbortError') setError(reason.message);
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, [query, retry]);

  const award = data?.award || selection;
  const goBuyer = () => { onClose(); onBuyer(award.buyer, award.buyerId); };
  const goSupplier = (name: string, id: string) => { onClose(); onSupplier(name, id); };
  async function copyLink() {
    const link = window.location.href;
    try { await navigator.clipboard.writeText(link); setCopy('Länk kopierad'); }
    catch { setShareFallback(link); setCopy('Kopiera länken i fältet'); }
  }
  function download() {
    if (!data?.award) return;
    exportCsv(`tilldelning-${today()}.csv`, ['Upphandling', 'Upphandlings-ID', 'Köpare', 'Köparens org.nr', 'Annonsdatum', 'Datumtyp', 'Annonseringsår', 'Leverantör', 'Leverantörens org.nr', 'Anbudsområden', 'Kontrakterat värde', 'Beloppets omfattning', 'Valuta', 'Annonsdatabas', 'Källa'],
      data.winners.map(winner => [award.title, award.procurementId, award.buyer, award.buyerId, award.publicationDate, 'Ursprungsannonsens publiceringsdatum (UHM)', award.year, winner.name, winner.id || winner.rawId || '', winner.lotIds.join('; '), data.contractValue, 'Hela upphandlingen – upprepas på vinnarrader, får inte summeras mellan leverantörer', 'SEK', award.advertisingDatabase, award.sourceUrl]));
  }

  return <Modal wide title="Tilldelning i detalj" subtitle={selection.title === 'Hämtar tilldelning' ? undefined : selection.title} onClose={onClose}>
    <div className="modal-content competitor-award-detail">
      {loading ? <Skeleton/> : error ? <ErrorState error={error} onRetry={() => setRetry(value => value + 1)}/> : !data?.award && data?.sources.some(source => source.id === 'uhm' && source.status === 'error') ? <ErrorState error="UHM:s tilldelningsrader kunde inte hämtas. Tilldelningen går inte att bedöma förrän källan svarar." onRetry={() => setRetry(value => value + 1)}/> : !data?.award ? <Empty title="Tilldelningen kunde inte identifieras">Ingen post med denna kombination av köpare, år, annonsdatabas och upphandlings-ID kunde beläggas. Öppna tilldelningen igen från konkurrentprofilen.</Empty> : <>
        <div className="ce-detail-heading"><div><Tag tone="green"><Trophy size={14}/>UHM · tilldelningshistorik</Tag><h2>{award.title}</h2><button className="table-buyer" onClick={goBuyer}><Building2 size={16}/>{award.buyer}</button></div><div className="ce-detail-tools"><button className="button secondary small" onClick={copyLink}>{copy === 'Länk kopierad' ? <Check size={15}/> : <Copy size={15}/>}Kopiera länk</button><button className="button secondary small" onClick={download} disabled={!data.winners.length}><Download size={15}/>Exportera</button></div></div>
        {copy && <p className="fine" role="status">{copy}. Sidans åtkomst gäller även delade länkar.</p>}
        {shareFallback && <label className="field-label"><span>Länk till tilldelningen</span><input readOnly value={shareFallback} onFocus={event => event.currentTarget.select()}/></label>}
        <div className="ce-award-metrics"><div><span>Kontrakterat värde</span><strong>{money(data.contractValue)}</strong><small>{VALUE_STATUS[data.valueStatus]}</small></div><div><span>Identifierade vinnare</span><strong>{number(data.winners.length)}</strong><small>{data.partial ? 'Ofullständigt källunderlag' : 'I denna upphandling'}</small></div><div><span>Annonsdatum</span><strong>{date(award.publicationDate)}</strong><small>Ursprungsannons · inte beslutsdatum</small></div></div>
        <p className="ce-critical-note"><Info size={17}/><span>Värdet avser hela upphandlingen och kan omfatta flera vinnare, delområden och optioner. Leverantörernas individuella andelar och fakturerade försäljning framgår inte här.</span></p>
        {data.partial && <div className="inline-note" role="status"><Info size={18}/><span>En eller flera källor är ofullständiga. Saknade vinnare, belopp och anbudstal ska inte läsas som noll.</span></div>}
        <div className="tabs ce-detail-tabs" role="tablist" aria-label="Tilldelningens underlag">
          {[["overview", "Affären & vinnarna"], ["documents", "Dokument & beslut"], ["sources", "Källor & kontroll"]].map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}>{label}</button>)}
        </div>
        {tab === 'overview' && <div className="ce-tab-content">
          <dl className="award-facts ce-facts"><div><dt>Köpare</dt><dd><button className="table-buyer" onClick={goBuyer}>{award.buyer}</button><small>{award.buyerId || 'Organisationsnummer saknas'}</small></dd></div><div><dt>Upphandlings-ID</dt><dd>{award.procurementId}</dd></div><div><dt>Annonsdatabas</dt><dd>{award.advertisingDatabase || 'Ej angiven'}</dd></div><div><dt>Annonseringsår</dt><dd>{award.year}</dd></div><div><dt>Kompetensområde</dt><dd>{award.cpvLabel || 'IT-tjänster'}<small>CPV {(award.cpvs || [award.cpv]).filter(Boolean).join(', ') || 'saknas'}</small></dd></div><div><dt>Avtalsform</dt><dd>{award.contractType || 'Ej angiven'}</dd></div><div><dt>Tilldelningsbeslutets datum</dt><dd>Ej tillgängligt i detta underlag</dd></div><div><dt>Avtalsperiod</dt><dd>Kontrollera tecknat avtal</dd></div></dl>
          <section><div className="ce-section-heading"><h3>Vinnande leverantörer</h3><span>{number(data.winners.length)} identifierade</span></div><div className="table-scroll" tabIndex={0} role="region" aria-label="Vinnare och anbudsområden"><table className="data-table"><thead><tr><th scope="col">Leverantör</th><th scope="col">Organisationsnummer</th><th scope="col">Anbudsområden i källan</th></tr></thead><tbody>{data.winners.map(winner => <tr key={winner.key}><td><button className="supplier-link" onClick={() => goSupplier(winner.name, winner.id)}>{winner.name || winner.id || 'Namn saknas'}</button>{!winner.id && <span className="table-sub">Juridisk identitet behöver kontrolleras</span>}</td><td>{winner.id || winner.rawId || 'Ej angivet'}</td><td>{winner.lotIds.length ? winner.lotIds.join(', ') : 'Ej angivet'}</td></tr>)}</tbody></table></div>{data.winners.length > 1 && <p className="fine">Flera vinnare kan vara tilldelade olika delområden eller finnas i samma ramavtal. Det är inte i sig belägg för partnerskap eller ett gemensamt anbud.</p>}</section>
          <section><div className="ce-section-heading"><h3>Konkurrens per anbudsområde</h3><span>Rapporterade anbud</span></div>{data.lots.length ? <div className="table-scroll" tabIndex={0} role="region" aria-label="Anbud per delområde"><table className="data-table"><thead><tr><th scope="col">Anbudsområde</th><th scope="col">Antal anbud</th><th scope="col">Vinnare i delområdet</th></tr></thead><tbody>{data.lots.map((lot, index) => <tr key={lot.id || `unknown:${index}`}><td>{lot.id || 'Ej angivet'}</td><td><strong>{lot.bids === null ? 'Ej belagt' : number(lot.bids)}</strong></td><td>{lot.winners.length ? lot.winners.map(winner => <button key={winner.key} className="supplier-link ce-lot-winner" onClick={() => goSupplier(winner.name, winner.id)}>{winner.name || winner.id}</button>) : 'Koppling till vinnare saknas'}</td></tr>)}</tbody></table></div> : <p className="fine">Inga entydigt identifierade anbudsområden i underlaget.</p>}<p className="fine">Antal anbud avser respektive anbudsområde. Det visar inte vilka andra leverantörer som deltog, deras priser eller hur många affärer vinnaren förlorat.</p></section>
          <div className="ce-next-step"><div><FileSearch size={22}/><div><h3>Förstå varför leverantören vann</h3><p>Begär tilldelningsbeslut och utvärderingsprotokoll för att se krav, poäng, priser och skäl bakom resultatet.</p></div></div><button className="button primary" onClick={() => setTab('documents')}>Hitta beslutsunderlag</button></div>
          <div className="modal-actions"><button className="button secondary" onClick={goBuyer}>Köparens övriga tilldelningar</button><button className="button secondary" onClick={() => { onClose(); onBuyerOpportunities(award.buyer, award.buyerId); }}>Sök nya affärer hos köparen</button></div>
        </div>}
        {tab === 'documents' && <div className="ce-tab-content"><ProcurementDocuments title={award.title} buyer={award.buyer} buyerId={award.buyerId} procurementId={award.procurementId} advertisingDatabase={award.advertisingDatabase} sourceUrl={award.sourceUrl} sourceKind="uhm"/></div>}
        {tab === 'sources' && <div className="ce-tab-content"><h3>Granska de uppgifter som analysen bygger på</h3><p>Vinnare, anbudstal och värden hämtas ur separata UHM-datamängder. De kopplas med upphandlings-ID, köparidentitet, annonseringsår och annonsdatabas. Olika belopp eller motstridiga anbudstal lämnas utan sammanräkning.</p><div className="ce-source-list">{data.sources.map(source => <article key={source.id}><Database size={18}/><div><strong>{source.label}</strong><p>{source.message || (source.status === 'ok' ? 'Källan har kontrollerats.' : 'Underlaget är ofullständigt.')}</p><small>{source.fetchedAt ? `Hämtat ${new Date(source.fetchedAt).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm' })}` : 'Hämtningstid saknas'}</small></div><Tag tone={source.status === 'ok' ? 'green' : 'amber'}>{source.status === 'ok' ? 'Läst' : source.status === 'error' ? 'Hämtningsfel' : 'Begränsat'}</Tag><a className="source-link" href={safeUrl(source.url)} target="_blank" rel="noreferrer">Läs formatterat underlag<ExternalLink size={14}/></a></article>)}</div><SourceNote fetchedAt={data.fetchedAt} warnings={data.warnings}/></div>}
      </>}
    </div>
  </Modal>;
}
