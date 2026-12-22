import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { AxiosError } from 'axios';
import { Window } from 'happy-dom';
import { build } from 'vite';

const rootDir = path.resolve(import.meta.dirname, '..');
const buildDir = await mkdtemp(path.join(rootDir, 'node_modules', '.device-resource-ui-test-'));
const window = new Window({ url: 'http://localhost/' });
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
process.env.NODE_ENV = 'test';

after(async () => {
  await window.happyDOM.close();
  await rm(buildDir, { recursive: true, force: true });
});

const { output } = await build({
  root: rootDir,
  mode: 'test',
  logLevel: 'error',
  build: { ssr: path.join(import.meta.dirname, 'fixtures', 'device-resources-test-entry.ts'), write: false },
});
const entry = output.find((chunk) => chunk.type === 'chunk' && chunk.isEntry);
const bundlePath = path.join(buildDir, entry.fileName);
await writeFile(bundlePath, entry.code);
const { DeviceWorkspace, CreateDeviceDialog, PropertiesPage, axiosProv, axiosMdu, axiosFms, queryClient, system, setApiToken } =
  await import(pathToFileURL(bundlePath));
const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ChakraProvider } = await import('@chakra-ui/react');
const { QueryClientProvider } = await import('@tanstack/react-query');
const { MemoryRouter, Route, Routes } = await import('react-router-dom');

const serial = 'aabbccddeeff';
const deviceType = 'test-model';
const scopeTree = {
  nodes: [{ id: 'site', type: 'property', name: 'Site', children: [
    { id: 'floor', type: 'venue', name: 'Floor', children: [] },
  ] }],
};
const modelCatalog = {
  deviceClasses: ['ap'], deviceTypes: [deviceType], deviceTypesByClass: { ap: [deviceType] },
};
const button = (label) => [...window.document.querySelectorAll('button')]
  .find((element) => (element.getAttribute('aria-label') || element.textContent.trim()) === label);

async function until(assertion) {
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      return assertion();
    } catch (error) {
      if (attempt === 99) throw error;
      await act(async () => { await delay(10); });
    }
  }
}

async function mount(t, component, respond, route = '/') {
  const host = window.document.body.appendChild(window.document.createElement('div'));
  const root = createRoot(host);
  const defaults = queryClient.getDefaultOptions();
  const requests = [];
  const removed = new Set();
  const unsubscribe = queryClient.getQueryCache().subscribe(({ type, query }) => {
    if (type === 'removed') removed.add(query);
  });
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retryDelay: 0, gcTime: Infinity },
    mutations: { ...defaults.mutations, gcTime: Infinity },
  });
  const clients = { prov: axiosProv, mdu: axiosMdu, fms: axiosFms };
  const restore = Object.entries(clients).map(([service, client]) => {
    const previous = client.defaults.adapter;
    client.defaults.adapter = async (config) => {
      const request = { service, method: config.method, url: config.url, signal: config.signal,
        body: typeof config.data === 'string' ? JSON.parse(config.data) : config.data,
        authorization: config.headers.Authorization };
      requests.push(request);
      const { status = 200, data } = await respond(request);
      const response = { status, data, config, headers: {} };
      if (status >= 400) throw new AxiosError('Request rejected', AxiosError.ERR_BAD_REQUEST, config, null, response);
      return response;
    };
    return () => { client.defaults.adapter = previous; };
  });
  setApiToken('test-operator-token');
  t.after(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    queryClient.clear();
    unsubscribe();
    for (const query of removed) query.destroy();
    for (const reset of restore) reset();
    queryClient.setDefaultOptions(defaults);
    setApiToken(null);
  });
  await act(async () => {
    root.render(h(ChakraProvider, { value: system },
      h(QueryClientProvider, { client: queryClient },
        h(MemoryRouter, { initialEntries: [route] }, component))));
  });
  return { requests };
}

test('device workspace renders the backend denial without waiting for gateway telemetry', async (t) => {
  let cancelTelemetry;
  const { requests } = await mount(t, h(DeviceWorkspace, { serialNumber: serial }), ({ service, signal }) => {
    if (service === 'prov') {
      return { status: 403, data: { ErrorDescription: '7: Access denied.', ErrorDetails: 'Inventory scope is outside your assignment.' } };
    }
    return new Promise((resolve) => {
      cancelTelemetry = signal;
      signal.addEventListener('abort', () => resolve({ data: {} }), { once: true });
    });
  }, `/devices?serial=${serial}`);
  await until(() => {
    const alert = window.document.querySelector('[role=alert]');
    assert.match(alert?.textContent ?? '', /Inventory scope is outside your assignment/);
    assert.match(alert.textContent, /Access denied/);
  });
  assert.ok(cancelTelemetry?.aborted);
  assert.equal(requests.filter(({ service }) => service === 'prov').length, 1);
  await act(async () => { button('Back to Device Fleet').click(); });
});

