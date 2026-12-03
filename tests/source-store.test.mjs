import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const source = await readFile(new URL('../lib/data/source-store.ts', import.meta.url), 'utf8');
const requestCacheSource = await readFile(new URL('../lib/data/request-cache.ts', import.meta.url), 'utf8');
const requestCacheModule = `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(requestCacheSource)).toString('base64')}`;
const { runWithRequestCache } = await import(requestCacheModule);
const RealDate = Date;
let moduleSequence = 0;

// Small D1 double for this module's persisted snapshots and source checks only.
// No network, SQL engine, application schema or browser is needed for these tests.
class FakeD1 {
  snapshots = new Map();
  checks = new Map();
  unavailable = false;
  failWrites = false;
  prepare(sql) {
    let args = [];
    return {
      bind(...values) { args = values; return this; },
      first: async () => {
        if (this.unavailable) throw Error('Simulated D1 read failure');
        if (sql.includes('FROM source_snapshots')) return this.snapshots.get(args[0]) || null;
        if (sql.includes('FROM source_checks')) return this.checks.get(args[0]) || null;
        throw Error('Unexpected SQL read in source-store test');
      },
      all: async () => {
        if (this.unavailable) throw Error('Simulated D1 read failure');
        if (sql.includes('FROM source_checks')) return { results: [...this.checks.values()] };
        throw Error('Unexpected SQL list in source-store test');
      },
      run: async () => {
        if (this.unavailable || this.failWrites) throw Error('Simulated D1 write failure');
        if (sql.startsWith('INSERT INTO source_snapshots')) {
          const [sourceId, fetchedAt, expiresAt, payload] = args;
          this.snapshots.set(sourceId, { fetched_at: fetchedAt, expires_at: expiresAt, payload });
          return { success: true };
        }
        if (sql.startsWith('INSERT INTO source_checks')) {
          const [sourceId, checkedAt, payload] = args;
          this.checks.set(sourceId, { checked_at: checkedAt, payload });
          return { success: true };
        }
        throw Error('Unexpected SQL mutation in source-store test');
      },
    };
  }
  async batch(statements) {
    if (this.unavailable || this.failWrites) throw Error('Simulated D1 batch failure');
    return Promise.all(statements.map(statement => statement.run()));
  }
}

function clock() {
  const state = { now: RealDate.parse('2026-12-03T08:00:00Z') };
  state.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [state.now])); }
    static now() { return state.now; }
  };
  state.iso = () => new RealDate(state.now).toISOString();
  state.advance = milliseconds => { state.now += milliseconds; };
  return state;
}

async function store(env, time) {
  const key = `__sourceStoreTest${++moduleSequence}`;
  globalThis[key] = { env, Date: time.Date };
  const mocked = source.replace("import { env } from 'cloudflare:workers';", `const { env, Date } = globalThis[${JSON.stringify(key)}];`)
    .replace("from './request-cache'", `from '${requestCacheModule}'`);
  assert.notEqual(mocked, source, 'The Workers import must be replaced explicitly');
  try {
    const javascript = stripTypeScriptTypes(mocked);
    return await import(`data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`);
  } finally { delete globalThis[key]; }
}

function batch(id, ids, time) {
  return {
    source: { id, label: id, url: 'https://source.example/', status: 'partial', fetchedAt: time.iso(), count: ids.length, message: 'Verified source snapshot' },
    items: ids.map(rowId => ({ id: rowId, sourceId: id, title: rowId, fetchedAt: time.iso() })),
    warnings: ['Bounded source snapshot'],
  };
}

function failed(id) {
  return { source: { id, label: id, url: 'https://source.example/', status: 'error', message: 'Provider HTTP 503' }, items: [], warnings: ['Source unavailable'] };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function withoutWaitingForAnotherRequest(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('The second request waited for a foreign in-flight promise')), 500);
    })]);
  } finally { clearTimeout(timer); }
}

