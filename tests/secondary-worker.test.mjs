import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { gzipSync } from 'node:zlib';
import test from 'node:test';
import { Miniflare } from 'miniflare';

const source = stripTypeScriptTypes(await readFile(new URL('../lib/data/secondary-sources.ts', import.meta.url), 'utf8'));
const procurementCsv = '# Bara 2026-11\n# Uttag: 2026-12-01 04:15:05 UTC\n'
  + 'Internt id;Titel;Köpare;Huvud-CPV;CPV-koder;Status;Publicerad;Sista anbudsdag;Källa;Länk;Uppskattat värde;Valuta\n'
  + 'fixture-it;IT-konsulter;Testmyndigheten;72200000;72200000;open;2026-11-20;2026-12-20;TED;https://licitera.se/p/fixture-it;1200000;SEK\n';
const awardCsv = 'Internt id;Upphandling-id;Leverantör;Belopp (kr);Datum\n';

test('the real Worker compatibility runtime accepts manual redirects and parses gzipped Licitera data', async () => {
  const script = `${source}
    const PROCUREMENT_BYTES = ${JSON.stringify([...gzipSync(procurementCsv)])};
    const AWARD_BYTES = ${JSON.stringify([...gzipSync(awardCsv)])};
    export default { async fetch() {
      let legacyErrorModeRejected = false;
      try { new Request('https://source.example/', { redirect: 'error' }); }
      catch { legacyErrorModeRejected = true; }
      const modes = [];
      const result = await loadLicitera({
        now: new Date('2026-12-03T08:00:00Z'),
        fetcher: async (url, init) => {
          const request = new Request(url, init);
          modes.push(request.redirect);
          return new Response(new Uint8Array(url.includes('tilldelningar') ? AWARD_BYTES : PROCUREMENT_BYTES), {
            headers: { 'Content-Type': 'application/gzip' },
          });
        },
      });
      return Response.json({ legacyErrorModeRejected, modes, result });
    } };`;
  const runtime = new Miniflare({ modules: true, script, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'] });
  try {
    const response = await runtime.dispatchFetch('https://worker-fixture.example/');
    assert.equal(response.status, 200);
    const { legacyErrorModeRejected, modes, result } = await response.json();
    assert.equal(legacyErrorModeRejected, true, 'Reproduce why the previous adapter failed before sending a request');
    assert.deepEqual(modes, ['manual', 'manual']);
    assert.equal(result.source.status, 'partial', JSON.stringify(result.warnings));
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].title, 'IT-konsulter');
    assert.equal(result.items[0].value, 1200000);
    assert.equal(result.items[0].sourcePeriod, '2026-11');
    assert.equal(result.source.sourceUpdatedAt, '2026-12-01T04:15:05Z');
  } finally { await runtime.dispose(); }
});
