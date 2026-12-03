import type { IntegrationState, SourceDefinition } from './integration-types';
import { STOCKHOLM_IT_PLAN_REFERENCE, stockholmOriginalLinks } from './stockholm-plan-links';

export type MunicipalityPhase = {
  url?: string; adapterId?: string; status: 'reference' | 'requires-access';
  coverage?: 'direct' | 'supplementary'; feedUrl?: string;
  mode: 'open' | 'planned' | 'signal'; note: string;
};
export type MunicipalityDefinition = {
  id: string; name: string; buyerName: string; buyerId: string; url: string;
  provider: string; reviewedAt: string; note: string;
  open: MunicipalityPhase; planned: MunicipalityPhase; links: { label: string; url: string }[];
};
/** Verified source routes, never a hard-coded assertion of successful ingestion. */
export const MUNICIPALITIES: MunicipalityDefinition[] = [
  {
    "id": "botkyrka",
    "name": "Botkyrka",
    "buyerName": "Botkyrka kommun",
    "buyerId": "2120002882",
    "url": "https://www.botkyrka.se/naringsliv-och-foretag/upphandlingar-och-inkop",
    "provider": "Kommers · kompletterande Mercell-flöde",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens Kommers-lista och inköpssida finns kvar som originalvägar. Mercells offentliga flöde läses separat med verifierat kommunalt organisationsnummer. Det är ett begränsat komplement och garanterar inte att alla kommunens upphandlingar ingår. Fullständiga dokument och frågor kan kräva registrerat intresse i originalportalen. Kommunens upphandlingsplan importeras direkt från den aktuellt länkade PDF-filen. Ekonomiskt värde återges som källtext eftersom dess omfattning inte är preciserad.",
    "open": {
      "url": "https://www.kommersannons.se/eLite/Notice/NoticeList.aspx?ProcuringEntityId=342",
      "status": "requires-access",
      "mode": "open",
      "note": "Kompletterande annonser via Mercells offentliga köparfilter. Kommers är inte direktanslutet: systematisk import kräver medgivande eller anvisad dataväg. Noll träffar gäller bara Mercell-urvalet. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-botkyrka-mercell-open",
      "coverage": "supplementary",
      "feedUrl": "https://app.mercell.com/org/botkyrka_kommun/"
    },
    "planned": {
      "url": "https://www.botkyrka.se/naringsliv-och-foretag/upphandlingar-och-inkop",
      "status": "reference",
      "mode": "planned",
      "note": "Aktuellt länkad PDF-plan läses som en tabell. Kvartal, tidigare avtals slutdatum och källans ekonomiska värde hålls åtskilda. Passerade planperioder är inte bekräftade kommande annonser.",
      "adapterId": "municipal-botkyrka-planned",
      "coverage": "direct"
    },
    "links": [
      {
        "label": "Kommers villkor för automatisk hämtning (§ 3.4)",
        "url": "https://www.kommersannons.se/elite/Info/TermsOfUse.aspx"
      },
      {
        "label": "Planfil angiven vid genomgången",
        "url": "https://www.botkyrka.se/download/18.1f2aa76619c47b5420029d70/1771311733946/Upphandlingsplan.pdf"
      }
    ]
  },
  {
    "id": "danderyd",
    "name": "Danderyd",
    "buyerName": "Danderyd kommun",
    "buyerId": "2120000126",
    "url": "https://www.danderyd.se/naringsliv/upphandling-och-inkop2/",
    "provider": "Mercell · offentlig kommunlista",
    "reviewedAt": "2026-12-03",
    "note": "Offentliga annonser läses från samma köparfilter som kommunens Mercell-profil. Källans publiceringsperiod och indexering begränsar täckningen; ingen kommunal fullständighet utlovas. Dokument, frågor och anbud nås via originalannonsen och kan kräva leverantörskonto. Ingen separat aktuell offentlig plan är verifierad.",
    "open": {
      "url": "https://app.mercell.com/org/danderyds_kommun/",
      "status": "reference",
      "mode": "open",
      "note": "Kommunens offentliga Mercell-lista läses med verifierat organisationsnummer. Gemensamma upphandlingar behåller den faktiska köparen; RFI och kvalificeringssystem hålls åtskilda från öppna anbud. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-danderyd-mercell-open",
      "coverage": "direct"
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": []
  },
  {
    "id": "ekero",
    "name": "Ekerö",
    "buyerName": "Ekerö kommun",
    "buyerId": "2120000050",
    "url": "https://www.ekero.se/jobb-foretagande/upphandling-och-inkop",
    "provider": "e-Avrop",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens aktuella sida länkar direkt till offentliga e-Avrop-listor för pågående och kommande upphandlingar. Dokument och anbud kan kräva ett leverantörskonto.",
    "open": {
      "url": "https://www.e-avrop.com/ekero/e-Upphandling/Default.aspx",
      "adapterId": "municipal-ekero-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "url": "https://www.e-avrop.com/ekero/e-Upphandling/planedComing.aspx",
      "adapterId": "municipal-ekero-planned",
      "status": "reference",
      "mode": "planned",
      "note": "Offentlig plan läses. Planerade perioder är inte anbudsfrister."
    },
    "links": []
  },
  {
    "id": "haninge",
    "name": "Haninge",
    "buyerName": "Haninge kommun",
    "buyerId": "2120000084",
    "url": "https://www.haninge.se/naringsliv-och-foretag/upphandling/",
    "provider": "Mercell · offentlig kommunlista",
    "reviewedAt": "2026-12-03",
    "note": "Offentliga annonser läses från samma köparfilter som kommunens Mercell-profil. Källans publiceringsperiod och indexering begränsar täckningen; ingen kommunal fullständighet utlovas. Dokument, frågor och anbud nås via originalannonsen och kan kräva leverantörskonto. Ingen separat aktuell offentlig plan är verifierad.",
    "open": {
      "url": "https://app.mercell.com/org/haninge_kommun/",
      "status": "reference",
      "mode": "open",
      "note": "Kommunens offentliga Mercell-lista läses med verifierat organisationsnummer. Gemensamma upphandlingar behåller den faktiska köparen; RFI och kvalificeringssystem hålls åtskilda från öppna anbud. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-haninge-mercell-open",
      "coverage": "direct"
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": []
  },
  {
    "id": "huddinge",
    "name": "Huddinge",
    "buyerName": "Huddinge kommun",
    "buyerId": "2120000068",
    "url": "https://www.huddinge.se/upphandlingar",
    "provider": "e-Avrop + kommunal HTML-plan",
    "reviewedAt": "2026-12-03",
    "note": "Den offentliga HTML-planen för 2026–2027 och aktuella e-Avrop-annonser läses separat. Endast styrkt tjänsteinnehåll tas med; en IT-rubrik gör inte rena produkt- eller licensköp till konsultaffärer.",
    "open": {
      "url": "https://www.e-avrop.com/huddinge/e-Upphandling/Default.aspx",
      "adapterId": "municipal-huddinge-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "url": "https://www.huddinge.se/upphandlingar#svid10_4cd7000a19ae7c0d81d400",
      "adapterId": "municipal-huddinge-planned",
      "status": "reference",
      "mode": "planned",
      "note": "Offentlig plan läses. Planerade perioder är inte anbudsfrister."
    },
    "links": []
  },
  {
    "id": "jarfalla",
    "name": "Järfälla",
    "buyerName": "Järfälla kommun",
    "buyerId": "2120000043",
    "url": "https://www.jarfalla.se/foretagochnaringsliv/startaochdrivaforetag/blileverantortilljarfallakommun.4.897687319613c51ae66ccd5.html",
    "provider": "Mercell · offentlig kommunlista",
    "reviewedAt": "2026-12-03",
    "note": "Offentliga annonser läses från samma köparfilter som kommunens Mercell-profil. Källans publiceringsperiod och indexering begränsar täckningen; ingen kommunal fullständighet utlovas. Dokument, frågor och anbud nås via originalannonsen och kan kräva leverantörskonto. Ingen separat aktuell offentlig plan är verifierad.",
    "open": {
      "url": "https://app.mercell.com/org/jarfalla_kommun/",
      "status": "reference",
      "mode": "open",
      "note": "Kommunens offentliga Mercell-lista läses med verifierat organisationsnummer. Gemensamma upphandlingar behåller den faktiska köparen; RFI och kvalificeringssystem hålls åtskilda från öppna anbud. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-jarfalla-mercell-open",
      "coverage": "direct"
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": []
  },
  {
    "id": "lidingo",
    "name": "Lidingö",
    "buyerName": "Lidingö stad",
    "buyerId": "2120000191",
    "url": "https://lidingo.se/naringsliv-arbete/upphandling/",
    "provider": "e-Avrop",
    "reviewedAt": "2026-12-03",
    "note": "Den offentliga e-Avrop-listan innehåller både anbud och RFI. De hålls åtskilda. En separat aktuell kommunal plan har inte hittats på inköpssidan.",
    "open": {
      "url": "https://www.e-avrop.com/Lidingostad/e-Upphandling/Default.aspx",
      "adapterId": "municipal-lidingo-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan har verifierats på inköpssidan."
    },
    "links": []
  },
  {
    "id": "nacka",
    "name": "Nacka",
    "buyerName": "Nacka kommun",
    "buyerId": "2120000167",
    "url": "https://www.nacka.se/naringsliv-foretag/upphandling-och-inkop/bli-leverantor-till-nacka-kommun/lamna-anbud/",
    "provider": "Kommers · kompletterande Mercell-flöde",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens Kommers-lista och inköpssida finns kvar som originalvägar. Mercells offentliga flöde läses separat med verifierat kommunalt organisationsnummer. Det är ett begränsat komplement och garanterar inte att alla kommunens upphandlingar ingår. Fullständiga dokument och frågor kan kräva registrerat intresse i originalportalen.",
    "open": {
      "url": "https://www.kommersannons.se/elite/Notice/NoticeList.aspx?ProcuringEntityId=285",
      "status": "requires-access",
      "mode": "open",
      "note": "Kompletterande annonser via Mercells offentliga köparfilter. Kommers är inte direktanslutet: systematisk import kräver medgivande eller anvisad dataväg. Noll träffar gäller bara Mercell-urvalet. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-nacka-mercell-open",
      "coverage": "supplementary",
      "feedUrl": "https://search-service-api.discover.app.mercell.com/public/api/v1/search?filter=buyer_organization_ids%3ASE-2120000167&pageSize=200&page=1"
    },
    "planned": {
      "url": "https://www.kommersannons.se/elite/Notice/NoticeList.aspx?ProcuringEntityId=285",
      "status": "requires-access",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": [
      {
        "label": "Kommers villkor för automatisk hämtning (§ 3.4)",
        "url": "https://www.kommersannons.se/elite/Info/TermsOfUse.aspx"
      }
    ]
  },
  {
    "id": "norrtalje",
    "name": "Norrtälje",
    "buyerName": "Norrtälje kommun",
    "buyerId": "2120000217",
    "url": "https://www.norrtalje.se/info/jobb-och-foretag/upphandling-och-inkop/",
    "provider": "e-Avrop / Norrtäljeportalen",
    "reviewedAt": "2026-12-03",
    "note": "Norrtäljeportalen omfattar även kommunala bolag och kommunalförbundet för vård och omsorg. Varje posts ursprungliga köpare behålls; kommunen görs inte automatiskt till köpare av bolagens annonser.",
    "open": {
      "url": "https://www.e-avrop.com/portaler/norrtaljeportalen/e-Upphandling/Default.aspx",
      "adapterId": "municipal-norrtalje-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan har verifierats på inköpssidan."
    },
    "links": []
  },
  {
    "id": "nykvarn",
    "name": "Nykvarn",
    "buyerName": "Nykvarn kommun",
    "buyerId": "2120002999",
    "url": "https://nykvarn.se/naringsliv-och-arbete/inkop-och-upphandling",
    "provider": "TendSign/Kommers enligt kommunens sida; Telge enligt aktuell samverkansinformation",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens sida anger TendSign/Kommers medan aktuell samverkansinformation hänvisar till Telge och Clira. Ingen säker kommunavgränsad annonslista eller plan har verifierats. Källkonflikten behöver klarläggas.",
    "open": {
      "url": "https://www.tendsign.se/",
      "status": "reference",
      "mode": "open",
      "note": "Verifierad hänvisning. Ingen direkt kommunimport är aktiverad."
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan har verifierats på inköpssidan."
    },
    "links": []
  },
  {
    "id": "nynashamn",
    "name": "Nynäshamn",
    "buyerName": "Nynäshamn kommun",
    "buyerId": "2120000233",
    "url": "https://nynashamn.se/service/naringsliv--foretagande/upphandling-och-inkop",
    "provider": "Clira/eSource + kommunal XLSX",
    "reviewedAt": "2026-12-03",
    "note": "Den senaste officiellt länkade avtalslistan läses automatiskt. Den blandar kontrakt, inköpsuppgifter och arbetsstatus. IT-rader visas som inköps-/avtalssignaler med oklar fas, aldrig som bekräftade öppna upphandlingar. Aktuell annonsportal är Clira.",
    "open": {
      "url": "https://public.clira.io/upphandling",
      "status": "reference",
      "mode": "open",
      "note": "Kommunens aktuella Clira-annonser läses med verifierat organisations-ID och organisationsnummer.",
      "adapterId": "municipal-nynashamn-open"
    },
    "planned": {
      "url": "https://nynashamn.se/service/naringsliv--foretagande/upphandling-och-inkop",
      "adapterId": "municipal-nynashamn-planned",
      "status": "reference",
      "mode": "signal",
      "note": "Integrerat register med oklar upphandlingsfas."
    },
    "links": [
      {
        "label": "Registerfil vid genomgången i december 2026",
        "url": "https://nynashamn.se/download/18.43a452701a1158f30c7701f/1791458866034/Avtalslista%202026-10.xlsx"
      }
    ]
  },
  {
    "id": "salem",
    "name": "Salem",
    "buyerName": "Salem kommun",
    "buyerId": "2120002874",
    "url": "https://salem.se/foretagareochjobb/upphandlingochinkop.4.7f96211d191cfb9f1ee27842.html",
    "provider": "Telge Inköp/TendSign enligt nuvarande kommunal ingång",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens nuvarande ingång är Telge/Opic. En officiell nyhet anger byte till samarbete med Botkyrka den 1 januari 2027. Framtida leverantörsbyte behandlas inte som redan genomfört.",
    "open": {
      "url": "https://www.opic.com/org/telge_inkop/",
      "status": "reference",
      "mode": "open",
      "note": "Verifierad hänvisning. Ingen direkt kommunimport är aktiverad."
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan har verifierats på inköpssidan."
    },
    "links": [
      {
        "label": "Beslut om kommande samarbete",
        "url": "https://salem.se/nyhetsarkiv/nyhetsarkiv/salemskommuninledersamarbetemedbotkyrkaominkopochupphandling.5.1ae26d1d1a162f289789dcd.html"
      }
    ]
  },
  {
    "id": "sigtuna",
    "name": "Sigtuna",
    "buyerName": "Sigtuna kommun",
    "buyerId": "2120000225",
    "url": "https://www.sigtuna.se/foretag-och-foreningar/upphandling-och-inkop.html",
    "provider": "e-Avrop",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens egna länkar till e-Avrop för aktuella och kommande upphandlingar läses som publika listor. Planens kvartal bevaras utan ett påhittat sista anbudsdatum.",
    "open": {
      "url": "https://www.e-avrop.com/sigtuna/e-Upphandling/Default.aspx",
      "adapterId": "municipal-sigtuna-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "url": "https://www.e-avrop.com/sigtuna/e-Upphandling/planedComing.aspx",
      "adapterId": "municipal-sigtuna-planned",
      "status": "reference",
      "mode": "planned",
      "note": "Offentlig plan läses. Planerade perioder är inte anbudsfrister."
    },
    "links": []
  },
  {
    "id": "sollentuna",
    "name": "Sollentuna",
    "buyerName": "Sollentuna kommun",
    "buyerId": "2120000134",
    "url": "https://www.sollentuna.se/upphandling",
    "provider": "Clira eSource + kommunal HTML-plan",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens anvisade Clira-urval omfattar även flera kommunala bolag. Ursprunglig organisation behålls per annons. Den separata HTML-planen gäller 2026–2027 och innehåller även behov som kan ha hunnit annonseras.",
    "open": {
      "url": "https://public.clira.io/upphandling?organization_id=019b0ca3-737e-7326-a319-916e84c1090c%2C019a5da5-d7ef-7358-bdc0-2aa664562a71%2C019b0ca4-8e31-71c2-8e35-d3b734206a50%2C019bd2a7-5503-73f1-8aec-326abda4bdc9%2C019bd293-ef16-7150-97bd-4e6ca4acb2cd%2C019bd2a4-c7eb-7083-9ff2-ec4055241332%2C019bd2a9-047d-72e3-a3ca-ae46d553315a%2C019bd2a2-e172-7102-ade4-daec2777bd8b%2C019bd297-2f27-7198-80b9-b640be9b72a4%2C019a62d9-4d69-7212-b2d7-1da7c1ffd000%2C019bd29a-eb7e-7008-9f6f-49b6ca77bc0a%2C019bd2aa-6fa7-70a3-8559-28354ca7e0d7%2C019bd2a0-e48b-731e-9214-5ec9e135faf6%2C9eae81ca-7af9-45da-899c-a6f1a24e3aea%2C019b0ca3-d054-7269-9ee0-40ef0f8247b6",
      "adapterId": "municipal-sollentuna-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "url": "https://www.sollentuna.se/jobb--foretagande/upphandling-och-inkop/upphandlingar/",
      "adapterId": "municipal-sollentuna-planned",
      "status": "reference",
      "mode": "planned",
      "note": "Offentlig plan läses. Planerade perioder är inte anbudsfrister."
    },
    "links": []
  },
  {
    "id": "solna",
    "name": "Solna",
    "buyerName": "Solna stad",
    "buyerId": "2120000183",
    "url": "https://www.solna.se/naringsliv/bli-leverantor-till-solna-stad",
    "provider": "Mercell · offentlig kommunlista",
    "reviewedAt": "2026-12-03",
    "note": "Offentliga annonser läses från samma köparfilter som kommunens Mercell-profil. Källans publiceringsperiod och indexering begränsar täckningen; ingen kommunal fullständighet utlovas. Dokument, frågor och anbud nås via originalannonsen och kan kräva leverantörskonto. Ingen separat aktuell offentlig plan är verifierad.",
    "open": {
      "url": "https://app.mercell.com/org/solna_stads_upphandlingar/",
      "status": "reference",
      "mode": "open",
      "note": "Kommunens offentliga Mercell-lista läses med verifierat organisationsnummer. Gemensamma upphandlingar behåller den faktiska köparen; RFI och kvalificeringssystem hålls åtskilda från öppna anbud. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-solna-mercell-open",
      "coverage": "direct"
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": []
  },
  {
    "id": "stockholm",
    "name": "Stockholm",
    "buyerName": "Stockholms stad",
    "buyerId": "2120000142",
    "url": "https://upphandling.stockholm/",
    "provider": "Kommers / kommunal XLSX",
    "reviewedAt": "2026-12-03",
    "note": "Stockholms aktuellt länkade Excel-plan för IT och kommunikation läses automatiskt. Filen med 2026 i namnet omfattar 2026–2028. Planen gäller förvaltningarnas upphandlingar över 1 miljon kronor; kommunala bolag ingår inte. Upphandlingsarbetets start och avtalsstart är skilda datum. Originalet kan läsas i Excel-visning eller hämtas som fil.",
    "open": {
      "url": "https://www.kommersannons.se/stockholm/Notice/NoticeList.aspx",
      "status": "requires-access",
      "mode": "open",
      "note": "Tillstånd eller anvisad dataväg behövs för automatisk Kommers-import."
    },
    "planned": {
      "url": "https://upphandling.stockholm/planerade-upphandlingar/",
      "adapterId": "stockholm-plans",
      "status": "reference",
      "mode": "planned",
      "note": "IT-planen importeras rad för rad med ansvarig förvaltning, uppskattat värde och källrad. Endast tydliga IT-tjänster ingår. Planstart avser upphandlingsarbetet, inte en bekräftad annonsering eller anbudsfrist."
    },
    "links": stockholmOriginalLinks(STOCKHOLM_IT_PLAN_REFERENCE)
  },
  {
    "id": "sundbyberg",
    "name": "Sundbyberg",
    "buyerName": "Sundbybergs stad",
    "buyerId": "2120000175",
    "url": "https://www.sundbyberg.se/jobb-och-foretagande/upphandling-och-inkop/upphandlingar",
    "provider": "TendSign",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens publika TendSign-tabell kan läsas. CPV och belopp saknas i listan. Annonsrubriken öppnas med ett formulärklick hos källan; därför länkas originalets lista med instruktion att klicka på rätt titel.",
    "open": {
      "url": "https://tendsign.com/public/list_public_publications.aspx?FromPublic=true&OrganizationID=100007163",
      "adapterId": "municipal-sundbyberg-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan har verifierats på inköpssidan."
    },
    "links": []
  },
  {
    "id": "sodertalje",
    "name": "Södertälje",
    "buyerName": "Södertälje kommun",
    "buyerId": "2120000159",
    "url": "https://www.sodertalje.se/arbete-och-naringsliv/gor-affarer-med-oss/",
    "provider": "Telge Inköp / Clira eSource",
    "reviewedAt": "2026-12-03",
    "note": "Den aktuella kommunala sidan hänvisar till Telge Inköp och Clira. Telge omfattar flera kommuner; alla Telge-annonser får inte tillskrivas Södertälje. Kommunens separata sida för direktupphandlingar är länkad.",
    "open": {
      "url": "https://public.clira.io/upphandling",
      "status": "reference",
      "mode": "open",
      "note": "Verifierad hänvisning. Ingen direkt kommunimport är aktiverad."
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan har verifierats på inköpssidan."
    },
    "links": [
      {
        "label": "Aktuella direktupphandlingar",
        "url": "https://www.sodertalje.se/arbete-och-naringsliv/gor-affarer-med-oss/direktupphandlingar/"
      },
      {
        "label": "Telge Inköp",
        "url": "https://www.telge.se/foretag/upphandling/"
      },
      {
        "label": "Dokument och leverantörskonto",
        "url": "https://www.clira.io/for-leverantorer"
      }
    ]
  },
  {
    "id": "tyreso",
    "name": "Tyresö",
    "buyerName": "Tyresö kommun",
    "buyerId": "2120000092",
    "url": "https://www.tyreso.se/foretagare/upphandling--inkop/for-anbudsgivare.html",
    "provider": "Mercell · offentlig kommunlista",
    "reviewedAt": "2026-12-03",
    "note": "Offentliga annonser läses från samma köparfilter som kommunens Mercell-profil. Källans publiceringsperiod och indexering begränsar täckningen; ingen kommunal fullständighet utlovas. Dokument, frågor och anbud nås via originalannonsen och kan kräva leverantörskonto. Ingen separat aktuell offentlig plan är verifierad.",
    "open": {
      "url": "https://app.mercell.com/org/tyreso_kommun/",
      "status": "reference",
      "mode": "open",
      "note": "Kommunens offentliga Mercell-lista läses med verifierat organisationsnummer. Gemensamma upphandlingar behåller den faktiska köparen; RFI och kvalificeringssystem hålls åtskilda från öppna anbud. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-tyreso-mercell-open",
      "coverage": "direct"
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": [
      {
        "label": "Avtalskatalog",
        "url": "https://www.tyreso.se/foretagare/upphandling--inkop/avtalskatalog.html"
      },
      {
        "label": "Leverantörsbank för direktupphandlingar",
        "url": "https://www.tyreso.se/foretagare/upphandling--inkop/leverantorsbank-for-direktupphandlingar.html"
      }
    ]
  },
  {
    "id": "taby",
    "name": "Täby",
    "buyerName": "Täby kommun",
    "buyerId": "2120000118",
    "url": "https://www.taby.se/naringsliv-och-arbete/etablera-utveckla-och-upphandla/inkop-och-upphandling/aktuella-och-planerade-upphandlingar",
    "provider": "e-Avrop + kommunala HTML-tabeller",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens HTML-plan och aktuella e-Avrop-lista läses separat. Generiska system-, server- och skrivarköp utan uttryckligt tjänsteinnehåll eller IT-tjänste-CPV tas inte automatiskt med i IT-tjänsteurvalet.",
    "open": {
      "url": "https://www.e-avrop.com/taby/e-Upphandling/Default.aspx",
      "adapterId": "municipal-taby-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "url": "https://www.taby.se/naringsliv-och-arbete/etablera-utveckla-och-upphandla/inkop-och-upphandling/aktuella-och-planerade-upphandlingar",
      "adapterId": "municipal-taby-planned",
      "status": "reference",
      "mode": "planned",
      "note": "Offentlig plan läses. Planerade perioder är inte anbudsfrister."
    },
    "links": []
  },
  {
    "id": "upplands-vasby",
    "name": "Upplands Väsby",
    "buyerName": "Upplands Väsby kommun",
    "buyerId": "2120000019",
    "url": "https://www.upplandsvasby.se/jobb-och-foretagande/upphandling-och-inkop/upphandlingar",
    "provider": "Kommers · kompletterande Mercell-flöde",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens Kommers-lista och inköpssida finns kvar som originalvägar. Mercells offentliga flöde läses separat med verifierat kommunalt organisationsnummer. Det är ett begränsat komplement och garanterar inte att alla kommunens upphandlingar ingår. Fullständiga dokument och frågor kan kräva registrerat intresse i originalportalen.",
    "open": {
      "url": "https://www.kommersannons.se/eLite/Notice/EmbeddedNoticeList.aspx?ProcuringEntityId=255",
      "status": "requires-access",
      "mode": "open",
      "note": "Kompletterande annonser via Mercells offentliga köparfilter. Kommers är inte direktanslutet: systematisk import kräver medgivande eller anvisad dataväg. Noll träffar gäller bara Mercell-urvalet. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-upplands-vasby-mercell-open",
      "coverage": "supplementary",
      "feedUrl": "https://app.mercell.com/org/upplands_vasby_kommuns_upphandlingar/"
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": [
      {
        "label": "Kommers villkor för automatisk hämtning (§ 3.4)",
        "url": "https://www.kommersannons.se/elite/Info/TermsOfUse.aspx"
      }
    ]
  },
  {
    "id": "upplands-bro",
    "name": "Upplands-Bro",
    "buyerName": "Upplands-Bro kommun",
    "buyerId": "2120000100",
    "url": "https://www.upplands-bro.se/foretagare-och-naringsliv/upphandling.html",
    "provider": "Kommers · kompletterande Mercell-flöde",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens Kommers-lista och inköpssida finns kvar som originalvägar. Mercells offentliga flöde läses separat med verifierat kommunalt organisationsnummer. Det är ett begränsat komplement och garanterar inte att alla kommunens upphandlingar ingår. Fullständiga dokument och frågor kan kräva registrerat intresse i originalportalen.",
    "open": {
      "url": "https://www.kommersannons.se/eLite/Notice/NoticeList.aspx?ProcuringEntityId=294",
      "status": "requires-access",
      "mode": "open",
      "note": "Kompletterande annonser via Mercells offentliga köparfilter. Kommers är inte direktanslutet: systematisk import kräver medgivande eller anvisad dataväg. Noll träffar gäller bara Mercell-urvalet. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-upplands-bro-mercell-open",
      "coverage": "supplementary",
      "feedUrl": "https://search-service-api.discover.app.mercell.com/public/api/v1/search?filter=buyer_organization_ids%3ASE-2120000100&pageSize=200&page=1"
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": [
      {
        "label": "Kommers villkor för automatisk hämtning (§ 3.4)",
        "url": "https://www.kommersannons.se/elite/Info/TermsOfUse.aspx"
      }
    ]
  },
  {
    "id": "vallentuna",
    "name": "Vallentuna",
    "buyerName": "Vallentuna kommun",
    "buyerId": "2120000027",
    "url": "https://www.vallentuna.se/kommun-och-politik/upphandling-och-avtal",
    "provider": "Clira eSource + kommunal HTML-plan",
    "reviewedAt": "2026-12-03",
    "note": "Den officiella planlistan läses i sin aktuella version. Kommunens Clira-länk är en textsökning: annonser tas bara med när köparen kan knytas till kommunen; en sökträff räcker inte för att tillskriva kommunen affären.",
    "open": {
      "url": "https://public.clira.io/upphandling?search=Vallentuna&notice_id_search=false&page=1&order_by_value=published_at&order_by_direction=desc",
      "adapterId": "municipal-vallentuna-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "url": "https://www.vallentuna.se/kommun-och-politik/upphandling-och-avtal/planerade-upphandlingar",
      "adapterId": "municipal-vallentuna-planned",
      "status": "reference",
      "mode": "planned",
      "note": "Offentlig plan läses. Planerade perioder är inte anbudsfrister."
    },
    "links": []
  },
  {
    "id": "vaxholm",
    "name": "Vaxholm",
    "buyerName": "Vaxholms stad",
    "buyerId": "2120002908",
    "url": "https://www.vaxholm.se/naringsliv--arbete/upphandling-och-inkop/upphandling",
    "provider": "e-Avrop",
    "reviewedAt": "2026-12-03",
    "note": "Kommunen länkar till en offentlig e-Avrop-lista. Ett lyckat svar utan IT-tjänster är ett kontrollerat nollresultat, inte bevis för att alla kommunens inköp saknar IT. Separat plan har inte verifierats.",
    "open": {
      "url": "https://www.e-avrop.com/vaxholm/e-Upphandling/Default.aspx",
      "adapterId": "municipal-vaxholm-open",
      "status": "reference",
      "mode": "open",
      "note": "Den offentliga annonslistan läses; handlingar och anbud kan kräva konto."
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan har verifierats på inköpssidan."
    },
    "links": []
  },
  {
    "id": "varmdo",
    "name": "Värmdö",
    "buyerName": "Värmdö kommun",
    "buyerId": "2120000035",
    "url": "https://www.varmdo.se/jobbochforetagande/foretagare/foretagare/upphandlingochinkop.4.38bac56168c8a32a9c4fcad.html",
    "provider": "Kommers · kompletterande Mercell-flöde",
    "reviewedAt": "2026-12-03",
    "note": "Kommunens Kommers-lista och inköpssida finns kvar som originalvägar. Mercells offentliga flöde läses separat med verifierat kommunalt organisationsnummer. Det är ett begränsat komplement och garanterar inte att alla kommunens upphandlingar ingår. Fullständiga dokument och frågor kan kräva registrerat intresse i originalportalen.",
    "open": {
      "url": "https://kommersannons.se/eLite/Notice/NoticeList.aspx?ProcuringEntityId=317",
      "status": "requires-access",
      "mode": "open",
      "note": "Kompletterande annonser via Mercells offentliga köparfilter. Kommers är inte direktanslutet: systematisk import kräver medgivande eller anvisad dataväg. Noll träffar gäller bara Mercell-urvalet. Förhandsannonser kan förekomma i samma flöde och visas under Planerat.",
      "adapterId": "municipal-varmdo-mercell-open",
      "coverage": "supplementary",
      "feedUrl": "https://search-service-api.discover.app.mercell.com/public/api/v1/search?filter=buyer_organization_ids%3ASE-2120000035&pageSize=200&page=1"
    },
    "planned": {
      "status": "reference",
      "mode": "planned",
      "note": "Ingen separat aktuell offentlig plan är verifierad. Eventuella förhandsannonser läses i Mercell-flödet och är sökbara under Planerat."
    },
    "links": [
      {
        "label": "Kommers villkor för automatisk hämtning (§ 3.4)",
        "url": "https://www.kommersannons.se/elite/Info/TermsOfUse.aspx"
      }
    ]
  },
  {
    "id": "osteraker",
    "name": "Österåker",
    "buyerName": "Österåkers kommun",
    "buyerId": "2120002890",
    "url": "https://www.osteraker.se/naringsliv/etableravaxaochupphandla/leverantorerochupphandling/pagaendeochplaneradeupphandlingar.4.44fe6fa019e40e754cdc648.html",
    "provider": "Mercell / TendSign / kommunal XLSX",
    "reviewedAt": "2026-12-03",
    "note": "Den officiellt länkade XLSX-planen för 2025–2026 läses dynamiskt. Den är inte uttömmande och kan innehålla passerade planperioder. Kvartal, saknade belopp och källans reservationer följer med varje post.",
    "open": {
      "url": "https://www.opic.com/org/osterakers_kommun/",
      "status": "reference",
      "mode": "open",
      "note": "Verifierad hänvisning. Ingen direkt kommunimport är aktiverad."
    },
    "planned": {
      "url": "https://www.osteraker.se/naringsliv/etableravaxaochupphandla/leverantorerochupphandling/pagaendeochplaneradeupphandlingar.4.44fe6fa019e40e754cdc648.html",
      "adapterId": "municipal-osteraker-planned",
      "status": "reference",
      "mode": "planned",
      "note": "Offentlig plan läses. Planerade perioder är inte anbudsfrister."
    },
    "links": [
      {
        "label": "Verifierad planfil vid genomgången",
        "url": "https://www.osteraker.se/download/18.44fe6fa019e40e754cdc64e/1788852205748/INK%C3%96PSPLAN%202025-2026%20(2025-05-06).xlsx"
      }
    ]
  }
];

export const MUNICIPAL_INTEGRATION_IDS = [...new Set(MUNICIPALITIES.flatMap(m => [m.open.adapterId, m.planned.adapterId]).filter((id): id is string => Boolean(id)))];

export function municipalPhaseStatus(phase: MunicipalityPhase, state?: IntegrationState) {
  if (!phase.adapterId) return { text: phase.status === 'requires-access' ? 'Ej integrerad · åtkomst behövs' : 'Ej integrerad', tone: phase.status === 'requires-access' ? 'access' : 'neutral', integrated: false };
  if (state?.stale) return { text: 'Äldre sparat underlag', tone: 'warning', integrated: false };
  if (state?.status === 'error') return { text: 'Hämtning misslyckades', tone: 'error', integrated: false };
  if (state?.status === 'requires-access') return { text: 'Ej integrerad · åtkomst behövs', tone: 'access', integrated: false };
  if (state?.fetchedAt && ['ok', 'partial'].includes(state.status)) return {
    text: phase.coverage === 'supplementary' ? 'Komplement via Mercell' : phase.mode === 'signal' ? 'Register integrerat · fas oklar' : state.status === 'partial' ? 'Integrerad · begränsat underlag' : 'Integrerad',
    tone: phase.coverage === 'supplementary' || phase.mode === 'signal' || state.status === 'partial' ? 'warning' : 'success', integrated: true,
  };
  return { text: 'Anslutning finns · ej kontrollerad', tone: 'neutral', integrated: false };
}

export const MUNICIPAL_SOURCE_DEFINITIONS: SourceDefinition[] = MUNICIPALITIES.flatMap(m => [m.open, m.planned].flatMap(phase => !phase.adapterId || phase.adapterId === 'stockholm-plans' ? [] : [{
  id: phase.adapterId, label: `${m.name} · ${phase.coverage === 'supplementary' ? 'Mercell-komplement' : phase.mode === 'open' ? 'annonser' : phase.mode === 'signal' ? 'inköps-/avtalsregister' : 'planerade upphandlingar'}`,
  group: phase.mode === 'open' ? 'notices' as const : 'plans' as const,
  adapter: phase.adapterId, status: 'reference' as const, role: phase.note,
  access: phase.coverage === 'supplementary' ? 'Mercells offentliga köparfilter. Kommers hämtas inte direkt. Läsbara annonslänkar och dokumentvägar finns i varje hämtad post.' : 'Kommunens offentliga sida, fil eller anvisade publika annonslista. Dokument och anbud kan kräva leverantörskonto.',
  license: 'Publikt publicerat underlag. Ingen generell öppen datalicens har verifierats.',
  url: phase.feedUrl || phase.url || m.url, documentationUrl: m.url, message: m.note, aliases: [m.name, m.provider],
}]));
