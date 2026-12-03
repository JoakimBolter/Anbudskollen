'use client';

import { useEffect, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Database, ExternalLink, FileText, Info, Layers3, Trophy } from 'lucide-react';
import type { UhmSourceResult, UhmSourceRow } from '../lib/data/uhm-source';
import { date, number, safeUrl } from '../lib/format';
import { Empty, ErrorState, Skeleton, SourceNote, Tag } from './app-ui';
import ProcurementDocuments from './procurement-documents';

const known = (value?: string) => value && !/^(uppgift saknas|saknas|ej angivet|null|undefined)$/i.test(value.trim()) ? value : '';
const exact = (value: string) => '^' + value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$';
const relatedDataset = { winners: '582c2145-af7d-4eb5-a02d-dffd60585ff0', values: 'a616c14a-3068-407f-a591-f1e2f142e1d2' };

function relatedSource(row: UhmSourceRow, kind: keyof typeof relatedDataset) {
  if (!known(row['upphandlings-id']) || !known(row['år']) || !known(row['annonsdatabas']) || !(known(row['organisationsnummer för köpare']) || known(row['namn för köpare']))) return '';
  const params = new URLSearchParams({
    [kind === 'values' ? '\uFEFFupphandlings-id' : 'upphandlings-id']: exact(row['upphandlings-id']),
    'år': exact(row['år']), 'annonsdatabas': exact(row['annonsdatabas']), 'huvudsaklig cpv-kod': '^72',
  });
  if (known(row['organisationsnummer för köpare'])) params.set('organisationsnummer för köpare', exact(row['organisationsnummer för köpare']));
  else params.set('namn för köpare', exact(row['namn för köpare']));
  return safeUrl(`https://catalog.upphandlingsmyndigheten.se/rowstore/dataset/${relatedDataset[kind]}/json?${params}`);
}

function currencyValue(raw?: string) {
  const value = known(raw)?.replace(/\s/g, '').replace(',', '.');
  if (!value || !/^\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value))) return 'Ej rapporterat';
  return new Intl.NumberFormat('sv-SE', { style: 'currency', currency: 'SEK', maximumFractionDigits: 2 }).format(Number(value));
}

