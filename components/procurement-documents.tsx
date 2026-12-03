'use client';

import { useId, useRef, useState } from 'react';
import { Check, Copy, ExternalLink, FileSearch } from 'lucide-react';

export type ProcurementDocumentsProps = {
  title: string;
  buyer: string;
  buyerId?: string;
  procurementId?: string;
  sourceUrl?: string;
  documentsUrl?: string;
  advertisingDatabase?: string;
  sourceKind?: 'uhm' | 'notice';
};

const GUIDANCE = {
  documents: 'https://www.upphandlingsmyndigheten.se/gora-affarer-med-offentlig-sektor/forbered-och-planera-for-att-lamna-anbud/',
  questions: 'https://www.upphandlingsmyndigheten.se/gora-affarer-med-offentlig-sektor/fragor-och-svar-vid-upphandling/',
  disclosure: 'https://www.upphandlingsmyndigheten.se/gora-affarer-med-offentlig-sektor/offentlighet-och-sekretess--for-leverantorer/sekretess-i-offentlig-upphandling/',
  publicAccess: 'https://www.upphandlingsmyndigheten.se/regler-och-lagstiftning/andra-regler-som-kan-bli-aktuella/offentlighet-och-sekretess/',
};

function webUrl(value?: string): string | null {
  try {
    const url = new URL(value || '');
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function isUhmUrl(value: string | null): boolean {
  if (!value) return false;
  const host = new URL(value).hostname;
  return host === 'upphandlingsmyndigheten.se' || host.endsWith('.upphandlingsmyndigheten.se');
}

function isRawStatistics(value: string | null): boolean {
  return Boolean(value && isUhmUrl(value) && new URL(value).pathname.startsWith('/rowstore/'));
}

function context(value: string | undefined, maximum = 300): string {
  const text = (value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maximum);
  return /^(köpare saknas(?: i källan)?|titel saknas|uppgift saknas|ej angivet)$/i.test(text) ? '' : text;
}

/** A draft for the user to review and send through the buyer's own contact route. */
export function procurementDocumentsRequest(props: ProcurementDocumentsProps): string {
  const title = context(props.title, 500) || '[upphandlingens titel]';
  const buyer = context(props.buyer) || '[köparens namn]';
  const buyerId = context(props.buyerId, 80);
  const procurementId = context(props.procurementId, 160);
  const database = context(props.advertisingDatabase, 160);
  const source = webUrl(props.sourceUrl);
  const statisticalSource = props.sourceKind === 'uhm' || isUhmUrl(source);
  const references = [
    `Köpare: ${buyer}`,
    buyerId ? `Köparens organisationsnummer: ${buyerId}` : '',
    procurementId ? `Upphandlings-ID i källan: ${procurementId}` : '',
    database ? `Annonsdatabas enligt källan: ${database}` : '',
    source ? `${statisticalSource ? 'Referens i Upphandlingsmyndighetens data' : 'Referensannons'}: ${source}` : '',
  ].filter(Boolean).join('\n');

  return `Ämne: Begäran om handlingar – ${title}

Hej,

Jag önskar ta del av följande befintliga handlingar för upphandlingen ”${title}”, i de delar handlingarna kan lämnas ut:

• Upphandlingsdokument med bilagor samt publicerade kompletteringar, frågor och svar.
• Tilldelningsbeslut, om beslut har fattats.
• Utvärderingsprotokoll eller motsvarande dokumentation, om den finns.
• Tecknat kontrakt eller ramavtal med bilagor, om avtal har tecknats.

${references}

${procurementId ? 'Upphandlings-ID:t kommer från annons- eller statistikkällan och kan skilja sig från ert diarienummer. ' : ''}Hjälp mig gärna att identifiera rätt diarienummer om det behövs.

Jag tar gärna emot handlingarna digitalt om möjligt. Meddela mig innan eventuella avgifter uppstår. Om någon handling ännu inte finns, ange gärna det. Om delar omfattas av sekretess önskar jag få de delar som kan lämnas ut.

Tack!`;
}

export default function ProcurementDocuments(props: ProcurementDocumentsProps) {
  const headingId = useId();
  const requestId = useId();
  const previewRef = useRef<HTMLDetailsElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [copyState, setCopyState] = useState<{ text: string; status: 'copied' | 'manual' } | null>(null);
  const request = procurementDocumentsRequest(props);
  const source = webUrl(props.sourceUrl);
  const isUhm = props.sourceKind === 'uhm' || isUhmUrl(source);
  const sourceLink = !isUhm ? source : null;
  const rawDocumentLink = webUrl(props.documentsUrl);
  const documentsLink = isRawStatistics(rawDocumentLink) ? null : rawDocumentLink;
  const database = context(props.advertisingDatabase, 160);
  const buyer = context(props.buyer) || 'köparen';
  const status = copyState?.text === request ? copyState.status : null;

  async function copyRequest() {
    try {
      await navigator.clipboard.writeText(request);
      setCopyState({ text: request, status: 'copied' });
    } catch {
      if (previewRef.current) previewRef.current.open = true;
      textRef.current?.focus();
      textRef.current?.select();
      setCopyState({ text: request, status: 'manual' });
    }
  }

  return <section className="procurement-documents" aria-labelledby={headingId}>
    <header className="procurement-documents-header">
      <FileSearch size={20} aria-hidden="true" />
      <div><h3 id={headingId}>Dokument och beslutsunderlag</h3><p className="fine">Hitta kraven, utvärderingen och avtalet bakom affären.</p></div>
    </header>

    {isUhm && <p className="procurement-documents-intro">UHM-posten visar uppgifter ur annonsstatistiken. För själva upphandlingsakten, bilagor och beslut behöver du gå vidare till annonsdatabasen eller köparen.</p>}

    {(documentsLink || sourceLink) && <div className="procurement-documents-actions">
      {documentsLink && <a className="button primary small" href={documentsLink} target="_blank" rel="noopener noreferrer">Öppna dokumentlänken i annonsen<ExternalLink size={14} aria-hidden="true" /></a>}
      {sourceLink && sourceLink !== documentsLink && <a className="button secondary small" href={sourceLink} target="_blank" rel="noopener noreferrer">Öppna originalannonsen<ExternalLink size={14} aria-hidden="true" /></a>}
    </div>}

    <ol className="procurement-documents-steps">
      <li><strong>Kontrollera upphandlingsverktyget.</strong> {documentsLink
        ? 'Länken ovan är den dokumentadress som anges i annonsen. Där kan du hitta bilagor, uppdateringar och frågor och svar.'
        : sourceLink
          ? 'Följ annonsens länk till upphandlingsdokumenten. Kontrollera även bilagor, uppdateringar och frågor och svar.'
          : `Sök efter upphandlingens titel och upphandlings-ID${database ? ` i ${database}` : ' i köparens annonsdatabas'}. Ingen dokumentlänk har hittats i den här källposten.`}
      </li>
      <li><strong>Begär det som saknas hos köparen.</strong> Gå till den officiella webbplatsen för {buyer} och använd kontaktvägen till registrator eller upphandlingsenheten. Ange titel och upphandlings-ID; be om hjälp att hitta diarienumret om det behövs.</li>
    </ol>

    <div className="procurement-request-toolbar">
      <button type="button" className="button secondary small" onClick={copyRequest}>{status === 'copied' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}{status === 'copied' ? 'Begäran kopierad' : 'Kopiera begäran om handlingar'}</button>
      <p className="fine procurement-request-status" role="status" aria-live="polite">{status === 'copied' ? 'Texten är kopierad. Anpassa den och skicka via köparens kontaktväg.' : status === 'manual' ? 'Kopiera den markerade texten nedan och skicka via köparens kontaktväg.' : 'Granska texten och skicka själv till köparen.'}</p>
    </div>

    <details className="procurement-request" ref={previewRef}>
      <summary>Förhandsgranska begäran</summary>
      <label className="field-label" htmlFor={requestId}><span>Text att kopiera och anpassa</span></label>
      <textarea className="procurement-request-text" id={requestId} ref={textRef} readOnly value={request} rows={13} spellCheck={false} />
    </details>

    <p className="fine procurement-documents-note">Köparen prövar vad som kan lämnas ut. Sekretess kan gälla även efter tilldelning, och kopior kan medföra en avgift. Offentlighetsprincipen gäller inte alla upphandlande organisationer. Beslut och avtal kan saknas om upphandlingen fortfarande pågår.</p>
    <div className="procurement-documents-sources"><span className="fine">Vägledning från Upphandlingsmyndigheten:</span>
      <a className="source-link" href={GUIDANCE.documents} target="_blank" rel="noopener noreferrer">Upphandlingsdokument<ExternalLink size={12} aria-hidden="true" /></a>
      <a className="source-link" href={GUIDANCE.questions} target="_blank" rel="noopener noreferrer">Frågor och svar<ExternalLink size={12} aria-hidden="true" /></a>
      <a className="source-link" href={GUIDANCE.disclosure} target="_blank" rel="noopener noreferrer">Begära ut handlingar och sekretess<ExternalLink size={12} aria-hidden="true" /></a>
      <a className="source-link" href={GUIDANCE.publicAccess} target="_blank" rel="noopener noreferrer">Offentlighetsprincipens omfattning<ExternalLink size={12} aria-hidden="true" /></a>
    </div>
  </section>;
}
