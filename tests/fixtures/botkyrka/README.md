# Botkyrka plan parser regression fixture

`upphandlingsplan-2026.pdf` is the unmodified public document linked by Botkyrka kommun's procurement page, retrieved on 2026-12-03.

- Official page: https://www.botkyrka.se/naringsliv-och-foretag/upphandlingar-och-inkop
- Document: https://www.botkyrka.se/download/18.1f2aa76619c47b5420029d70/1771311733946/Upphandlingsplan.pdf
- Link label: Botkyrka kommuns upphandlingsplan 2026.
- SHA-256: `494dda753f4f69b174dde1f0159a74679951ec3a60fa81c8828d85256cb6590b`
- 263,474 bytes; five pages; 114 data rows; eight semantically tagged columns.

This file is **only an offline test fixture**. The production adapter discovers and fetches the currently linked PDF on each uncached source refresh. No production module imports this file or any extracted snapshot. Tests verify font decoding, tagged table associations, year/quarter precision, separate existing-contract dates, scope filtering and execution in the Cloudflare Worker runtime.

The public page/document does not specify a general open-data licence. This fixture is retained for source-parser verification, not presented as an independently licensed dataset.
