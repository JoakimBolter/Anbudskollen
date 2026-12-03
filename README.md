# Anbudskollen

Development home: [JoakimBolter/Anbudskollen](https://github.com/JoakimBolter/Anbudskollen).
Running application: [Anbudskollen](https://anbudskollen-beslutsportal.joakim-bolter.chatgpt.site).

This repository starts from the complete source of Sites version 14, source commit `80e5c65d28c2da7f6f5be71bf9c7fbf55b870301`, imported on 3 December 2026. Subsequent development is maintained here. The earlier Sites commit history stays in the original source repository.

A Swedish procurement decision portal for IT services and IT consultants. The live notice and UHM history queries are constrained to primary CPV 72 or a narrower child category. Public procurement plans that do not publish CPV are included only with explicit IT-service or IT-consulting evidence, which is shown on each record. Hardware-only, licence-only and unrelated consulting purchases are excluded.

## Product

- Live open and planning notices from TED.
- National supplements from Mercell's accessible public Swedish listing.
- Historical contracted suppliers from Upphandlingsmyndigheten, filtered by advertising year, title, buyer, winning supplier and CPV.
- Buyer history with organisation-number matching, explicitly unconfirmed name fallback, winning suppliers, unique procurement counts and safely linked bid-count observations.
- Current TED result notices shown separately from UHM history to avoid overlapping totals.
- Estimated-value filters with inclusive minimum/maximum SEK amounts, preset ranges and explicit inclusion of notices without an amount. Foreign-currency values are not compared as SEK. Filtering happens before pagination.
- Clickable winning suppliers and supplier profiles with independently sourced UHM and TED awards, publication dates, whole-procurement contract values, source links, year/IT-category filters and CSV export.
- Readable UHM source pages, including field labels, retrieval time, source period, pagination, missing-data explanations and links between a procurement's winners and separately reported contract value. Raw JSON is a secondary developer option.
- Contextual document access guidance for opportunities, award records and supplier awards: original document links when provided, buyer contact instructions, official UHM guidance and a copyable request for procurement documents, award decisions, evaluation records and signed contracts. No messages are sent automatically.
- Browser-local company profile with multiple competence checkboxes, transparent OR matching across chosen areas, saved opportunities, go/review/no-go decisions, notes and spreadsheet-compatible CSV exports. Existing single-area profiles migrate on read.
- **BI Planering**: rolling 36-month contract renewal planning, configurable procurement/transition assumptions, source-backed expiry scenarios, year/quarter/area drilldowns, a contract timeline, missing-date queue, local priorities/notes, and an export retaining the calculation inputs.

## BI Planering

The workspace `/?vy=bi-planering` calculates a planning horizon from the current calendar date in Europe/Stockholm to the date 36 calendar months later (exclusive). It starts with awarded contracts and published framework periods, rather than requiring a new tender to have been announced.

### Evidence and grain

- **TED:** the official Search API identifies Swedish result notices with procedure main CPV 72, partitioned by publication year from 2023. The source loader reads up to 20 original XML notices per page, with at most two concurrent XML reads, a 45-second overall budget and 2 MiB response limits. The client initially loads one page per year, sequentially to limit publisher throttling; further pages can be loaded explicitly. Original notices and imported contract/lot rows are different counts.
- **Exact winner attribution:** each supported eForms original links `LotResult → SettledContract → LotTender → TenderingParty → Organization`. Losing tenders listed in the result are not treated as winners. Each imported row retains its notice, procedure, contract and lot identifiers. The actual lot must have main CPV 72. Dates and amounts are never zipped from unrelated flattened API arrays.
- **Periods:** `PlannedPeriod` supplies the lot's published estimated start/end/duration. Contract signing, award decision and notice publication dates remain separate. TED BT-36 is the total possible duration including options/renewals; free-text extensions are not added again. A start and duration may support a derived expiry, with the option-inclusive maximum kept separate from an unknown base expiry.
- **Values:** an unambiguous winning tender amount is used only when it belongs to exactly one contract reference. Unattributable shared values remain null. Monetary amounts are historical source amounts, not the forecast value of a future procurement or supplier revenue.
- **Avropa:** the existing CC0 source adapter and durable snapshot supply current validity and maximum extensions. These are supplier agreements within frameworks, not individual customers' call-offs. No common framework identity is guessed from similar titles or contract-number prefixes. Counts are therefore called planning records/contract relationships rather than unique future procurements. Different sources can still overlap.
- **UHM:** existing buyer and winning-supplier history is reachable from each planning record. A UHM announcement date is not used as contract commencement.
- **User's historical workbook:** inspected read-only for taxonomy and workflow. Its historical rows, broken formula results and stale status labels are not seeded into the live contract population or committed to the repository.

### Calendar model

The defaults are the user's 12 months for procurement and 6–12 months for transition for explicit operations services. Other services have an explicit, editable default of 0 transition months. Each bound is calculated directly from the same expiry anchor with clamped calendar-month arithmetic:

| Derived event | Calculation |
| --- | --- |
| Earliest procurement start | expiry − procurement months − longest transition |
| Latest procurement start | expiry − procurement months − shortest transition |
| Earliest transition start | expiry − longest transition |
| Latest transition start | expiry − shortest transition |

The published-period and maximum-extension scenarios do not assert that an option has been exercised. Maximum-period fallback is visible. Unsupported, missing or contradictory dates never receive a default contract length. Only an explicit commencement plus explicit duration can derive an expiry; award, publication and signing dates cannot replace commencement.

Future expiries whose earliest procurement start falls within the next 36 months remain in scope even when expiry itself is further away. Future expiries with a passed start window remain actionable planning signals; passed expiry dates are counted separately. The date grouping has one explicit anchor (earliest procurement start or expiry), and every row has one primary area for additive summaries. Secondary area tags can match multi-select filters without multiplying global counts.

### Runtime and reproducibility

`GET /api/bi-planering?source=avropa` reads the existing framework source. `GET /api/bi-planering?source=ted&year=2026&page=1&limit=20` reads one bounded annual source page. Inputs are allowlisted; no external URL or arbitrary TED DSL is accepted. `refresh=1` requests an update subject to source backoff.

TED page snapshots use a separate versioned namespace inside the existing `source_snapshots` D1 table. Successful pages retain their original fetch timestamp for 24 hours; pages with unread/failed originals have a shorter cache. Refresh passes the previous public snapshot to the loader, which reuses only exactly matched, successfully parsed publication numbers and preserves each original's fetch timestamp. Failed/unread originals can then be completed without repeatedly exhausting the upstream budget on already verified documents. Failed refreshes can return the prior page with an explicit stale label. Only settled plain data crosses Worker requests; `requestMemo` scopes pending work to its own request. Expiring reservations cannot let a late abandoned request overwrite a newer completed page.

The UI reports per-page inspection counts, failed/unsupported/unread originals, total search candidates and pagination. A failed read is not a verified zero. Coverage is bounded and does not imply all Swedish IT contracts or future procurements. Source snapshots refresh on visits or requested refresh; there is no unattended monitoring job.

Source-reading history is collapsed by default, with ten status rows shown at a time inside a height-limited panel. **Rensa visningshistorik** only stores exact dismissed source-status signatures in the current browser; it never deletes a source snapshot, contract, document link, note or coverage count. A new source page or changed status becomes visible again, including a newly opened page served from an older cache. **Visa tidigare källstatus** restores the display. Current source errors and annual coverage remain outside the hidden history.

Larger user-started reads offer 200, 500 or all available original candidates, across years or for one year. The browser queues bounded 20-notice source pages sequentially, prioritizes gaps, and interleaves years. The existing 750-page/year API boundary remains. Normal pagination is not an error: only actual transport interruptions, source throttling or stale updates pause the queue. An individual unavailable original is retained as a coverage gap while other pages can proceed. Pause timing uses the last known source attempt plus the portal's minimum one-minute backoff, not an asserted upstream Retry-After. A new batch or refresh cannot bypass that pause. **Stoppa** allows the current page to finish; **Fortsätt** resumes with the preserved evidence. Both explicit batches and restoration of saved pages use this pausable queue.

All saved page positions are restored, up to the API bound, rather than truncating restoration at ten pages per year. Refresh retains existing pages if a source read fails. Reopening the view uses cached snapshots instead of forcing a new upstream read merely because the portal's global refresh counter is nonzero. Original inspection progress counts unique notice IDs so overlapping search pages do not inflate it. Batch execution runs only while this view is open; it is not a background schedule.

CSV exports use the current filters and drilldown, retain source links and uncertainty, and include planning date/horizon, procurement/transition assumptions, source dates, scenario, duration/options and local notes. Currency and amount scope remain separate. User notes, priorities and preferences stay in the current browser.

The model, source-chain parser, pagination/error semantics and request-scoped cache have meaningful regression tests. The managed preview relay was unavailable for this update; browser visual verification is not claimed from type/build/API checks.

## Sources and scope

TED Search API: `https://api.ted.europa.eu/v3/notices/search`.
UHM winners: `582c2145-af7d-4eb5-a02d-dffd60585ff0`.
UHM bid counts: `14137f50-c74a-4502-8814-75bf1dbe2a04`.
UHM contracted values: `a616c14a-3068-407f-a591-f1e2f142e1d2`.
National supplement: Mercell public search endpoint, bounded to 1,000 Swedish records per cached snapshot. Its public API does not expose a working CPV/text filter; local filtering is explicitly labeled as limited coverage. TED copies in this supplement are excluded.

The methodological source model follows `https://tilldelat.se/metod`. No records are copied from Tilldelat's own database. This version does not claim Tilldelat's complete source coverage.

UHM values are attributed as “Uppgifter: Upphandlingsmyndigheten | Bearbetning: Anbudskollen”, with retrieval time and scope. Annual coverage verified at build time: 2021–2025. Missing data remains missing; contract estimates are not sales. Supplier winners are not guaranteed revenue, and a procurement may have multiple winners.

Contract values join UHM winner records using buyer identity, year, advertising database and procurement ID. They cover the entire procurement, including other lots/winners and potentially options. TED result values cover the entire result notice. These values are not attributed to an individual supplier as revenue, and the two sources are never added together. The supplier view labels UHM dates as original announcement dates and TED dates as result-publication dates; neither is presented as an award-decision date.

TED's flattened winner identifier list can contain unsuccessful bidders. Supplier results therefore verify the latest ten candidate notices against original eForms XML contract/tender/organization references. Unverifiable originals are omitted with a coverage warning. Exact-name matches do not establish legal identity. Different legal entities with the same name must be distinguished before combining their records.

## Runtime

Vinext / React / TypeScript, with the supplied Sites Cloudflare integration. Server routes proxy third-party APIs to avoid browser CORS restrictions. The default public data integrations require no API credentials; the optional Pabliq feed requires separately approved access and server-side credentials. The existing owner-private audience is preserved.

API routes validate inputs and enforce CPV scope server-side. Sources use bounded requests, timeouts, small in-memory caches and explicit partial-source errors. No arbitrary URL proxy or unrestricted search DSL is exposed. Source links are restricted to HTTP/HTTPS. CSV exports guard against spreadsheet formula injection.

The readable-source route accepts only the three allowlisted UHM HTTPS dataset endpoints and literal source filters plus one strictly validated five-spelling expression for the same Swedish organisation number, enforces CPV72, forbids redirects, and caps a response at 50 rows and 2MB. It does not retrieve arbitrary user-supplied URLs. Procurement documentation guidance links to the buyer's original notice or actual document URL, never labels a UHM statistics endpoint as a case file, and provides a request draft for the user to review and send themselves.

User notes and profile persist in the current browser's localStorage, not a shared team database. Exports are generated locally. Saved opportunities are snapshots; original notices must be checked for revised deadlines.

## Development

Requires **Node.js >=22.13.0** and npm. **Node 24** is recommended, selected by `.nvmrc`, and used by GitHub Actions.

```bash
git clone https://github.com/JoakimBolter/Anbudskollen.git
cd Anbudskollen
npm run install:ci
npm run build
```

Initialize the local D1 database once for a fresh checkout:

```bash
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --persist-to .wrangler/state --config dist/server/wrangler.json --file drizzle/0000_wealthy_hitman.sql
```

This creates the source-cache tables locally. Do not rerun this initial SQL file against a database where the tables already exist. Future schema changes belong in new migrations.

Start development with `npm run dev`, then open http://127.0.0.1:5173. The default public-source integrations require no API credentials. Network access to the original publishers is needed for live data; unavailable sources remain visible as errors or coverage gaps.

Clean checkouts automatically select the portable execution profile. These commands use the scripts and dependencies in this repository. Local runtime state and D1 data are ignored by Git; profiles, decisions and notes remain in the current browser.

### Development checks

```bash
npm test
npm run typecheck
npm run build
```

The regression suite uses local fixtures and mocked source responses. GitHub Actions runs the tests, TypeScript checking and the production Worker build on pushes to `main` and pull requests. The test runner `tsx` is supplied by the committed dependency lockfile. No deployment credentials are needed for verification.

`npm run lint` is also available. The migration baseline has 34 existing lint errors and 7 warnings, primarily React hooks and Next.js navigation rules. These remain development work; rules have not been disabled, and lint is not a passing CI gate yet.

### Hosting and deployment

GitHub contains the source, migrations, tests and development workflow. The running site remains on the existing Sites/Cloudflare hosting, with its current access settings and D1 database. A GitHub commit does not automatically publish a new site version.

The application uses server routes and a Cloudflare D1 binding. Its build produces Worker code and browser assets and requires a server runtime; GitHub Pages alone cannot run these APIs.

The repository retains `.openai/hosting.json`, the Worker entry point and the Sites integration for publication to the existing site. GitHub Actions performs verification only. `npm start`, after a build, previews the built Worker locally. Production credentials and optional source credentials belong in the hosting environment, never in the repository.

The import contains tracked source and public test fixtures. It does not contain production D1 snapshots, browser-local notes, private uploaded workbooks, dependency directories or build output. The live site's data is unaffected by the source migration.

## Verification

The implementation has been checked against live upstream requests for open IT notices, planning notices, constrained national results, UHM winners, organisation-number lookup, supplier filtering, pagination and bid-count joins. The build and release checks are recorded in the accompanying implementation session. Operational APIs can change; adapters fail visibly rather than substituting example records.

## Extended sources (December 2026)

The **Planer & ramavtal** view (`/?vy=planer`) combines readable source records from the following independent adapters. It is separate from the verified live-notice results; an existing framework, an RFI, a planned purchase and an active qualification system are not interchangeable opportunities.

| Data flow | Retrieval | Meaning and limits |
| --- | --- | --- |
| Avropa frameworks | Official monthly CC0 CSV | Supplier agreements, areas, current end date and maximum extension. No estimated value, individual buyer's call-off or invented award date. Repeated allocation-method rows are combined within the same contract/supplier/validity period. |
| Avropa procurement plans | Official HTML table and RSS | Phase and published planning information. A month without a day stays a month in the source details. |
| Adda IT | Public IT-category table | IT-service plans and active DIS. Category-page dates are labeled and must be checked against the original announcement. |
| Stockholm IT plan | Official page, then the currently linked XLSX | Administrations' planning file, explicitly limited by the publisher's scope. Municipal companies are separate. Public rows and original field labels are readable in the app. |
| Trafikverket plan | Official page, then the currently linked XLSX | Published CPV 72 among the source classifications, planning confidence and genuine cost ranges. Where no main CPV is identified by the source, list order is not interpreted as a main classification. Mixed procurements are labeled, and their total value is not presented as the IT part alone. An anticipated DIS remains a plan until an announcement confirms it is active. |
| Licitera monthly extract | Public gzip CSV files, CC BY 4.0 | Previous month's procurement/award snapshot. Publisher, source period, retrieval time and processing attribution are retained. The anonymous five-row API is not mistaken for a full feed. |
| GLEIF | Documented open API, CC0, on explicit profile lookup | Exact Swedish organisation-number identity checks, requiring matching registration country and jurisdiction. LEI status is separate from legal-entity status and is not a financial risk rating. |
| Pabliq (optional) | Documented licensed procurement feed | Requires Enterprise/data plan, an approved feed URL/token and provider-approved server access. Unconfigured deployments explicitly report `requires-access` and make no provider request. |

All new records keep their source, original link, fetch time, type, IT-selection evidence, original dates and value scope. No sample procurement records are substituted on failure. Licitera's December 2026 monthly export contains some yearless date strings; these remain visible as raw source fields. An open record with a yearless deadline is excluded rather than given an invented year or treated as a verified live opportunity.

Value ranges match by **overlap**, not by midpoint or upper-bound substitution. Amounts without a known SEK equivalent remain unknown in the SEK filter. Framework values, procurement-wide values, lot values and supplier sales must not be added as if they were the same measure. Text-matched records without detailed CPV can remain visible during competence filtering and are explicitly labeled for manual assessment.

### Source directory and access

The **Källor & datatäckning** view (`/?vy=kallor`) inventories the supplied mapping: public notice sources, historical datasets, buyer plans, invoice datasets, corporate data, legal sources and data standards. A catalog entry is a source reference, not a claim that its contents have been imported. The UI distinguishes working adapters, successful or partial reads, failed reads, access requirements and sources outside the IT scope. Related brands and distribution channels are not counted as independent national origins.

e-Avrop, Kommers, Clira and SCB are not represented as anonymous, fully open feeds without verified access. Kommers' terms require permission for systematic automated extraction. OpenTender Sweden is CC BY-NC-SA; automatic commercial import is disabled pending an appropriate permission. Konstpool and LOV are outside the requested IT focus. Other legal, statistics, spend and classification sources remain clearly labeled references when no data adapter is active.

SCB's free company-register API now requires registration/application and an API key; the older certificate mechanism is not used. Avropa's key-protected API is distinct from its CC0 CSV adapter. No access application, paid subscription, email, supplier message or procurement submission is made by this app.

### Persistent source snapshots

The `DB` D1 binding stores only normalized source snapshots and source-check metadata in `source_snapshots` and `source_checks`. Schema changes are migration-owned. Positive snapshots are reused across Worker instances; a failed refresh can show the last successful snapshot with an explicit stale label and original fetch time. A schema error or blocked source never appears as a successful zero count.

Data is refreshed when a visitor opens the source views or requests refresh, subject to cache lifetimes. Avropa frameworks cache for 24 hours; Avropa/Adda plans for 6 hours; Stockholm/Trafikverket/Licitera for 12 hours. Pabliq snapshots cache for 1 hour, with a minimum 15-minute interval even after failures or manual refresh. Other source attempts have at least a one-minute retry interval. There is no background job, email alert or implied continuous monitoring.

`GET /api/integrations?source=<allowlisted-id>` loads one source. `GET /api/sources` returns the catalog and last recorded source checks. `GET /api/organisation-evidence?id=<Swedish-org-number>` performs the optional corporate identity lookup. No arbitrary URL proxy is exposed. Source credentials and provider response bodies containing secrets are never returned to the browser.

### Optional Pabliq configuration

Configure `PABLIQ_FEED_URL` and `PABLIQ_API_TOKEN` only as Sites server environment variables after the provider has granted the applicable data plan, feed access, reuse rights and server access. Do not put credentials in the repository, browser or source catalog. The URL must be HTTPS on an approved Pabliq domain at the documented `/api/procurement-feed/v1` path. Provider redirects are rejected.

The adapter uses the documented `includeFetched=true` date-window snapshot (default 180 days), page size 100 and at most four requests. It does not interpret an empty delta as an empty market. Cancellation status and date/CPV checks are applied; a truncated snapshot is marked partial. Exact configuration and limits are documented beside the adapter in `lib/data/secondary-sources.ts`.

### Validation for this expansion

- TypeScript compilation and the production Worker build.
- Parser regressions for CSV quoting, XLSX shared strings/date systems, IT classification, real value intervals, unchanged missing values and schema drift.
- Secondary-source tests for gzip, date ambiguity, award value provenance, pagination, cancellation, allowed API destinations, missing credentials and partial-source status.
- Exact-identity tests and a live GLEIF lookup.
- Live reads of the five planning adapters and Licitera's monthly export. Their successful local reads do not guarantee that upstream providers will always accept production Worker requests.
- Source-directory checks for unique IDs, HTTPS links and honest statuses.

The managed preview relay was unavailable during this expansion. Browser interaction and responsive visual QA therefore require a working preview session; no passing browser inspection is claimed.


## Competitor intelligence

The **Konkurrentanalys** workspace (`/?vy=konkurrenter`) turns the existing source-backed history into a navigable competitor analysis. The functional inspiration was reviewed on the official product pages of [Tendium Intelligence](https://tendium.com/platform/intelligence), [Tendium Pre-sell](https://tendium.com/platform/pre-sell), [Hermix Market Intelligence](https://hermix.com/hermix-product-market-intelligence/) and [Hermix Opportunity Analysis](https://hermix.com/hermix-product-opportunity-analysis-and-qualification/). No account, proprietary API, dataset or copyrighted interface from those providers is used.

### Experience

- Discover suppliers by name, Swedish organisation number, advertising year and IT competence. The default directory covers UHM's 2025 CPV72 records; all available years can be selected.
- Save up to 100 competitor identities in a browser-local list, write an analysis note per company, and mark an identified company as the user's own comparison reference.
- Compare two or three legal entities using identical year/CPV filters: observed wins, buyers, buyers with repeated awards, latest announcement, most frequent competence, source coverage and shared customers. Customer overlap requires exact Swedish buyer IDs and is not evidence that suppliers bid against each other or partnered.
- Open an overarching company profile covering the entire inspected source sample, not just the visible table page. Customer, year and competence bars are clickable filters on the underlying awards.
- Request whole-procurement contract values on demand, then filter the award list by inclusive SEK range with an explicit unknown-value option. No values are summed as supplier sales.
- Open an individual award in a formatted detail dialog with all observed winners, lots, known bid counts, contract value, announcement date/type, composite procurement identity, source status and document-access guidance. Links to the buyer and each supplier remain navigable. A permalink and CSV export are available.
- Inspect supplementary Avropa agreements and Licitera monthly award records on the company profile. Exact legal-ID matches and name-only candidates are visibly distinguished. Published framework end dates are highlighted within 365 days; extensions remain separate and no future tender is inferred as confirmed.
- Search new live IT notices at a historical buyer in one click. This search uses the buyer's name and prominently asks the user to confirm legal identity in the matches.
- Existing current TED supplier results, procurement plans, the readable UHM source viewer and the request-for-documents draft remain available.

### Data model and bounds

`GET /api/competitors?query=&year=2025&cpv=72` returns supplier groups and coverage. `GET /api/competitors/profile?name=&id=&year=&cpv=72` returns the exact profile, all inspected awards and customer/year/competence aggregations. The optional `values=true` enrichment checks the latest 100 observed procurements. `GET /api/competitors/award?procurementId=&buyerId=&buyer=&year=&database=` independently retrieves winners, values and bid counts for a composite identity. A supplier profile can inspect at most 2,000 source rows; detail datasets are capped at 1,000 each. Limits, failed pages and omitted unverified rows are explicit rather than implied full-market coverage.

One supplier win is one unique **buyer identity + advertising year + advertising database + procurement ID**, regardless of repeated source rows or lots. Buyer canonical keys survive through the client drilldown, including distinct unrecognised raw registration numbers; differing names or raw IDs are not silently merged. Mixed source CPV codes stay in a numeric array, allowing every counted competence to drill into its actual underlying procurements. Same numeric codes with different source labels remain one code.

The winner, value and bid-count joins check the complete composite key. Conflicting values, conflicting bid counts and uninspected possible conflicts caused by a truncated page are withheld. A monetary zero is preserved as a known amount. UHM dates remain announcement dates and advertising years. Award-decision dates, current contract ownership, supplier revenue, actual payments, loss rates and true market shares are not inferred from these data.

The formatted UHM source reader accepts only its original three HTTPS dataset endpoints. The only added regex exception is the exact generated expression for five standard spellings of a single Swedish organisation number, and only on the two organisation-ID fields. Other regex unions, different entity IDs, arbitrary fields/URLs and redirects remain rejected.

The watchlist, comparison selection, own-company marker and notes stay in the current browser. There is no email alert or unattended monitoring job. The existing owner-private Site audience is preserved.

### Validation

Meaningful regression fixtures cover duplicate lots, separate buyers/years/databases, ambiguous supplier names, foreign identity keys, mixed CPV labels, exact diagram-to-list filters, invalid dates, zero and unknown values, inclusive value ranges, source failures, scan limits, conflicting values/bids and round trips through the readable source viewer. Existing adapter tests, TypeScript and the production Worker build are release gates. Direct upstream probes verified the default 2025 IT source sample and real supplier/award joins; deployed endpoint checks are performed after publication.

The managed preview relay was unavailable for this update as well. Browser rendering and interactions have not been visually verified in that environment; the API, source-join, type and build checks remain independently testable.