for (const [scope, resource] of [['property', 'entity'], ['venue', 'venue']]) {
  test(`direct ${scope} links display the OWPROV denial without loading the scope workspace`, async (t) => {
    const { requests } = await mount(t, h(Routes, null,
      h(Route, { path: '/properties/:scopeType/:scopeId/:tab', element: h(PropertiesPage) }),
      h(Route, { path: '/properties', element: h('h1', null, 'Authorized properties') })),
      ({ service, url }) => {
        if (service === 'mdu' && url === 'properties/tree') return { data: scopeTree };
        assert.equal(url, `${resource}/outside?withExtendedInfo=true`);
        return { status: 403, data: { ErrorDescription: '7: Access denied.', ErrorDetails: 'The requested scope is not assigned.' } };
      }, `/properties/${scope}/outside/overview`);
    await until(() => assert.match(window.document.querySelector('[role=alert]')?.textContent ?? '', /scope is not assigned/));
    assert.equal(requests.filter(({ service }) => service === 'prov').length, 1);
    assert.equal(requests.some(({ service }) => service === 'mdu'), false);
    await act(async () => { button('All Properties').click(); });
    assert.match(window.document.body.textContent, /Authorized properties/);
  });
}

test('a denied property hierarchy renders its backend response without retrying the denial', async (t) => {
  const { requests } = await mount(t, h(Routes, null,
    h(Route, { path: '/properties/:scopeType/:scopeId/:tab', element: h(PropertiesPage) })),
    ({ service, url }) => {
      if (service === 'prov') return { data: { id: 'site', name: 'Site' } };
      assert.equal(url, 'properties/tree');
      return { status: 403, data: { message: 'The property hierarchy is no longer available to this account.' } };
    }, '/properties/property/site/overview');
  await until(() => assert.match(window.document.querySelector('[role=alert]')?.textContent ?? '', /hierarchy is no longer available/));
  await act(async () => { await delay(50); });
  assert.equal(requests.filter(({ url }) => url === 'properties/tree').length, 1);
});

async function enterText(label, value) {
  const field = [...window.document.querySelectorAll('label')].find((element) => element.textContent === label);
  const input = window.document.getElementById(field.htmlFor);
  assert.ok(input, `Expected input: ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

function formResponse(request, onCreate) {
  if (request.service === 'fms') return { data: modelCatalog };
  if (request.service === 'mdu') return { data: scopeTree };
  assert.equal(request.method, 'post');
  return onCreate(request);
}

test('ROOT can create unassigned inventory with configuration in one authenticated OWPROV request', async (t) => {
  let closed = false;
  const { requests } = await mount(t, h(CreateDeviceDialog, { isRoot: true, onClose: () => { closed = true; } }),
    (request) => formResponse(request, ({ body }) => ({ data: { ...body, deviceConfiguration: 'config-id' } })));
  await until(() => assert.ok(button('Create configuration for this device')));
  await enterText('Serial Number', 'AA:BB:CC:DD:EE:FF');
  await enterText('Name', 'Lobby AP');
  await act(async () => { button('Create configuration for this device').click(); });
  await act(async () => { button('Add Subsection').click(); });
  await act(async () => { button('Globals').click(); });
  const save = button('Save device');
  assert.equal(save.disabled, false);
  await act(async () => { window.document.getElementById(save.getAttribute('form')).requestSubmit(); });
  await until(() => assert.equal(closed, true));
  const [request] = requests.filter(({ method }) => method === 'post');
  assert.equal(requests.filter(({ method }) => method === 'post').length, 1);
  assert.equal(request.service, 'prov');
  assert.equal(request.url, `inventory/${serial}`);
  assert.equal(request.authorization, 'Bearer test-operator-token');
  assert.equal(request.body.entity, undefined);
  assert.equal(request.body.venue, undefined);
  assert.equal(request.body.deviceType, deviceType);
  const [{ configuration }] = request.body.createObjects.objects;
  assert.equal(configuration.name, `device:${serial}`);
  assert.deepEqual(configuration.deviceTypes, [deviceType]);
  assert.ok(configuration.configuration.some(({ name }) => name === 'Globals'));
});

test('restricted creation requires a visible parent and displays a backend write denial', async (t) => {
  const { requests } = await mount(t, h(CreateDeviceDialog, { isRoot: false, onClose: () => assert.fail('Closed on denial') }),
    (request) => formResponse(request, () => ({
      status: 403, data: { ErrorDescription: '7: Access denied.', ErrorDetails: 'Inventory creation is not granted in this venue.' },
    })));
  await until(() => assert.ok(window.document.querySelector('option[value="venue:floor"]')));
  await enterText('Serial Number', serial);
  await enterText('Name', 'Lobby AP');
  const save = button('Save device');
  assert.equal(save.disabled, true);
  assert.equal(requests.some(({ method }) => method === 'post'), false);
  const select = window.document.querySelector('option[value="venue:floor"]').closest('select');
  await act(async () => {
    select.value = 'venue:floor';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.equal(save.disabled, false);
  await act(async () => { window.document.getElementById(save.getAttribute('form')).requestSubmit(); });
  await until(() => assert.match(window.document.querySelector('[role=alert]')?.textContent ?? '', /Inventory creation is not granted/));
  const [request] = requests.filter(({ method }) => method === 'post');
  assert.equal(request.body.venue, 'floor');
  assert.equal(request.body.entity, undefined);
  assert.equal(request.body.createObjects, undefined);
});