function SourceRecord({ row, result, index }: { row: UhmSourceRow; result: UhmSourceResult; index: number }) {
  const title = known(row['upphandlingens titel']) || 'Titel saknas i källan';
  const buyer = known(row['namn för köpare']) || 'Köpare saknas i källan';
  const supplier = known(row['namn för leverantör']);
  const supplierId = known(row['organisationsnummer för leverantör']);
  const supplierParams = new URLSearchParams({ vy: 'konkurrenter', namn: supplier || '' });
  if (supplierId) supplierParams.set('orgnr', supplierId);
  const valueLink = result.dataset.kind !== 'values' ? relatedSource(row, 'values') : '';
  const winnersLink = result.dataset.kind !== 'winners' ? relatedSource(row, 'winners') : '';
  return <article className="source-record panel">
    <header className="source-record-heading">
      <div><p className="eyebrow">POST {number((result.page - 1) * result.pageSize + index + 1)} · {known(row['upphandlings-id']) || 'ID SAKNAS'}</p><h2>{title}</h2><p>{buyer}</p></div>
      <Tag tone={result.dataset.kind === 'winners' ? 'green' : 'blue'}>{result.dataset.kind === 'winners' ? <Trophy size={14}/> : <Database size={14}/>} {result.dataset.title}</Tag>
    </header>
    <dl className="source-facts">
      <div className="source-fact"><dt>Köpare</dt><dd>{buyer}<span className="fine">Org.nr {known(row['organisationsnummer för köpare']) || 'saknas'}</span></dd></div>
      {result.dataset.kind === 'winners' && <div className="source-fact"><dt>Vinnande leverantör</dt><dd>{supplier || supplierId ? <a className="supplier-link" href={'/?' + supplierParams}>{supplier || supplierId}</a> : 'Ej rapporterat'}<span className="fine">Org.nr {supplierId || 'saknas'}</span></dd></div>}
      <div className="source-fact"><dt>Annonsdatum (UHM)</dt><dd>{date(known(row['publiceringsdatum']), true)}<span className="fine">Ursprungsannonsens publiceringsdatum</span></dd></div>
      <div className="source-fact"><dt>Annonseringsår</dt><dd>{known(row['år']) || 'Ej rapporterat'}</dd></div>
      {result.dataset.kind === 'values' && <div className="source-fact"><dt>Kontrakterat värde</dt><dd>{currencyValue(row['kontrakterat värde'])}<span className="fine">Hela upphandlingen · SEK</span></dd></div>}
      {result.dataset.kind === 'bids' && <div className="source-fact"><dt>Antal anbud</dt><dd>{known(row['antal anbud']) || 'Ej rapporterat'}<span className="fine">För detta anbudsområde</span></dd></div>}
      <div className="source-fact"><dt>Avtalsform</dt><dd>{known(row['typ av avtal']) || 'Ej rapporterat'}</dd></div>
      <div className="source-fact"><dt>Annonsdatabas</dt><dd>{known(row['annonsdatabas']) || 'Ej rapporterat'}</dd></div>
      {known(row['anbudsområdes-id']) && <div className="source-fact"><dt>Anbudsområde</dt><dd>{row['anbudsområdes-id']}</dd></div>}
      <div className="source-fact"><dt>Huvudsaklig CPV-kod</dt><dd>{known(row['huvudsaklig cpv-kod']) || 'Ej rapporterat'}</dd></div>
    </dl>
    {(valueLink || winnersLink) && <div className="source-related-links">
      {valueLink && <a className="button secondary small" href={valueLink}>Visa upphandlingens kontraktsvärde<ChevronRight size={15}/></a>}
      {winnersLink && <a className="button secondary small" href={winnersLink}>Visa vinnande leverantörer<ChevronRight size={15}/></a>}
    </div>}
    <details className="source-all-fields"><summary><Database size={16}/>Alla uppgifter i källposten</summary>
      <div className="table-scroll"><table className="data-table compact-table"><thead><tr><th>Uppgift</th><th>Värde i UHM:s data</th></tr></thead><tbody>{Object.entries(row).sort(([a], [b]) => a.localeCompare(b, 'sv')).map(([label, value]) => <tr key={label}><th scope="row">{label}</th><td>{known(value) || 'Uppgift saknas'}</td></tr>)}</tbody></table></div>
    </details>
    <details className="source-all-fields"><summary><FileText size={16}/>Dokument &amp; tilldelningsbeslut</summary>
      <ProcurementDocuments title={title} buyer={buyer} buyerId={known(row['organisationsnummer för köpare'])} procurementId={known(row['upphandlings-id'])} sourceUrl={result.sourceUrl} advertisingDatabase={known(row['annonsdatabas'])} sourceKind="uhm"/>
    </details>
  </article>;
}

