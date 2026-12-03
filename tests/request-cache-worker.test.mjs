import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import test from 'node:test';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function within(promise, message) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), 3000);
    })]);
  } finally { clearTimeout(timer); }
}

test('Worker caches share pending I/O only within a request and reuse completed data across requests', { timeout: 20000 }, async () => {
  const bundled = await build({
    stdin: {
      contents: `
        import { cached } from './lib/data/cache.ts';
        import { runWithRequestCache } from './lib/data/request-cache.ts';
        export default { fetch(request) {
          return runWithRequestCache(async () => {
            try {
              const owner = new URL(request.url).searchParams.get('owner');
              let loads = 0;
              // Exercise async context propagation before either cache lookup.
              await Promise.resolve();
              const load = async () => {
                loads++;
                const response = await fetch('https://upstream.example/snapshot?owner=' + owner);
                return await response.json();
              };
              const [first, second] = await Promise.all([
                cached('same-source-snapshot', load),
                cached('same-source-snapshot', load),
              ]);
              return Response.json({ owner, loads, first, second, sameValueObject: first === second });
            } catch (error) {
              return Response.json({ error: String(error) }, { status: 500 });
            }
          });
        } };`,
      resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts',
    },
    bundle: true, write: false, format: 'esm', platform: 'neutral', mainFields: ['module', 'main'],
    target: 'es2022', conditions: ['workerd', 'worker', 'browser'], external: ['node:async_hooks'],
  });
  const arrivals = new Map(['A', 'B'].map(owner => [owner, deferred()]));
  const releases = new Map(['A', 'B'].map(owner => [owner, deferred()]));
  const upstreamCalls = [];
  const inFlight = [];
  const runtime = new Miniflare({
    modules: true, script: bundled.outputFiles[0].text,
    compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'],
    outboundService: async request => {
      const owner = new URL(request.url).searchParams.get('owner');
      upstreamCalls.push(owner);
      if (!arrivals.has(owner)) return Response.json({ unexpectedRequest: owner }, { status: 500 });
      arrivals.get(owner).resolve();
      // Real fetch I/O stays pending until the test explicitly releases its request.
      await releases.get(owner).promise;
      return Response.json({ loadedBy: owner, rows: [1, 2, 3] });
    },
  });
  const dispatch = owner => {
    const result = runtime.dispatchFetch(`https://worker-fixture.example/?owner=${owner}`)
      .then(async response => ({ status: response.status, body: await response.json() }));
    inFlight.push(result.catch(() => undefined));
    return result;
  };
  try {
    // Runtime startup is independent of request-cache behavior. Start the short
    // deterministic I/O barriers only after Workerd is listening.
    await runtime.ready;
    const firstRequest = dispatch('A');
    await within(arrivals.get('A').promise, 'First request never reached upstream I/O');
    assert.deepEqual(upstreamCalls, ['A']);

    // A is still awaiting its fetch. B must start its own I/O for the same key,
    // instead of awaiting a Promise owned by A's Worker request context.
    const secondRequest = dispatch('B');
    await within(arrivals.get('B').promise, 'Separate Worker requests incorrectly shared pending I/O for the same cache key');
    assert.deepEqual(upstreamCalls, ['A', 'B'], 'The two calls within each request must share one fetch');

    releases.get('A').resolve();
    const first = await within(firstRequest, 'First request failed to complete after its own I/O resolved');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.loads, 1);
    assert.deepEqual(first.body.first, { loadedBy: 'A', rows: [1, 2, 3] });
    assert.deepEqual(first.body.second, first.body.first);
    assert.equal(first.body.sameValueObject, true);

    releases.get('B').resolve();
    const second = await within(secondRequest, 'Second request failed to complete after its own I/O resolved');
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.loads, 1);
    assert.deepEqual(second.body.first, { loadedBy: 'B', rows: [1, 2, 3] });
    assert.deepEqual(second.body.second, second.body.first);
    assert.equal(second.body.sameValueObject, true);

    // B completed last. Its plain data may safely outlive the owning request;
    // a third request must not execute a loader or retain a pending I/O object.
    const third = await within(dispatch('C'), 'Completed cached data could not be reused by a later Worker request');
    assert.equal(third.status, 200, JSON.stringify(third.body));
    assert.equal(third.body.loads, 0);
    assert.deepEqual(third.body.first, second.body.first);
    assert.deepEqual(third.body.second, second.body.first);
    assert.equal(third.body.sameValueObject, true);
    assert.deepEqual(upstreamCalls, ['A', 'B']);
  } finally {
    for (const release of releases.values()) release.resolve();
    await within(Promise.allSettled(inFlight), 'Pending test requests did not settle during cleanup').catch(() => undefined);
    await runtime.dispose();
  }
});
