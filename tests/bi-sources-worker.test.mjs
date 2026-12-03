import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

test('real Workerd fetches and parses published eForms originals with request-owned I/O and exact winners', async () => {
  const ids = ['840622-2026', '840183-2026'];
  const fixtures = new Map(await Promise.all(ids.map(async id => [id, await readFile(new URL(`./fixtures/bi/ted-${id}.xml`, import.meta.url), 'utf8')])));
  const bundled = await build({
    stdin: {
      contents: `import { loadBiTedContractPage } from './lib/data/bi-sources.ts';
        import { runWithRequestCache } from './lib/data/request-cache.ts';
        export default { fetch() { return runWithRequestCache(async () => {
          const [first, repeated] = await Promise.all([
            loadBiTedContractPage({ year: 2026, limit: 2 }),
            loadBiTedContractPage({ year: 2026, limit: 2 })
          ]);
          return Response.json({ first, sameRequestShared: first === repeated });
        }); } };`,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts',
    },
    bundle: true, write: false, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'],
    target: 'es2022', conditions: ['workerd', 'worker', 'browser'], minify: true,
    external: ['node:async_hooks', 'cloudflare:workers'],
  });
  const calls = [];
  const runtime = new Miniflare({
    modules: true, script: bundled.outputFiles[0].text,
    compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'],
    outboundService: async request => {
      calls.push(request.url);
      if (request.url === 'https://api.ted.europa.eu/v3/notices/search') {
        const search = await request.json();
        assert.equal(search.onlyLatestVersions, true);
        assert.equal(search.limit, 2);
        return Response.json({ notices: ids.map(id => ({ 'publication-number': id, 'publication-date': '2026-12-03' })), totalNoticeCount: 2, timedOut: false });
      }
      const notice = /^https:\/\/ted\.europa\.eu\/en\/notice\/([^/]+)\/xml$/.exec(request.url)?.[1];
      if (fixtures.has(notice)) return new Response(fixtures.get(notice), { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
      throw new Error(`Unexpected external resource: ${request.url}`);
    },
  });
  try {
    await runtime.ready;
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await runtime.dispatchFetch('https://bi-source-fixture.example/');
      assert.equal(response.status, 200);
      const { first, sameRequestShared } = await response.json();
      assert.equal(sameRequestShared, true);
      assert.equal(first.sources[0].status, 'ok', JSON.stringify(first.sources));
      assert.deepEqual(first.coverage.inspectedNoticeIds, ids);
      assert.equal(first.contracts.length, 2);
      assert.equal(first.contracts[0].suppliers[0].id, '5564519345');
      assert.equal(first.contracts[0].startAt, undefined);
      assert.equal(first.contracts[1].suppliers[0].id, '5564329679');
      assert.equal(first.contracts[1].endAt, '2028-11-01');
      assert.match(first.contracts[0].rawSourceUrl, /\/xml$/);
      assert.equal(first.contracts[0].documentUrl, undefined);
    }
    assert.equal(calls.filter(url => url.includes('/v3/notices/search')).length, 2);
    assert.equal(calls.filter(url => url.endsWith('/xml')).length, 4);
  } finally { await runtime.dispose(); }
});
