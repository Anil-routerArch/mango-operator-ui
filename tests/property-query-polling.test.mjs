import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('scoped row telemetry cannot postpone independent overview reconciliation', async () => {
  const packageJsonPath = path.resolve(
    import.meta.dirname,
    '..',
    'node_modules',
    '@tanstack',
    'query-core',
    'package.json'
  );
  const installedVersion = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8')).version;
  assert.equal(installedVersion, '5.103.2');

  const originalWindow = globalThis.window;
  globalThis.window = {};
  const { QueryClient, QueryObserver } = await import('@tanstack/query-core');

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let overviewFetches = 0;
  const overviewObserver = new QueryObserver(client, {
    queryKey: ['scope-overview', 'property', 'property-a'],
    queryFn: async () => ({
      summary: { totalDevices: 500, onlineDevices: 500 - overviewFetches++, offlineDevices: overviewFetches },
    }),
    refetchInterval: 30,
    refetchIntervalInBackground: true,
  });
  const unsubscribe = overviewObserver.subscribe(() => {});

  try {
    await new Promise((resolve) => setTimeout(resolve, 20));
    let patch = 0;
    const patchTimer = setInterval(() => {
      patch += 1;
      client.setQueryData(
        ['scope-devices', 'property', 'property-a', { type: 'switch' }],
        { devices: [{ serialNumber: 'visible-switch', patch }] }
      );
    }, 5);

    await new Promise((resolve) => setTimeout(resolve, 140));
    clearInterval(patchTimer);

    assert.ok(
      overviewFetches >= 3,
      `expected independent overview reconciliation during sustained row telemetry; received ${overviewFetches} fetches`
    );
  } finally {
    unsubscribe();
    client.clear();
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }
});