test('one request may coalesce its own source reads without sharing its pending promise with another request', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  const gate = deferred(), started = deferred(); let loads = 0;
  const load = async () => { loads++; started.resolve(); await gate.promise; return batch('licitera', ['ready'], time); };
  const first = runWithRequestCache(() => Promise.all([
    api.withSourceCache('licitera', load, 60 * 60_000),
    api.withSourceCache('licitera', load, 60 * 60_000),
  ]));
  try {
    await started.promise;
    const other = await withoutWaitingForAnotherRequest(runWithRequestCache(() => api.withSourceCache('licitera', load, 60 * 60_000)));
    assert.equal(loads, 1);
    assert.equal(other.source.status, 'partial');
    assert.equal(other.source.count, undefined, 'An unfinished fetch is not a verified zero');
    assert.equal(other.source.fetchedAt, undefined);
    assert.match(other.source.message, /pågår/);
    assert.equal(db.checks.size, 0, 'A temporary busy response must not overwrite the actual source check');
  } finally { gate.resolve(); }
  const rows = await first;
  assert.equal(rows[0], rows[1], 'Only callers within the same request share the pending work');
  const reused = await runWithRequestCache(() => api.withSourceCache('licitera', load, 60 * 60_000));
  assert.deepEqual(reused.items.map(row => row.id), ['ready']);
  assert.equal(loads, 1, 'Completed data can safely cross request boundaries');
});

test('concurrent Pabliq requests neither share foreign promises nor multiply provider calls', async () => {
  const time = clock(), api = await store({}, time), gate = deferred(), started = deferred(); let loads = 0;
  const load = async () => { loads++; started.resolve(); await gate.promise; return failed('pabliq'); };
  const first = runWithRequestCache(() => api.withSourceCache('pabliq', load, 60 * 60_000, true));
  try {
    await started.promise;
    const concurrent = await withoutWaitingForAnotherRequest(Promise.all(Array.from({ length: 5 }, () =>
      runWithRequestCache(() => api.withSourceCache('pabliq', load, 60 * 60_000, true)))));
    assert.equal(loads, 1, 'The same isolate starts only one quota-limited provider load');
    assert(concurrent.every(result => result.source.status === 'partial' && result.source.count === undefined));
  } finally { gate.resolve(); }
  await first;
  time.advance(15 * 60_000 - 1);
  await runWithRequestCache(() => api.withSourceCache('pabliq', load, 60 * 60_000, true));
  assert.equal(loads, 1, 'The persisted/in-memory failed-attempt backoff still applies after completion');
  time.advance(1);
  await runWithRequestCache(() => api.withSourceCache('pabliq', load, 60 * 60_000, true));
  assert.equal(loads, 2);
});

test('a concurrent refresh returns the previous snapshot with its original fetch date and explicit stale state', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  const original = await api.withSourceCache('licitera', async () => batch('licitera', ['old'], time), 60_000);
  time.advance(60_001);
  const gate = deferred(), started = deferred();
  const refreshing = runWithRequestCache(() => api.withSourceCache('licitera', async () => {
    started.resolve(); await gate.promise; return batch('licitera', ['new'], time);
  }, 60_000));
  try {
    await started.promise;
    const other = await withoutWaitingForAnotherRequest(runWithRequestCache(() => api.withSourceCache('licitera', async () => {
      throw Error('A concurrent request must not start a duplicate refresh');
    }, 60_000)));
    assert.deepEqual(other.items.map(row => row.id), ['old']);
    assert.equal(other.source.fetchedAt, original.source.fetchedAt);
    assert.equal(other.source.stale, true);
    assert.equal(other.source.status, 'partial');
    assert.match(other.source.message, /pågår/);
    assert.doesNotMatch(other.source.message, /misslyckades/);
  } finally { gate.resolve(); }
  await refreshing;
});

