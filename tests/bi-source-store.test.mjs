import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const source = await readFile(new URL('../lib/data/bi-source-store.ts', import.meta.url), 'utf8');
const requestSource = await readFile(new URL('../lib/data/request-cache.ts', import.meta.url), 'utf8');
const requestModule = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(requestSource)).toString('base64')}`;
const { runWithRequestCache } = await import(requestModule);
const RealDate = Date;
let sequence = 0;
function clock() {
  const time = { now: RealDate.parse('2026-12-03T10:00:00Z') };
  time.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : [time.now])); } static now() { return time.now; } };
  time.iso = () => new RealDate(time.now).toISOString();
  return time;
}
class Database {
  rows = new Map();
  prepare() {
    let args;
    return { bind(...values) { args = values; return this; },
      first: async () => this.rows.get(args[0]) || null,
      run: async () => { this.rows.set(args[0], { expires_at: args[2], payload: args[3] }); return { success: true }; },
    };
  }
}
async function loadStore(time, db = new Database()) {
  const key = `__biStore${++sequence}`;
  globalThis[key] = { env: { DB: db }, Date: time.Date };
  const javascript = stripTypeScriptTypes(source.replace("import { env } from 'cloudflare:workers';", `const {env, Date}=globalThis[${JSON.stringify(key)}];`)
    .replace("from './request-cache'", `from '${requestModule}'`));
  try { return await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`); }
  finally { delete globalThis[key]; }
}
const gate = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };
function page(time, id = 'observed') {
  return { contracts: [{ id, fetchedAt: time.iso() }], sources: [{ id: 'ted-2026-p1', label: 'TED', status: 'partial', fetchedAt: time.iso(), url: 'https://ted.europa.eu/', count: 1, message: 'Bounded source page' }],
    warnings: [], fetchedAt: time.iso(), coverage: { source: 'ted', year: 2026, page: 1, pageSize: 20, inspectedNotices: 20, totalNotices: 100, hasMore: true, nextPage: 2 } };
}

test('BI public pages persist across independent Worker modules without changing source time', async () => {
  const time = clock(), db = new Database(), first = await loadStore(time, db);
  const original = await first.withBiSourceCache('ted:2026:1:20', async () => page(time));
  time.now += 60_001;
  const second = await loadStore(time, db);
  const cached = await second.withBiSourceCache('ted:2026:1:20', async () => { throw Error('Must not refetch a fresh public snapshot'); });
  assert.deepEqual(cached, original);
  assert.equal(db.rows.size, 1);
  await assert.rejects(() => second.withBiSourceCache('https://untrusted.example/', async () => page(time)), /Ogiltig/);
});

test('BI failed refresh retains historical data with an explicit stale label and original timestamp', async () => {
  const time = clock(), db = new Database(), api = await loadStore(time, db);
  const original = await api.withBiSourceCache('ted:2026:1:20', async () => page(time));
  time.now += 24 * 60 * 60_000 + 1;
  const result = await api.withBiSourceCache('ted:2026:1:20', async previous => {
    assert.deepEqual(previous, original, 'The source must receive the last verified page to recover only gaps');
    throw Error('TED HTTP 503');
  });
  assert.equal(result.fetchedAt, original.fetchedAt);
  assert.equal(result.sources[0].fetchedAt, original.fetchedAt);
  assert.equal(result.sources[0].stale, true);
  assert.match(result.warnings.join(' '), /503/);
  assert.equal(JSON.parse([...db.rows.values()][0].payload).data.fetchedAt, original.fetchedAt);
});

test('BI requests share only their own pending work and other requests never wait for foreign I/O', async () => {
  const time = clock(), api = await loadStore(time), started = gate(), finish = gate(); let calls = 0;
  const loader = async () => { calls++; started.resolve(); await finish.promise; return page(time); };
  const first = runWithRequestCache(() => Promise.all([
    api.withBiSourceCache('ted:2026:1:20', loader), api.withBiSourceCache('ted:2026:1:20', loader),
  ]));
  await started.promise;
  let timer;
  try {
    await assert.rejects(Promise.race([
      runWithRequestCache(() => api.withBiSourceCache('ted:2026:1:20', loader)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Foreign pending promise was awaited')), 500); }),
    ]), /annat anrop/);
    assert.equal(calls, 1);
  } finally { clearTimeout(timer); finish.resolve(); }
  const results = await first; assert.equal(results[0], results[1]);
});

test('BI cache does not persist failed empty pages or count them as a verified zero', async () => {
  const time = clock(), db = new Database(), api = await loadStore(time, db); let calls = 0;
  const failure = async () => { calls++; return { ...page(time), contracts: [], sources: [{ status: 'error', message: 'Rate limited' }] }; };
  await assert.rejects(() => api.withBiSourceCache('ted:2026:1:20', failure), /Rate limited/);
  await assert.rejects(() => api.withBiSourceCache('ted:2026:1:20', failure, true), /Rate limited/);
  assert.equal(calls, 1); assert.equal(db.rows.size, 0);
});

test('an expired BI lease cannot overwrite the newer completed page', async () => {
  const time = clock(), db = new Database(), api = await loadStore(time, db), started = gate(), finish = gate();
  const old = runWithRequestCache(() => api.withBiSourceCache('ted:2026:1:20', async () => { started.resolve(); await finish.promise; return page(time, 'abandoned'); }));
  await started.promise; time.now += 90_001;
  const fresh = await runWithRequestCache(() => api.withBiSourceCache('ted:2026:1:20', async () => page(time, 'latest')));
  finish.resolve(); await old;
  const actual = await api.withBiSourceCache('ted:2026:1:20', async () => { throw Error('Unexpected refresh'); });
  assert.deepEqual(actual, fresh); assert.equal(actual.contracts[0].id, 'latest');
});
