'use client';

import { useMemo, useState } from 'react';
import { Search, Database, ExternalLink, CheckCircle2, KeyRound, Info, ChevronDown, ChevronLeft, ChevronRight, FileSearch, AlertCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import type { IntegrationState, SourceDefinition } from '@/lib/data/integration-types';
import { SOURCE_GROUPS, SOURCE_REGISTRY } from '@/lib/data/source-registry';
import { number } from '@/lib/format';
import MunicipalityDirectory from './municipality-directory';
import './source-directory.css';

type Props = { states?: IntegrationState[]; onExplore?: (sourceId: string) => void; onExploreMunicipality?: (id: string) => void; refresh?: number };
type Mode = 'all' | 'adapters' | 'access' | 'references';

function fold(value: string) { return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('sv-SE'); }
function timestamp(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  return new Date(value).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short', timeStyle: 'short' });
}
function statusPresentation(source: SourceDefinition, state?: IntegrationState) {
  const status = state?.status || source.status;
  if (state?.stale) return { text: 'Sparat underlag · behöver uppdateras', className: 'warning', Icon: RefreshCw };
  if (status === 'ok' && state?.fetchedAt) return { text: 'Data hämtad', className: 'success', Icon: CheckCircle2 };
  if (status === 'partial' && state?.fetchedAt) return { text: 'Begränsat underlag', className: 'warning', Icon: Info };
  if (status === 'error') return { text: 'Hämtning misslyckades', className: 'error', Icon: AlertCircle };
  if (status === 'requires-access') return { text: 'Åtkomst behövs', className: 'access', Icon: KeyRound };
  if (status === 'out-of-scope') return { text: 'Utanför IT-urvalet', className: 'neutral', Icon: ShieldCheck };
  if (source.adapter) return { text: 'Anslutning finns · ej kontrollerad här', className: 'neutral', Icon: Database };
  return { text: 'Källreferens · ej importerad', className: 'neutral', Icon: FileSearch };
}

export default function SourceDirectory({ states = [], onExplore, onExploreMunicipality, refresh = 0 }: Props) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('all');
  const [mode, setMode] = useState<Mode>('all');
  const [page, setPage] = useState(1);
  const stateMap = useMemo(() => new Map(states.map(state => [state.id, state])), [states, refresh]);
  const sources = useMemo(() => {
    const terms = fold(query).trim().split(/\s+/).filter(Boolean);
    return SOURCE_REGISTRY.filter(source => {
      const state = stateMap.get(source.id);
      const status = state?.status || source.status;
      if (group !== 'all' && source.group !== group) return false;
      if (mode === 'adapters' && !source.adapter) return false;
      if (mode === 'access' && status !== 'requires-access') return false;
      if (mode === 'references' && (source.adapter || status === 'requires-access')) return false;
      const text = fold([source.label, source.role, source.access, source.message, ...(source.aliases || [])].join(' '));
      return terms.every(term => text.includes(term));
    });
  }, [query, group, mode, stateMap]);
  const pageSize = 12;
  const pages = Math.max(1, Math.ceil(sources.length / pageSize));
  const safePage = Math.min(page, pages);
  const visible = sources.slice((safePage - 1) * pageSize, safePage * pageSize);
  const connected = SOURCE_REGISTRY.filter(source => source.adapter).length;
  const current = SOURCE_REGISTRY.filter(source => {
    const state = stateMap.get(source.id);
    return source.adapter && state && ['ok', 'partial'].includes(state.status) && state.fetchedAt && !state.stale;
  }).length;
  const access = SOURCE_REGISTRY.filter(source => (stateMap.get(source.id)?.status || source.status) === 'requires-access').length;
  function filterMode(value: Mode) { setMode(value); setPage(1); }

  return <section className="source-directory" aria-label="Källor och datatäckning">
    <div className="source-directory-intro">
      <div className="source-directory-symbol"><Database size={26}/></div>
      <div><h2>Se vad underlaget bygger på</h2><p>Aktuella annonser, historik och tidiga signaler har olika täckning. Här kan du se vilka anslutningar som finns, vad som faktiskt har hämtats och hur du når övriga källor.</p></div>
    </div>

    <div className="source-directory-metrics">
      <button onClick={() => filterMode('adapters')} aria-pressed={mode === 'adapters'}><Database size={20}/><span><strong>{connected}</strong><span>dataflöden med anslutning</span></span><small>{current ? `${current} har aktuellt hämtresultat i denna vy` : 'Hämtstatus visas när respektive källa lästs'}</small></button>
      <button onClick={() => filterMode('access')} aria-pressed={mode === 'access'}><KeyRound size={20}/><span><strong>{access}</strong><span>kräver åtkomst eller rättighet</span></span><small>Konto, avtal eller godkänd användning</small></button>
      <div><ShieldCheck size={20}/><span><strong>IT</strong><span>är portalens grundurval</span></span><small>Datakällornas totaler är inte vår marknadstäckning</small></div>
    </div>

    <div className="source-coverage-note"><Info size={19}/><p><strong>Fler källor är inte samma sak som full täckning.</strong> Samma affär kan återpubliceras i flera tjänster. Direktupphandlingar och avrop kan saknas i publika flöden. En källreferens i listan innebär att du kan gå vidare till källan; dess data är inte importerad i portalen.</p></div>

    <MunicipalityDirectory states={states} onExplore={onExploreMunicipality}/>

    <div className="source-directory-controls">
      <label className="source-directory-search"><Search size={19}/><input aria-label="Sök bland datakällor" placeholder="Sök källa, varumärke eller innehåll…" value={query} onChange={event => { setQuery(event.target.value); setPage(1); }}/></label>
      <label className="source-directory-select"><span>Visa</span><select value={mode} onChange={event => filterMode(event.target.value as Mode)}><option value="all">Alla källor</option><option value="adapters">Med anslutning</option><option value="access">Åtkomst behövs</option><option value="references">Källreferenser</option></select></label>
    </div>
    <div className="source-directory-groups" aria-label="Typ av datakälla"><button aria-pressed={group === 'all'} onClick={() => { setGroup('all'); setPage(1); }}>Alla typer</button>{SOURCE_GROUPS.map(([id, label]) => <button key={id} aria-pressed={group === id} onClick={() => { setGroup(id); setPage(1); }}>{label}</button>)}</div>
    <p className="source-directory-result-count" role="status">{number(sources.length)} källposter{query ? ` matchar ”${query}”` : ''} · varumärken och åtkomstkanaler kan dela ursprung</p>

    {visible.length ? <div className="source-directory-grid">{visible.map(source => {
      const state = stateMap.get(source.id);
      const presentation = statusPresentation(source, state);
      const StatusIcon = presentation.Icon;
      const successful = Boolean(state?.fetchedAt && ['ok', 'partial'].includes(state.status));
      const cached = Boolean(state?.stale && state.fetchedAt);
      const showCount = (successful || cached) && typeof state?.count === 'number';
      return <article className="source-directory-card" key={source.id}>
        <div className="source-directory-card-heading"><span className="source-directory-category">{SOURCE_GROUPS.find(([id]) => id === source.group)?.[1]}</span><h3>{source.label}</h3><span className={'source-directory-status ' + presentation.className}><StatusIcon size={14}/>{presentation.text}</span></div>
        <p className="source-directory-role">{source.role}</p>
        <p className="source-directory-message">{state?.message || source.message}</p>
        {(showCount || state?.fetchedAt || state?.lastAttemptAt) && <div className="source-directory-freshness">
          {showCount && <span><strong>{number(state!.count!)}</strong> {cached ? 'poster i sparat underlag' : 'poster i hämtat underlag'}</span>}
          {state?.fetchedAt && <span>{cached ? 'Underlaget hämtades' : 'Hämtat'} {timestamp(state.fetchedAt)}</span>}
          {state?.lastAttemptAt && (!state.fetchedAt || state.lastAttemptAt !== state.fetchedAt) && <span>Senaste försök {timestamp(state.lastAttemptAt)}</span>}
          {state?.sourceUpdatedAt && <span>Källans datering: {timestamp(state.sourceUpdatedAt) || state.sourceUpdatedAt}</span>}
        </div>}
        <details className="source-directory-details"><summary>Åtkomst, villkor och täckning<ChevronDown size={15}/></summary><dl><div><dt>Åtkomst</dt><dd>{source.access}</dd></div><div><dt>Återanvändning</dt><dd>{state?.license || source.license}</dd></div>{state?.cadence && <div><dt>Uppdatering</dt><dd>{state.cadence}</dd></div>}{source.aliases?.length ? <div><dt>Relaterade namn eller kanaler</dt><dd>{source.aliases.join(' · ')}</dd></div> : null}{source.requires?.length ? <div><dt>Behövs för anslutning</dt><dd>{source.requires.join('. ')}.</dd></div> : null}{state?.message && state.message !== source.message && <div><dt>Om källan</dt><dd>{source.message}</dd></div>}</dl></details>
        <div className="source-directory-card-actions">{source.adapter && onExplore && <button className="button secondary small" onClick={() => onExplore(source.id)}><Database size={14}/>{(state?.status || source.status) === 'requires-access' ? 'Visa anslutningsstatus' : 'Visa underlag'}</button>}<a className="source-link" href={source.url} target="_blank" rel="noreferrer">Besök källa<ExternalLink size={13}/></a>{source.documentationUrl && <a className="source-link" href={source.documentationUrl} target="_blank" rel="noreferrer">Åtkomst & villkor<ExternalLink size={13}/></a>}</div>
      </article>;
    })}</div> : <div className="source-directory-empty"><FileSearch size={28}/><h3>Inga källor matchar urvalet</h3><p>Prova ett annat namn eller välj alla källtyper.</p><button className="button secondary" onClick={() => { setQuery(''); setGroup('all'); setMode('all'); setPage(1); }}>Rensa urvalet</button></div>}

    {pages > 1 && <div className="source-directory-pagination"><span>Sida {safePage} av {pages}</span><div><button className="button secondary small" disabled={safePage === 1} onClick={() => setPage(safePage - 1)}><ChevronLeft size={15}/>Föregående</button><button className="button secondary small" disabled={safePage >= pages} onClick={() => setPage(safePage + 1)}>Nästa<ChevronRight size={15}/></button></div></div>}
    <div className="source-directory-method"><h3>Så läser du källstatusen</h3><p><strong>Data hämtad</strong> betyder att ett hämtförsök gav ett läsbart svar. <strong>Begränsat underlag</strong> kan avse ett tidsurval, en maximal filstorlek eller delar som saknas. Ingen av statusarna garanterar att alla affärer finns med. Ett fel redovisas som fel och ska inte tolkas som noll upphandlingar.</p><a className="source-link" href="https://www.konkurrensverket.se/upphandling/registrerade-annonsdatabaser/annonsdatabasregistret/" target="_blank" rel="noreferrer">Konkurrensverkets register över annonsdatabaser<ExternalLink size={13}/></a></div>
  </section>;
}