test('an abandoned-request reservation expires and a late old completion cannot overwrite or unlock the new load', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  const oldGate = deferred(), oldStarted = deferred(), newGate = deferred(), newStarted = deferred();
  const old = runWithRequestCache(() => api.withSourceCache('pabliq', async () => {
    oldStarted.resolve(); await oldGate.promise; return batch('pabliq', ['obsolete'], time);
  }, 60 * 60_000, true));
  await oldStarted.promise;
  time.advance(15 * 60_000);
  let newerLoads = 0;
  const newer = runWithRequestCache(() => api.withSourceCache('pabliq', async () => {
    newerLoads++; newStarted.resolve(); await newGate.promise; return batch('pabliq', ['current'], time);
  }, 60 * 60_000, true));
  try {
    await withoutWaitingForAnotherRequest(newStarted.promise);
    oldGate.resolve(); await old;
    assert.equal(db.snapshots.size, 0, 'The superseded request cannot publish its late result');
    const busy = await withoutWaitingForAnotherRequest(runWithRequestCache(() => api.withSourceCache('pabliq', async () => {
      newerLoads++; return batch('pabliq', ['unexpected-third-load'], time);
    }, 60 * 60_000, true)));
    assert.equal(newerLoads, 1, 'Old finally cleanup must not remove the newer reservation');
    assert.match(busy.source.message, /pågår/);
  } finally { oldGate.resolve(); newGate.resolve(); }
  await newer;
  const coldModule = await store({ DB: db }, time);
  const persisted = await coldModule.withSourceCache('pabliq', async () => { throw Error('Must use the current snapshot'); }, 60 * 60_000);
  assert.deepEqual(persisted.items.map(row => row.id), ['current']);
});

test('a successful snapshot survives a fresh module and retains its real fetch timestamp', async () => {
  const db = new FakeD1(), time = clock();
  const first = await store({ DB: db }, time);
  let fetches = 0;
  const load = async () => { fetches++; return batch('licitera', ['a', 'b'], time); };
  const imported = await first.withSourceCache('licitera', load, 60 * 60_000);
  const fetchedAt = imported.source.fetchedAt;
  time.advance(5 * 60_000);
  const coldModule = await store({ DB: db }, time);
  const reused = await coldModule.withSourceCache('licitera', load, 60 * 60_000);
  assert.equal(fetches, 1);
  assert.deepEqual(reused.items.map(row => row.id), ['a', 'b']);
  assert.equal(reused.source.fetchedAt, fetchedAt);
  assert.notEqual(reused.source.fetchedAt, time.iso());
  assert.equal((await coldModule.readSourceChecks())[0].id, 'licitera');
});

test('failed refresh keeps old rows as stale, preserves fetchedAt, and backs off for one minute', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  const original = await api.withSourceCache('licitera', async () => batch('licitera', ['old-row'], time), 60 * 60_000);
  const originalFetchedAt = original.source.fetchedAt;
  time.advance(2 * 60_000);
  let retries = 0;
  const fail = async () => { retries++; return failed('licitera'); };
  const stale = await api.withSourceCache('licitera', fail, 60 * 60_000, true);
  const failedAt = time.iso();
  assert.equal(stale.source.stale, true);
  assert.equal(stale.source.status, 'partial');
  assert.equal(stale.source.fetchedAt, originalFetchedAt);
  assert.equal(stale.source.lastAttemptAt, failedAt);
  assert.deepEqual(stale.items.map(row => row.id), ['old-row']);
  assert.match(stale.source.message, /503/);
  time.advance(59_000);
  const coldModule = await store({ DB: db }, time);
  const throttled = await coldModule.withSourceCache('licitera', fail, 60 * 60_000, true);
  assert.equal(retries, 1, 'Force cannot bypass a persisted failed-attempt backoff');
  assert.equal(throttled.source.stale, true);
  assert.equal(throttled.source.fetchedAt, originalFetchedAt);
  assert.equal(throttled.source.lastAttemptAt, failedAt);
  time.advance(1_001);
  await coldModule.withSourceCache('licitera', fail, 60 * 60_000, true);
  assert.equal(retries, 2);
});

test('Pabliq backs off for 15 minutes after failure even with no previous snapshot', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  let retries = 0;
  const fail = async () => { retries++; return failed('pabliq'); };
  await api.withSourceCache('pabliq', fail, 60 * 60_000, true);
  time.advance(15 * 60_000 - 1);
  const coldModule = await store({ DB: db }, time);
  const throttled = await coldModule.withSourceCache('pabliq', fail, 60 * 60_000, true);
  assert.equal(retries, 1);
  assert.equal(throttled.source.status, 'error');
  time.advance(1);
  await coldModule.withSourceCache('pabliq', fail, 60 * 60_000, true);
  assert.equal(retries, 2);
});

