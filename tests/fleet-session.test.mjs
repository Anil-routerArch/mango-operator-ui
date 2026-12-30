import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { AxiosError } from 'axios';
import { Window } from 'happy-dom';
import { createServer } from 'vite';

const fleetKey = ['paginated-fleet-devices', 0, 10, false, 'online'];
const rootSerial = '53494d000001';
const operatorSerial = '53494d000002';

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function reply(config, data, status = 200) {
  const response = { data, status, config, headers: {} };
  if (status >= 400) throw new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, config, null, response);
  return response;
}

function fleet(serial, totalCount) {
  return {
    devices: [{ serialNumber: serial, name: serial, model: 'AP', connected: true }],
    totalCount, totalPages: Math.ceil(totalCount / 10), pageIndex: 0, pageSize: 10,
  };
}

// Simulate replacement of the document AND the application's module graph.
// The test verifies that production requested a reload before booting again.
async function boot(t, { token, role, mfa = false }) {
  const window = new Window({ url: 'http://localhost/#/devices' });
  window._env_ = { VITE_MANGO_MDU_URL: 'http://mdu.test', VITE_UCENTRALPROV_URL: 'http://owprov.test' };
  for (const key of [
    'document', 'HTMLElement', 'Element', 'ShadowRoot', 'Node', 'Event', 'CustomEvent',
    'MutationObserver', 'ResizeObserver', 'getComputedStyle', 'localStorage', 'sessionStorage', 'navigator',
  ]) {
    Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
  }
  globalThis.window = window;
  globalThis.requestAnimationFrame = window.requestAnimationFrame.bind(window);
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame.bind(window);
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let reloads = 0;
  let queriesAtReload;
  window.location.reload = () => {
    reloads++;
    queriesAtReload = queryClient.getQueryCache().getAll().length;
  };

  const server = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    server: { middlewareMode: true, ws: false },
  });
  const { act, createElement: h } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { ChakraProvider } = await import('@chakra-ui/react');
  const { QueryClientProvider } = await import('@tanstack/react-query');
  const { MemoryRouter } = await import('react-router-dom');
  const { toaster } = await server.ssrLoadModule('/src/components/ui/toaster.tsx');
  const { default: theme } = await server.ssrLoadModule('/src/theme/index.ts');
  const clients = await server.ssrLoadModule('/src/api/client.ts');
  const { queryClient } = await server.ssrLoadModule('/src/api/queryClient.ts');
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retry: false, gcTime: Infinity },
    mutations: { gcTime: Infinity },
  });
  const { useAuthStore } = await server.ssrLoadModule('/src/stores/authStore.ts');
  const { useDevicesUiStore } = await server.ssrLoadModule('/src/stores/devicesUiStore.ts');
  const { DeviceFleetTable } = await server.ssrLoadModule(
    '/src/pages/Devices/components/DeviceFleetTable/DeviceFleetTable.tsx',
  );
  const root = createRoot(window.document.body.appendChild(window.document.createElement('div')));
  let mounted = true;
  const unmount = async () => {
    if (mounted) {
      await act(async () => root.unmount());
      mounted = false;
    }
  };
  t.after(async () => {
    await unmount();
    queryClient.clear();
    await server.close();
    await window.happyDOM.close();
  });

  clients.axiosSec.defaults.adapter = async (config) => {
    if (config.url === 'oauth2' && config.method === 'post') {
      return reply(config, mfa ? { uuid: 'challenge', method: 'email' } : { access_token: token });
    }
    if (config.url === 'oauth2?completeMFAChallenge=true') return reply(config, { access_token: token });
    if (config.url === 'oauth2?me=true') return reply(config, { id: token, userRole: role, name: role });
    return reply(config, {});
  };
  const signIn = async () => {
    const login = useAuthStore.getState();
    const signedIn = await login.login({ userId: role, password: 'test-password' }, !mfa);
    if (mfa) {
      assert.equal(signedIn, false);
      assert.equal(useAuthStore.getState().isAuthenticated, false);
      assert.equal(await login.submitMfa('123456', false), true);
    } else {
      assert.equal(signedIn, true);
    }
    assert.equal(useAuthStore.getState().token, token);
  };
  const render = async () => {
    useDevicesUiStore.getState().setStatusFilter('online');
    await act(async () => root.render(h(ChakraProvider, { value: theme },
      h(QueryClientProvider, { client: queryClient }, h(MemoryRouter, {}, h(DeviceFleetTable))))));
  };
  const until = async (predicate) => {
    for (let i = 0; i < 100 && !predicate(); i++) await act(async () => { await delay(10); });
    assert.ok(predicate());
  };
  const search = async (value) => {
    const input = window.document.querySelector('[aria-label="Search device serial numbers"]');
    await act(async () => input.focus());
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
  const suggestions = () => [...window.document.querySelectorAll('[role="option"]')].map((node) => node.textContent);
  const exportButton = () => window.document.querySelector('[aria-label="Export devices table"]');
  return { act, window, clients, toaster, hide: () => act(async () => root.render(null)), queryClient, useAuthStore, signIn, render, until, search, suggestions, exportButton, reloads: () => reloads, queriesAtReload: () => queriesAtReload, unmount };
}

