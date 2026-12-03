import { AsyncLocalStorage } from 'node:async_hooks';

const requests = new AsyncLocalStorage<Map<string, Promise<unknown>>>();

/** A Worker request owns its I/O promises. Only completed data may outlive it. */
export function runWithRequestCache<T>(work: () => T): T {
  return requests.run(new Map(), work);
}

export function requestMemo<T>(key: string, load: () => Promise<T>): Promise<T> {
  const pending = requests.getStore();
  if (!pending) return load();
  const active = pending.get(key);
  if (active) return active as Promise<T>;
  const promise = Promise.resolve().then(load).finally(() => pending.delete(key));
  pending.set(key, promise);
  return promise;
}