export default function UhmSourceView() {
  const [source, setSource] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<UhmSourceResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const sync = () => { const params = new URLSearchParams(window.location.search); setSource(params.get('source') || ''); setPage(1); };
    sync(); window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  useEffect(() => {
    if (source === null) return;
    if (!source) { setError('Ingen källänk angavs. Öppna källunderlaget från en tilldelning, köparanalys eller leverantörsprofil.'); setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true); setError(''); setData(null);
    fetch('/api/source?' + new URLSearchParams({ source, page: String(page) }), { signal: controller.signal })
      .then(async response => { const body = await response.json() as UhmSourceResult & { error?: string }; if (!response.ok) throw new Error(body.error || 'Källan kunde inte hämtas.'); return body; })
      .then(setData).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Källan kunde inte hämtas.'); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [source, page, refresh]);
  function changePage(next: number) { setPage(next); window.scrollTo({ top: 0, behavior: 'smooth' }); }

  return <main className="source-page">
    <div className="source-topbar"><a className="brand" href="/"><span className="brand-symbol"><Layers3 size={25}/></span><span>Anbudskollen<span className="brand-caption">INSIKT FÖRE ANBUD</span></span></a><a className="button secondary small" href="/"><ArrowLeft size={16}/>Till affärsportalen</a></div>
    <header className="source-intro"><p className="eyebrow">KÄLLUNDERLAG · UPPHANDLINGSMYNDIGHETEN</p><h1>UHM:s uppgifter, i läsbart format</h1><p>Granska köpare, vinnande leverantörer och upphandlingsuppgifter direkt här. IT-tjänster och IT-konsulter med huvud-CPV 72 är alltid grundurvalet.</p></header>
    {loading ? <section className="panel" aria-live="polite"><Skeleton/></section> : error ? <section className="panel"><ErrorState error={error} onRetry={() => setRefresh(value => value + 1)}/></section> : data && <>
      <section className="panel source-meta" aria-label="Om källunderlaget">
        <div className="section-heading"><div><h2>{data.dataset.title}</h2><p>{data.dataset.description}</p></div><Tag tone="green">{number(data.total)} källposter</Tag></div>
        <div className="source-filter-list"><div className="source-filter"><span>Period</span><strong>{data.period} · annonseringsår</strong></div><div className="source-filter"><span>Uppgiftslämnare</span><strong>Upphandlingsmyndigheten</strong></div><div className="source-filter"><span>Bearbetning</span><strong>Anbudskollen</strong></div></div>
        <SourceNote fetchedAt={data.fetchedAt} warnings={['Visar uppgifter ur UHM:s publicerade öppna data. Hämtningstid avser den här källhämtningen.']}/>
        <details className="source-technical"><summary>Urval och filter</summary><dl className="source-filter-list">{data.filters.map(filter => <div className="source-filter" key={filter.label}><dt>{filter.label}</dt><dd>{filter.value}</dd></div>)}</dl><p className="fine">Källunderlaget visar hela det valda urvalet, 50 poster per sida. Datumet för datamängdens senaste publicering framgår inte av API-svaret.</p></details>
      </section>
      <section className="panel source-explanation"><h2><Info size={18}/>Så tolkar du uppgifterna</h2>{data.warnings.map(warning => <p key={warning}>{warning}</p>)}{data.dataset.kind !== 'values' && <p>Den här datamängden saknar kontraktsvärden. Välj ”Visa upphandlingens kontraktsvärde” på en post för att läsa det separat rapporterade beloppet, när ett sådant finns.</p>}<a className="source-link" href={data.sourceInformationUrl} target="_blank" rel="noreferrer">Om UHM:s öppna data<ExternalLink size={14}/></a></section>
      {!data.rows.length ? <section className="panel"><Empty title="Inga källposter i urvalet">UHM har inga rapporterade rader som matchar dessa filter inom IT-tjänster. Det betyder inte att ett avtal eller tilldelningsbeslut saknas.</Empty></section> : <section className="source-record-list" aria-label="Källposter">{data.rows.map((row, index) => <SourceRecord key={data.page + ':' + index} row={row} result={data} index={index}/>)}</section>}
      <nav className="pagination" aria-label="Källunderlagets sidor"><span>{data.rows.length ? `${number((page - 1) * data.pageSize + 1)}–${number((page - 1) * data.pageSize + data.rows.length)} av ${number(data.total)} poster` : `${number(data.total)} poster`}</span><div><button className="button secondary small" disabled={page === 1} onClick={() => changePage(page - 1)}><ChevronLeft size={16}/>Föregående</button><button className="button secondary small" disabled={!data.hasMore} onClick={() => changePage(page + 1)}>Nästa<ChevronRight size={16}/></button></div></nav>
      <details className="panel source-technical"><summary>Teknisk källa för utvecklare</summary><p>Den läsbara vyn ovan återger samma källposter med rubriker och förklaringar. Följande länk öppnar den oformaterade datafilen för den visade sidan.</p><a className="source-link" href={data.sourceUrl} target="_blank" rel="noreferrer">Öppna rådata (JSON)<ExternalLink size={14}/></a><p className="fine">Datamängdens ID: {data.dataset.id}</p></details>
    </>}
  </main>;
}