test('logout replaces the application before restricted MFA login with identical fleet filters', async (t) => {
  const admin = await boot(t, { token: 'root-token', role: 'root' });
  await admin.signIn();
  const delayedFleet = deferred();
  const delayedSearch = deferred();
  let fleetRequests = 0;
  let searchRequests = 0;
  let oldFleetSignal;
  let oldSearchSignal;
  admin.clients.axiosMdu.defaults.adapter = async (config) => {
    assert.equal(config.headers.Authorization, 'Bearer root-token');
    if (++fleetRequests > 1) {
      oldFleetSignal = config.signal;
      await delayedFleet.promise;
    }
    return reply(config, fleet(rootSerial, 99));
  };
  admin.clients.axiosProv.defaults.adapter = async (config) => {
    assert.equal(config.headers.Authorization, 'Bearer root-token');
    if (++searchRequests > 1) {
      oldSearchSignal = config.signal;
      await delayedSearch.promise;
    }
    return reply(config, { serialNumbers: [rootSerial] });
  };
  await admin.render();
  await admin.until(() => admin.exportButton()?.disabled === false);
  assert.equal(admin.queryClient.getQueryData(fleetKey).totalCount, 99);
  await admin.search('53');
  await admin.until(() => admin.suggestions().includes(rootSerial));
  await admin.search('534');
  await admin.until(() => searchRequests === 2);
  await admin.queryClient.invalidateQueries({ queryKey: fleetKey, refetchType: 'none' });
  await admin.act(async () => { void admin.queryClient.refetchQueries({ queryKey: fleetKey }); });
  await admin.until(() => fleetRequests === 2);

  await admin.act(async () => {
    await admin.useAuthStore.getState().logout();
    await admin.unmount();
  });
  assert.equal(admin.reloads(), 1);
  assert.equal(oldFleetSignal.aborted, true);
  assert.equal(oldSearchSignal.aborted, true);
  assert.equal(admin.window.location.hash, '#/login');
  assert.equal(admin.queriesAtReload(), 0);
  for (const store of [admin.window.localStorage, admin.window.sessionStorage]) {
    assert.equal(store.getItem('access_token'), null);
  }
  for (const client of admin.clients.allAxiosInstances) {
    assert.equal(client.defaults.headers.common.Authorization, undefined);
  }

  const operator = await boot(t, { token: 'operator-token', role: 'admin', mfa: true });
  assert.notEqual(operator.queryClient, admin.queryClient);
  assert.notEqual(operator.useAuthStore, admin.useAuthStore);
  assert.deepEqual(operator.queryClient.getQueryCache().getAll(), []);
  await operator.signIn();
  operator.clients.axiosMdu.defaults.adapter = async (config) => {
    assert.equal(config.headers.Authorization, 'Bearer operator-token');
    assert.equal(config.params.availability, 'online');
    return reply(config, fleet(operatorSerial, 1));
  };
  operator.clients.axiosProv.defaults.adapter = async (config) => {
    assert.equal(config.headers.Authorization, 'Bearer operator-token');
    return reply(config, { serialNumbers: [operatorSerial] });
  };
  await operator.render();
  await operator.until(() => operator.exportButton()?.disabled === false);
  await operator.search('534');
  await operator.until(() => operator.suggestions().includes(operatorSerial));
  await operator.until(() => operator.queryClient.getQueryData(fleetKey)?.totalCount === 1);
  await operator.act(async () => {
    delayedFleet.resolve();
    delayedSearch.resolve();
  });

  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  let csv;
  URL.createObjectURL = (blob) => { csv = blob; return 'blob:csv-test'; };
  URL.revokeObjectURL = () => {};
  operator.window.HTMLAnchorElement.prototype.click = () => {};
  try {
    operator.exportButton().click();
    assert.match(await csv.text(), new RegExp(operatorSerial));
    assert.doesNotMatch(await csv.text(), new RegExp(rootSerial));
  } finally {
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
  }
  assert.deepEqual(operator.suggestions(), [operatorSerial]);
  assert.doesNotMatch(operator.window.document.body.textContent, /99 Devices|53494d000001/);
  assert.equal(operator.queryClient.getQueryData(fleetKey).totalCount, 1);
  await t.test('firmware and command denials leave authorized fleet browsing available', async (testContext) => {
    await verifyAuxiliaryDenials(testContext, operator);
  });
  await t.test('ordinary search errors stay local and an active fleet denial clears protected data', async () => {
    await verifyActiveDenial(operator);
  });
});

