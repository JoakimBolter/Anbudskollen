'use client';

import { useMemo, useState } from 'react';
import { Building2, ExternalLink, Search, Database, CheckCircle2, Info, ChevronDown } from 'lucide-react';
import { MUNICIPALITIES, municipalPhaseStatus, type MunicipalityPhase } from '@/lib/data/municipal-registry';
import type { IntegrationState } from '@/lib/data/integration-types';
import { date, number, safeUrl } from '@/lib/format';
import './municipality-directory.css';

function timestamp(value?: string) {
  return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('sv-SE', { timeZone: 'Europe/Stockholm', dateStyle: 'short', timeStyle: 'short' }) : '';
}
function Phase({ phase, state }: { phase: MunicipalityPhase; state?: IntegrationState }) {
  const status = municipalPhaseStatus(phase, state);
  const read = Boolean(state?.fetchedAt && (status.integrated || state.stale));
  return <div className="municipality-phase">
    <span className={'source-directory-status ' + status.tone}>{status.integrated ? <CheckCircle2 size={13}/> : <Info size={13}/>} {status.text}</span>
    {read && state?.count !== undefined && <span className="municipality-count"><strong>{number(state.count)} IT-poster</strong>{state.inspected !== undefined && ` av ${number(state.inspected)} kontrollerade källposter`}</span>}
    <p>{phase.note}</p>
    {state?.fetchedAt && <small>{state.stale ? 'Underlag från' : 'Hämtat'} {timestamp(state.fetchedAt)}</small>}
    {state?.lastAttemptAt && (!state.fetchedAt || state.lastAttemptAt !== state.fetchedAt) && <small>Senaste försök {timestamp(state.lastAttemptAt)}</small>}
    {state?.status === 'error' && <small className="municipality-error">{state.message}</small>}
    {phase.url && <a className="source-link" href={safeUrl(phase.url)} target="_blank" rel="noreferrer">{phase.mode === 'open' ? 'Kommunens annonslista' : phase.mode === 'signal' ? 'Originalregister' : 'Plan hos källan'}<ExternalLink size={12}/></a>}
    {phase.feedUrl && phase.feedUrl !== phase.url && <a className="source-link" href={safeUrl(phase.feedUrl)} target="_blank" rel="noreferrer">{phase.feedUrl.includes('search-service-api.') ? 'Teknisk datakälla · JSON' : 'Kompletterande Mercell-lista'}<ExternalLink size={12}/></a>}
  </div>;
}

export default function MunicipalityDirectory({ states, onExplore }: { states: IntegrationState[]; onExplore?: (id: string) => void }) {
  const [query, setQuery] = useState(''), [mode, setMode] = useState('all');
  const stateMap = useMemo(() => new Map(states.map(state => [state.id, state])), [states]);
  const rows = MUNICIPALITIES.map(municipality => {
    const open = stateMap.get(municipality.open.adapterId || ''), planned = stateMap.get(municipality.planned.adapterId || '');
    const integrated = municipalPhaseStatus(municipality.open, open).integrated || municipalPhaseStatus(municipality.planned, planned).integrated;
    const connected = Boolean(municipality.open.adapterId || municipality.planned.adapterId);
    return { municipality, open, planned, integrated, connected };
  });
  const terms = query.toLocaleLowerCase('sv-SE').trim().split(/\s+/).filter(Boolean);
  const shown = rows.filter(row => (mode !== 'integrated' || row.integrated) && (mode !== 'reference' || !row.connected) && (mode !== 'issues' || [row.open, row.planned].some(s => s?.status === 'error' || s?.stale)) && terms.every(term => [row.municipality.name, row.municipality.provider, row.municipality.note].join(' ').toLocaleLowerCase('sv-SE').includes(term)));
  const connected = rows.filter(row => row.connected).length, read = rows.filter(row => row.integrated).length;
  return <section className="municipality-directory" aria-labelledby="municipality-heading">
    <div className="municipality-heading"><span className="municipality-symbol"><Building2 size={25}/></span><div><span className="municipality-eyebrow">Kommunal täckning · Stockholms län</span><h2 id="municipality-heading">26 kommuner, källa för källa</h2><p>Pågående annonser och planerade inköp kontrolleras var för sig. Varje kommun finns med även när direktimport saknas.</p></div></div>
    <div className="municipality-metrics"><div><strong>26 / 26</strong><span>inköpssidor genomgångna</span></div><div><strong>{connected}</strong><span>kommuner med minst en anslutning</span></div><div><strong>{read}</strong><span>kommuner med aktuellt hämtresultat</span></div></div>
    <div className="municipality-controls"><label className="source-directory-search"><Search size={18}/><input aria-label="Sök kommun" placeholder="Sök kommun eller annonsportal…" value={query} onChange={event => setQuery(event.target.value)}/></label><label className="source-directory-select"><span>Kommunstatus</span><select value={mode} onChange={event => setMode(event.target.value)}><option value="all">Alla 26 kommuner</option><option value="integrated">Med hämtat underlag</option><option value="reference">Utan anslutet flöde</option><option value="issues">Hämtningsfel / äldre underlag</option></select></label></div>
    <p className="municipality-legend"><Info size={16}/><span><strong>Integrerad</strong> kräver ett lyckat hämtförsök. <strong>Komplement via Mercell</strong> visar en sekundär källa; kommunens Kommers-lista är då inte direktansluten. Noll IT-poster gäller just den kontrollerade listan. Planer kan vara äldre, och direktupphandlingar eller kommunala bolag kan saknas.</span></p>
    <div className="municipality-table-wrap"><table className="municipality-table"><thead><tr><th scope="col">Kommun & originalkälla</th><th scope="col">Pågående annonser</th><th scope="col">Planering & register</th></tr></thead><tbody>{shown.map(({ municipality: m, open, planned, connected }) => <tr key={m.id}>
      <th scope="row"><a className="municipality-name" href={safeUrl(m.url)} target="_blank" rel="noreferrer">{m.name}<ExternalLink size={14}/></a><span className="municipality-provider">{m.provider}</span><small className="municipality-review">Inköpssida granskad {date(m.reviewedAt)}</small><details className="municipality-notes"><summary>Täckning & fler länkar<ChevronDown size={13}/></summary><p>{m.note}</p>{m.buyerId && <p>Kommunens org.nr: {m.buyerId}. Gemensamma portaler kan även innehålla andra köpare.</p>}{m.links.map(link => <a key={link.url} href={safeUrl(link.url)} target="_blank" rel="noreferrer">{link.label}<ExternalLink size={12}/></a>)}</details>{connected && onExplore && <button className="button secondary small" onClick={() => onExplore(m.id)}><Database size={14}/>Visa underlag</button>}</th>
      <td><Phase phase={m.open} state={open}/></td><td><Phase phase={m.planned} state={planned}/></td>
    </tr>)}</tbody></table></div>
    {!shown.length && <p className="municipality-empty">Inga kommuner matchar filtret.</p>}
    <p className="fine">{shown.length} av 26 kommuner visas. En kommun utan direktanslutning kan ändå förekomma i TED eller det nationella annonsurvalet. Det räknas inte som verifierad kommunal fullständighet.</p>
  </section>;
}
