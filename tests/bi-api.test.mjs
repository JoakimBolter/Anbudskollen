import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const source = await readFile(new URL('../app/api/bi-planering/route.ts', import.meta.url), 'utf8');
let sequence = 0;
async function route() {
  const calls = [];
  const data = { contracts: [], sources: [{ id: 'ted-page', label: 'TED', status: 'partial', url: 'https://ted.europa.eu/', message: 'Reviewed page' }], warnings: [], fetchedAt: '2026-12-03T10:00:00Z', coverage: { source: 'ted', year: 2026, page: 1 } };
  const globals = `__biApi${++sequence}`;
  globalThis[globals] = {
    loadBiAvropaContracts: async refresh => { calls.push(['avropa', refresh]); return { ...data, coverage: { source: 'avropa' } }; },
    loadBiTedContractPage: async options => { calls.push(['ted', options]); return data; },
    withBiSourceCache: async (key, loader, refresh) => { calls.push(['cache', key, refresh]); return loader(data); },
    recordSourceChecks: async states => { calls.push(['check', states]); },
  };
  const rewritten = source.replace(/^import .+;\n/gm, '')
    .replace('/** Fixed public', `const {loadBiAvropaContracts,loadBiTedContractPage,withBiSourceCache,recordSourceChecks}=globalThis[${JSON.stringify(globals)}];\n/** Fixed public`);
  try {
    const api = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(rewritten)).toString('base64')}`);
    return { ...api, calls, previous: data };
  } finally { delete globalThis[globals]; }
}

test('BI API rejects arbitrary publishers, invalid dates and page-size changes before upstream I/O', async () => {
  const api = await route();
  for (const query of ['source=https://example.com', 'source=ted&year=2022', 'source=ted&year=2099', 'source=ted&year=2026&limit=1000', 'source=ted&page=-1', 'source=ted&page=1.5', 'source=ted&page=1001']) {
    const response = await api.GET(new Request('https://portal.example/api/bi-planering?' + query));
    assert.equal(response.status, 400, query);
  }
  assert.equal(api.calls.length, 0);
});

test('BI API preserves exact page/coverage and uses a separate typed cache key', async () => {
  const api = await route();
  const response = await api.GET(new Request('https://portal.example/api/bi-planering?source=ted&year=2026&page=1&limit=20&refresh=1'));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.coverage, { source: 'ted', year: 2026, page: 1 });
  assert.deepEqual(api.calls[0], ['cache', 'ted:2026:1:20', true]);
  assert.deepEqual(api.calls[1], ['ted', { year: 2026, page: 1, limit: 20, previous: api.previous }]);
  assert.match(api.calls[2][1][0].message, /inte hela marknaden/);
});

test('BI API reuses the established Avropa loader without assigning TED dates or values', async () => {
  const api = await route();
  const response = await api.GET(new Request('https://portal.example/api/bi-planering?source=avropa'));
  assert.equal(response.status, 200);
  assert.deepEqual(api.calls, [['avropa', false]]);
  assert.deepEqual((await response.json()).coverage, { source: 'avropa' });
});