async function verifyActiveDenial(app) {
  let fleetStatus = 200;
  let searchStatus = 200;
  let fleetDenials = 0;
  const pendingSearch = deferred();
  let pendingSignal;
  let fleetRevalidation;
  app.clients.axiosMdu.defaults.adapter = async (config) => {
    if (fleetStatus === 403) fleetDenials++;
    if (fleetRevalidation) await fleetRevalidation.promise;
    return reply(config, fleetStatus === 200 ? fleet(operatorSerial, 10) : { ErrorDescription: 'Fleet access denied' }, fleetStatus);
  };
  app.clients.axiosProv.defaults.adapter = async (config) => {
    if (config.params?.search === '535') {
      pendingSignal = config.signal;
      await pendingSearch.promise;
    }
    return reply(config, searchStatus === 200 ? { serialNumbers: [operatorSerial] } : { ErrorDescription: 'Search unavailable' }, searchStatus);
  };
  await app.act(async () => { await app.queryClient.refetchQueries({ queryKey: fleetKey }); });
  await app.until(() => app.exportButton()?.disabled === false);
  await app.search('53');
  await app.until(() => app.suggestions().includes(operatorSerial));
  searchStatus = 500;
  await app.search('5340');
  await app.until(() => app.window.document.body.textContent.includes('Search unavailable'));
  assert.deepEqual(app.suggestions(), []);
  assert.equal(app.queryClient.getQueryData(fleetKey).totalCount, 10);
  assert.equal(app.exportButton().disabled, false);
  assert.equal(app.reloads(), 0);

  searchStatus = 200;
  await app.search('5349');
  await app.until(() => app.suggestions().includes(operatorSerial));
  fleetStatus = 403;
  await app.act(async () => { await app.queryClient.refetchQueries({ queryKey: fleetKey }); });
  await app.until(() => app.exportButton()?.disabled === true);
  assert.equal(app.queryClient.getQueryData(fleetKey), undefined);
  assert.deepEqual(app.suggestions(), []);
  assert.doesNotMatch(app.window.document.body.textContent, /10 Devices|53494d000002/);
  assert.equal(fleetDenials, 1);

  fleetStatus = 200;
  const retry = [...app.window.document.querySelectorAll('button')].find((button) => button.textContent === 'Retry');
  assert.ok(retry);
  await app.act(async () => retry.click());
  await app.until(() => app.exportButton()?.disabled === false);
  await app.search('535');
  await app.until(() => pendingSignal !== undefined);
  searchStatus = 403;
  fleetRevalidation = deferred();
  await app.act(async () => {
    await assert.rejects(app.queryClient.fetchQuery({
      queryKey: ['inventory-denial-test'],
      queryFn: () => app.clients.axiosProv.get('inventory/denied'),
    }));
  });
  assert.equal(pendingSignal.aborted, true);
  searchStatus = 200;
  await app.act(async () => pendingSearch.resolve());
  assert.deepEqual(app.suggestions(), []);
  assert.equal(app.exportButton().disabled, true);
  await app.act(async () => fleetRevalidation.resolve());
  await app.until(() => app.exportButton()?.disabled === false);
  assert.equal(app.useAuthStore.getState().isAuthenticated, true);
  assert.equal(app.reloads(), 0);
}