test('a later Pabliq replay replaces the snapshot and removes withdrawn records', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  await api.withSourceCache('pabliq', async () => batch('pabliq', ['withdrawn', 'retained'], time), 60 * 60_000);
  time.advance(15 * 60_000);
  const replaced = await api.withSourceCache('pabliq', async () => batch('pabliq', ['retained'], time), 60 * 60_000, true);
  assert.deepEqual(replaced.items.map(row => row.id), ['retained']);
  const coldModule = await store({ DB: db }, time);
  const persisted = await coldModule.withSourceCache('pabliq', async () => { throw Error('Must use persisted replacement'); }, 60 * 60_000);
  assert.deepEqual(persisted.items.map(row => row.id), ['retained']);
  assert.equal(persisted.source.fetchedAt, time.iso());
});

for (const mode of ['missing', 'unavailable']) {
  test(`Pabliq backoff still applies within the isolate when D1 is ${mode}`, async () => {
    const time = clock(), db = new FakeD1();
    db.unavailable = true;
    const api = await store(mode === 'missing' ? {} : { DB: db }, time);
    let loads = 0;
    const fail = async () => { loads++; return failed('pabliq'); };
    for (let attempt = 0; attempt < 6; attempt++) await api.withSourceCache('pabliq', fail, 60 * 60_000, true);
    assert.ok(loads <= 1, 'Unavailable persistence must not permit six immediate Pabliq loads (up to 24 provider requests)');
    time.advance(15 * 60_000 - 1);
    await api.withSourceCache('pabliq', fail, 60 * 60_000, true);
    assert.ok(loads <= 1, 'The same 15-minute minimum applies after persistence failure');
    time.advance(1);
    await api.withSourceCache('pabliq', fail, 60 * 60_000, true);
    assert.ok(loads <= 2, 'The source can retry once the waiting period has passed');
  });
}

test('a persisted successful check without a large snapshot still prevents a cold-module quota retry', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  let loads = 0;
  const large = async () => {
    loads++;
    const result = batch('pabliq', ['large-row'], time);
    result.items[0].description = 'x'.repeat(1_810_000);
    return result;
  };
  await api.withSourceCache('pabliq', large, 60 * 60_000, true);
  assert.equal(db.snapshots.has('pabliq'), false, 'Fixture must exceed the durable snapshot size guard');
  assert.equal(db.checks.has('pabliq'), true, 'A successful attempt check still fits in D1');
  time.advance(1_000);
  const coldModule = await store({ DB: db }, time);
  await coldModule.withSourceCache('pabliq', large, 60 * 60_000, true);
  assert.equal(loads, 1, 'A partial/ok check without a payload must still enforce the source quota');
});

test('a newer memory check outranks an older readable D1 check after a write failure', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  let loads = 0;
  const fail = async () => { loads++; return failed('pabliq'); };
  await api.withSourceCache('pabliq', fail, 60 * 60_000, true);
  time.advance(15 * 60_000);
  db.failWrites = true;
  for (let attempt = 0; attempt < 6; attempt++) await api.withSourceCache('pabliq', fail, 60 * 60_000, true);
  assert.equal(loads, 2, 'The last successful D1 write is older than the most recent memory check');
});

test('a newer memory snapshot prevents withdrawn rows from reappearing after a D1 write failure', async () => {
  const db = new FakeD1(), time = clock(), api = await store({ DB: db }, time);
  await api.withSourceCache('pabliq', async () => batch('pabliq', ['withdrawn', 'retained'], time), 60 * 60_000);
  time.advance(15 * 60_000);
  db.failWrites = true;
  await api.withSourceCache('pabliq', async () => batch('pabliq', ['retained'], time), 60 * 60_000, true);
  const cached = await api.withSourceCache('pabliq', async () => { throw Error('Must use the new memory snapshot'); }, 60 * 60_000);
  assert.deepEqual(cached.items.map(row => row.id), ['retained']);
  assert.equal(cached.source.fetchedAt, time.iso());
});
