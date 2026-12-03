'use client';

import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, ExternalLink, FileSearch, Info, LoaderCircle, Radar, RefreshCw } from 'lucide-react';
import type { CompetitorProfile } from '@/lib/data/competitor-types';
import type { IntegrationBatch, MarketRecord } from '@/lib/data/integration-types';
import { frameworkEndSignal, supplierEvidence } from '@/lib/data/competitor-evidence';
import { date, money, safeUrl, today } from '@/lib/format';
import { Empty, Modal, SourceNote, Tag } from './app-ui';
import ProcurementDocuments from './procurement-documents';
import './competitor-evidence.css';

type Props = { profile: CompetitorProfile; refresh?: number; onBuyer: (name: string, id: string) => void; onBuyerOpportunities: (name: string, id: string) => void; onPlans: () => void };
const SOURCES = [['avropa-frameworks', 'Avropa'], ['licitera', 'Licitera']] as const;
const MATCH = { organisation: 'Organisationsnummer matchat', name: 'Namnträff – kontrollera identitet', review: 'Namnträff – organisationsnummer saknas i källan' };
function displayDate(value?: string) {
  if (!value) return 'Ej angivet';
  if (/^\d{4}-\d{2}$/.test(value)) return new Date(value + '-01T12:00:00Z').toLocaleDateString('sv-SE', { month: 'long', year: 'numeric' });
  return date(value);
}