async function verifyAuxiliaryDenials(t, app) {
  const firmwareKey = ['fms', 'firmware-age', 'fleet', [operatorSerial]];
  let firmwareRequests = 0;
  let fleetRequests = 0;
  let rebootRequests = 0;
  let applyRequests = 0;
  let denyFirmware = false;
  const reboot = deferred();
  app.clients.axiosFms.defaults.baseURL = 'http://fms.test/api/v1';
  app.clients.axiosFms.defaults.adapter = async (config) => {
    assert.equal(config.url, 'firmwareAge');
    firmwareRequests++;
    return denyFirmware ? reply(config, { ErrorDescription: 'Firmware access denied' }, 403) :
      reply(config, { ages: [] });
  };
  app.clients.axiosMdu.defaults.adapter = async (config) => {
    if (config.url === `devices/${operatorSerial}/reboot`) {
      rebootRequests++;
      await reboot.promise;
      return reply(config, { ErrorDescription: 'Reboot permission denied' }, 403);
    }
    if (config.url === `devices/${operatorSerial}/configuration/apply-provisioned`) {
      applyRequests++;
      return reply(config, { ErrorDescription: 'Configuration apply permission denied' }, 403);
    }
    assert.equal(config.url, 'devices');
    fleetRequests++;
    return reply(config, fleet(operatorSerial, 1));
  };

  await app.hide();
  await app.render();
  await app.until(() => app.queryClient.getQueryState(firmwareKey)?.status === 'success');
  denyFirmware = true;
  const requestsBeforeDenial = fleetRequests;
  await app.act(async () => { await app.queryClient.refetchQueries({ queryKey: firmwareKey }); });
  assert.equal(app.queryClient.getQueryState(firmwareKey)?.status, 'error');
  const firmwareQuery = app.queryClient.getQueryCache().find({ queryKey: firmwareKey });
  assert.ok(firmwareQuery);
  assert.equal(firmwareQuery.isDisabled(), true);
  assert.equal(app.queryClient.getQueryData(firmwareKey), undefined);
  assert.equal(fleetRequests, requestsBeforeDenial);
  assert.equal(app.exportButton().disabled, false);

  for (let i = 0; i < 2; i++) {
    await app.act(async () => { await app.queryClient.refetchQueries({ queryKey: fleetKey }); });
  }
  await app.hide();
  await app.render();
  assert.equal(firmwareQuery.isDisabled(), true);
  assert.equal(firmwareRequests, 2);
  assert.equal(fleetRequests, requestsBeforeDenial + 2);
  assert.equal(app.queryClient.getQueryData(fleetKey).totalCount, 1);

  const toast = t.mock.method(app.toaster, 'create', () => {});
  await app.act(async () => app.window.document.querySelector('[aria-label="Reboot device"]').click());
  await app.until(() => rebootRequests === 1);
  assert.equal(app.exportButton().disabled, false);
  await app.act(async () => reboot.resolve());
  await app.until(() => toast.mock.calls.some(({ arguments: [message] }) =>
    message.title === 'Reboot Failed' && /Reboot permission denied/.test(message.description)));
  assert.equal(rebootRequests, 1);
  assert.equal(fleetRequests, requestsBeforeDenial + 2);
  assert.equal(app.exportButton().disabled, false);

  await app.act(async () => { await app.queryClient.refetchQueries({ queryKey: fleetKey }); });
  assert.equal(fleetRequests, requestsBeforeDenial + 3);
  assert.equal(app.queryClient.getQueryData(fleetKey).totalCount, 1);
  assert.equal(app.exportButton().disabled, false);

  await app.act(async () => app.window.document.querySelector('[aria-label="Apply provisioned configuration"]').click());
  await app.until(() => toast.mock.calls.some(({ arguments: [message] }) =>
    message.title === 'Configuration Apply Failed' && /Configuration apply permission denied/.test(message.description)));
  assert.equal(applyRequests, 1);
  assert.equal(fleetRequests, requestsBeforeDenial + 3);
  assert.equal(app.queryClient.getQueryData(fleetKey).totalCount, 1);
  assert.equal(app.exportButton().disabled, false);
}
