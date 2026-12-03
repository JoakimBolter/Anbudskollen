import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import test from 'node:test';

test('the production Worker runtime parses the real tagged PDF with no canvas, external fonts or decoder requests', async () => {
  const pdf = new Uint8Array(await readFile(new URL('./fixtures/botkyrka/upphandlingsplan-2026.pdf', import.meta.url)));
  const sourcePage = 'https://www.botkyrka.se/naringsliv-och-foretag/upphandlingar-och-inkop';
  const documentUrl = 'https://www.botkyrka.se/download/current/Upphandlingsplan.pdf';
  const bundled = await build({
    stdin: {
      contents: `import { BOTKYRKA_MUNICIPAL_ADAPTERS } from './lib/data/municipal-botkyrka.ts';
        export default { async fetch() { return Response.json(await BOTKYRKA_MUNICIPAL_ADAPTERS[0].load()); } };`,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts',
    },
    bundle: true, write: false, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'],
    target: 'es2022', conditions: ['workerd', 'worker', 'browser'], minify: true,
  });
  const calls = [];
  const runtime = new Miniflare({
    modules: true, script: bundled.outputFiles[0].text,
    compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'],
    outboundService: request => {
      calls.push(request.url);
      if (request.url === sourcePage) return new Response(`<a href="${documentUrl}">Botkyrka kommuns upphandlingsplan 2026</a>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      if (request.url === documentUrl) return new Response(pdf.slice(), { headers: { 'Content-Type': 'application/pdf' } });
      throw new Error(`Unexpected external resource: ${request.url}`);
    },
  });
  try {
    // Reuse the Worker: loadingTask.destroy must release a document without poisoning
    // the cached PDF.js module or retaining a previous source payload.
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await runtime.dispatchFetch('https://worker-fixture.example/');
      assert.equal(response.status, 200);
      const batch = await response.json();
      assert.equal(batch.source.status, 'ok', JSON.stringify(batch));
      assert.equal(batch.source.inspected, 114);
      assert.equal(batch.items.length, 4);
      const consultants = batch.items.find(item => item.title === 'IT konsulttjänster');
      assert.equal(consultants.plannedPeriod, '2026-Q3');
      assert.equal(consultants.value, null);
      assert.equal(consultants.valueText, '20 000 000 kr');
      assert.equal(consultants.valueScope, 'unknown');
      assert.equal(consultants.buyerId, '2120002882');
      assert.equal(consultants.endsAt, undefined);
      assert.equal(consultants.deadline, undefined);
      assert.equal(consultants.sourceUrl, `${documentUrl}#page=1`);
    }
    assert.deepEqual(calls, [sourcePage, documentUrl, sourcePage, documentUrl], 'PDF decoding must not fetch font files, code, images or external workers');
  } finally { await runtime.dispose(); }
});
