# Public TED eForms regression fixtures

Downloaded directly from the official TED XML endpoint on 2026-12-03. These are public published notices, never application seed data. Tests use them offline to verify exact contract / lot / tender / organization references and date meanings.

| File | Official source | SHA-256 |
| --- | --- | --- |
| ted-840042-2026.xml | https://ted.europa.eu/en/notice/840042-2026/xml | 87c67cb18d3e87daed97c4357a23ca1879d944b54c3d6bfcd52731bb9530fe09 |
| ted-840622-2026.xml | https://ted.europa.eu/en/notice/840622-2026/xml | d159ecd9f12926d7dac566b48e413cac222366b3ba6edd66e39665b16cabd66d |
| ted-840183-2026.xml | https://ted.europa.eu/en/notice/840183-2026/xml | f2ea8d908d965cd534ac03ac2cb4ae92a35122100d51f3afcc7f2835052dd708 |
| ted-842296-2026.xml | https://ted.europa.eu/en/notice/842296-2026/xml | d800a5f9ff126ccc96c4cb3d67e4ba8214a0e361b56fcc127425833a9284f673 |

Avropa fixture: first two distinct IT-drift agreement rows from the public 2026-12-03 CSV at https://www.avropa.se/giltigaramavtal/csv, with original cell values and source/header rows. Line endings and CSV quoting were normalized by Python csv.writer. SHA-256: `91cb3d6f07efecdfd7d5a0c2068a685f1ab6953fd5370c60b1147f923d23bf6a`.