export default function CompetitorEvidence({ profile, refresh = 0, onBuyer, onBuyerOpportunities, onPlans }: Props) {
  const [batches, setBatches] = useState<IntegrationBatch[]>([]), [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<string[]>([]), [retry, setRetry] = useState(0), [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState<MarketRecord | null>(null);
  useEffect(() => {
    const controller = new AbortController(); let active = true;
    setLoading(true); setErrors([]); setBatches([]);
    Promise.allSettled(SOURCES.map(async ([id, label]) => {
      const response = await fetch('/api/integrations?source=' + id, { signal: controller.signal });
      if (!response.ok) throw new Error(`${label} kunde inte läsas.`);
      const body = await response.json() as IntegrationBatch;
      if (!Array.isArray(body.items) || !body.source) throw new Error(`${label} gav ett oväntat svar.`);
      return body;
    })).then(results => {
      if (!active) return;
      setBatches(results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []));
      setErrors(results.flatMap(result => result.status === 'rejected' && result.reason.name !== 'AbortError' ? [result.reason.message] : []));
      setLoading(false);
    });
    return () => { active = false; controller.abort(); };
  }, [refresh, retry]);
  useEffect(() => { setExpanded(false); setSelected(null); }, [profile.supplier.key]);
  const matches = useMemo(() => supplierEvidence(batches.flatMap(batch => batch.items), profile.supplier), [batches, profile.supplier]);
  const shown = expanded ? matches : matches.slice(0, 4);
  const failed = batches.filter(batch => batch.source.status === 'error' || batch.source.stale);
  return <section className="panel ce-profile-evidence">
    <header className="ce-evidence-header"><div><h3>Ramavtal & kompletterande historik</h3><p>Avtalsperioder från Avropa och nyare tilldelningsposter från Licitera, kopplade till företaget.</p></div><button className="button secondary small" onClick={onPlans}><CalendarDays size={15}/>Alla planer & ramavtal</button></header>
    <div className="ce-evidence-content">
      <div className="ce-evidence-status">{batches.map(batch => <Tag key={batch.source.id} tone={batch.source.status === 'error' || batch.source.stale ? 'amber' : 'neutral'}>{batch.source.label} · {batch.source.stale ? 'äldre underlag' : batch.source.status === 'error' ? 'hämtningsfel' : `${matches.filter(match => match.record.sourceId === batch.source.id).length} matchade källposter`}</Tag>)}</div>
      {loading ? <p className="ce-critical-note" role="status"><LoaderCircle className="spin" size={17}/>Hämtar avtals- och månadsunderlag.</p> : (errors.length > 0 || failed.length > 0) && <div className="inline-note" role="status"><Info size={17}/><span>{errors.join(' ')} {failed.length > 0 && 'En källa kunde inte uppdateras. Senaste tillgängliga underlag kan visas.'}</span><button className="text-button" onClick={() => setRetry(value => value + 1)}><RefreshCw size={13}/>Försök igen</button></div>}
      {!loading && !shown.length ? <Empty title="Inga matchade källposter här">Det begränsade Avropa- och månadsunderlaget innehåller ingen säker koppling till detta företag. Det betyder inte att företaget saknar ramavtal eller nya affärer.</Empty> : <div className="ce-contract-grid">{shown.map(({ record, match }) => {
        const signal = frameworkEndSignal(record, today());
        return <article className="ce-contract-card" key={`${record.sourceId}:${record.id}`}>
          <div className="opportunity-meta"><span className="source-badge">{record.sourceLabel}</span><Tag tone={record.kind === 'framework' ? 'purple' : 'green'}>{record.kind === 'framework' ? 'Ramavtalspost' : 'Tilldelningspost'}</Tag>{match !== 'organisation' && <Tag tone="amber">Kontrollera namnträffen</Tag>}</div>
          <h4><button className="ce-contract-title" onClick={() => setSelected(record)}>{record.title}</button></h4>
          <p className="fine">{record.kind === 'framework' ? 'Ramavtalsansvarig: ' : 'Köpare: '}{record.buyer || 'Ej angiven'}</p>
          <dl>{record.kind === 'framework' ? <><div><dt>Avtalsstart</dt><dd>{displayDate(record.startsAt || record.startsPeriod)}</dd></div><div><dt>Avtalsslut enligt källa</dt><dd>{displayDate(record.endsAt)}</dd></div><div><dt>Maximal förlängning</dt><dd>{displayDate(record.maxEndsAt)}</dd></div></> : <><div><dt>{record.awardedAt ? 'Tilldelningsdatum' : record.publishedAt ? 'Publicerad' : 'Källperiod'}</dt><dd>{displayDate(record.awardedAt || record.publishedAt || record.sourcePeriod)}</dd></div><div><dt>Värde enligt källa</dt><dd>{money(record.value, record.currency)}</dd></div></>}<div><dt>Matchning</dt><dd>{MATCH[match]}</dd></div></dl>
          {(signal === 'within-year' || signal === 'past') && <p className="ce-framework-note"><strong>{signal === 'within-year' ? 'Angivet slutdatum inom 12 månader.' : 'Angivet slutdatum har passerat.'}</strong> Kontrollera eventuella förlängningar i originalavtalet. Detta är inte en bekräftad ny upphandling.</p>}
          <button className="button secondary small" onClick={() => setSelected(record)}><FileSearch size={14}/>Läs källpost</button>
        </article>;
      })}</div>}
      {matches.length > 4 && <button className="text-button ce-evidence-more" onClick={() => setExpanded(value => !value)}>{expanded ? 'Visa färre poster' : `Visa alla ${matches.length} källposter`}</button>}
      <p className="ce-framework-note">Dessa poster visas separat från UHM-statistiken eftersom källorna kan överlappa. Avropas ansvariga organisation är ramavtalsägare; senare avropskunder framgår inte automatiskt. Källornas perioder påverkas inte av profilens UHM-årsfilter.</p>
      <details><summary>Källperioder och hämtstatus</summary>{batches.map(batch => <div key={batch.source.id}><strong>{batch.source.label}</strong><SourceNote fetchedAt={batch.source.fetchedAt} warnings={[batch.source.message, ...batch.warnings]}/></div>)}</details>
    </div>
    {!!profile.buyers.length && <div className="ce-buyer-next"><h3>Hitta nästa affär hos samma kunder</h3><p>Sök aktuella IT-annonser hos kunder där företaget har identifierade tilldelningar. Sökningen använder köparnamn; kontrollera organisationsnumret i träffarna.</p><div className="ce-buyer-next-list">{profile.buyers.slice(0, 5).map(buyer => <button className="button secondary small" key={buyer.key} onClick={() => onBuyerOpportunities(buyer.name, buyer.id)}><Radar size={14}/>{buyer.name}</button>)}</div></div>}
    {selected && <Modal wide title="Källpost i konkurrentprofilen" subtitle={selected.sourceLabel} onClose={() => setSelected(null)}><div className="modal-content ce-record-detail"><Tag tone={selected.kind === 'framework' ? 'purple' : 'green'}>{selected.kind === 'framework' ? 'Ramavtal' : 'Tilldelningshistorik'}</Tag><h2>{selected.title}</h2><p>{selected.description || selected.itEvidence.text}</p>{selected.scopeNote && <div className="inline-note"><Info size={17}/>{selected.scopeNote}</div>}
      <dl className="award-facts">{[
        [selected.kind === 'framework' ? 'Ramavtalsansvarig' : 'Köpare', selected.buyer || 'Ej angiven'], ['Upphandlings-/avtals-ID', selected.procurementId || selected.noticeId || 'Ej angivet'], ['Avtalsstart', displayDate(selected.startsAt || selected.startsPeriod)], ['Avtalsslut', displayDate(selected.endsAt)], ['Maximal förlängning', displayDate(selected.maxEndsAt)], ['Tilldelningsdatum', displayDate(selected.awardedAt)], ['Publicerad', displayDate(selected.publishedAt)], ['Källperiod', displayDate(selected.sourcePeriod)], ['Värde enligt källan', money(selected.value, selected.currency)], ['Beloppets omfattning', selected.valueScope === 'contract' ? 'Kontraktsvärde enligt källan – kontrollera omfattningen i originalet' : selected.valueScope === 'framework-ceiling' ? 'Ramavtalets tak' : selected.valueScope === 'estimated' ? 'Uppskattat värde' : 'Ej preciserad'], ['Leverantörer i källposten', (selected.suppliers || []).map(supplier => `${supplier.name}${supplier.id ? ' (' + supplier.id + ')' : ''}`).join('; ') || 'Ej angivet'], ['IT-klassificering', selected.itEvidence.text], ...(selected.details || []).map(field => [field.label, field.value]),
      ].map(([label, value], index) => <div key={`${label}:${index}`}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>{selected.dateNote && <p className="fine">{selected.dateNote}</p>}
      <div className="modal-actions">{selected.buyer && <button className="button primary" onClick={() => { setSelected(null); onBuyer(selected.buyer, selected.buyerId); }}>Visa köparhistorik</button>}<a className="button secondary" href={safeUrl(selected.sourceUrl)} target="_blank" rel="noreferrer">Originalkälla<ExternalLink size={15}/></a>{selected.documentUrl && selected.documentUrl !== selected.sourceUrl && <a className="button secondary" href={safeUrl(selected.documentUrl)} target="_blank" rel="noreferrer">Källfil / dokument<ExternalLink size={15}/></a>}</div>
      {selected.kind === 'awarded' && <ProcurementDocuments title={selected.title} buyer={selected.buyer} buyerId={selected.buyerId} procurementId={selected.procurementId} sourceUrl={selected.sourceUrl} documentsUrl={selected.documentUrl} sourceKind="notice"/>}<SourceNote fetchedAt={selected.fetchedAt} warnings={['Tilldelningar och ramavtalsposter från flera källor kan avse samma affär. De adderas inte till profilens UHM-nyckeltal.']}/>
    </div></Modal>}
  </section>;
}
