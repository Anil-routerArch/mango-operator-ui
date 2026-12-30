import assert from 'node:assert/strict';
import test from 'node:test';
import { AxiosError } from 'axios';
import { QueryClient, QueryObserver } from '@tanstack/query-core';
import { createApiLoader } from './load-api-module.mjs';

const { protectedEnabled, protectedRetry } = createApiLoader()('protectedQueryPolicy');
const denied = new AxiosError('Denied', undefined, undefined, undefined, { status: 403 });

test('a cached denial survives remount and reconnect while manual retry and other resources work', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retryDelay: 0 } } });
  let allowed = false;
  let attempts = 0;
  const options = {
    queryKey: ['scope', 'one'],
    queryFn: async () => {
      attempts++;
      if (!allowed) throw denied;
      return 'authorized';
    },
    enabled: protectedEnabled(),
    retry: protectedRetry(),
    refetchInterval: 15_000,
  };
  const first = new QueryObserver(client, options);
  const unsubscribe = first.subscribe(() => {});
  await first.refetch({ cancelRefetch: false });
  unsubscribe();

  const remounted = new QueryObserver(client, options);
  const stop = remounted.subscribe(() => {});
  try {
    remounted.getCurrentQuery().onOnline();
    assert.equal(remounted.getCurrentResult().isEnabled, false);
    assert.equal(attempts, 1);
    assert.equal(await client.fetchQuery({ ...options, queryKey: ['scope', 'two'], queryFn: async () => 'other' }), 'other');
    allowed = true;
    assert.equal((await remounted.refetch()).data, 'authorized');
    assert.equal(remounted.getCurrentResult().isEnabled, true);
    assert.equal(attempts, 2);
  } finally {
    stop();
    client.clear();
  }
});

test('policy preserves caller prerequisites and transient retry limits', () => {
  assert.equal(protectedEnabled(false)({ state: { error: null } }), false);
  const retry = protectedRetry((count) => count < 2);
  assert.equal(retry(0, denied), false);
  assert.equal(retry(0, new AxiosError('Unauthorized', undefined, undefined, undefined, { status: 401 })), false);
  for (const error of [new Error('offline'), new AxiosError('Unavailable', undefined, undefined, undefined, { status: 503 })]) {
    assert.equal(retry(1, error), true);
    assert.equal(retry(2, error), false);
  }
});
