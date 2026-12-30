import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Window } from 'happy-dom';
import { createServer } from 'vite';

const window = new Window({ url: 'http://localhost/' });
window._env_ = { VITE_MANGO_MDU_URL: 'http://mdu.test' };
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

const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  server: { middlewareMode: true, ws: false },
});
const { act, createElement: h } = await import('react');
const { createRoot } = await import('react-dom/client');
const { ChakraProvider } = await import('@chakra-ui/react');
const { default: theme } = await server.ssrLoadModule('/src/theme/index.ts');
const { axiosMdu } = await server.ssrLoadModule('/src/api/client.ts');
const { DeviceFleetTable } = await server.ssrLoadModule(
  '/src/pages/Devices/components/DeviceFleetTable/DeviceFleetTable.tsx',
);
const { MemoryRouter } = await import('react-router-dom');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
after(async () => {
  await server.close();
  await window.happyDOM.close();
});

async function setupFleetTable(t) {
  const host = window.document.body.appendChild(window.document.createElement('div'));
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => queryClient.clear());

  const { useDevicesUiStore } = await server.ssrLoadModule('/src/stores/devicesUiStore.ts');
  useDevicesUiStore.getState().setStatusFilter('all');
  const render = async () => act(async () => root.render(h(ChakraProvider, { value: theme },
    h(QueryClientProvider, { client: queryClient }, h(MemoryRouter, {}, h(DeviceFleetTable))))));
  const exportButton = () => window.document.querySelector('[aria-label="Export devices table"]');
  const until = async (predicate) => {
    for (let i = 0; i < 50 && !predicate(); i++) await act(async () => { await delay(10); });
    assert.ok(predicate());
  };

  return { window, axiosMdu, act, useDevicesUiStore, queryClient, render, exportButton, until };
}

test('fleet CSV waits for the selected page and exports its rows and page number', async (t) => {
  const { window, axiosMdu, act, useDevicesUiStore, render, exportButton, until } = await setupFleetTable(t);
  let finishPage;
  const pageResponse = new Promise((resolve) => { finishPage = resolve; });
  const serials = ['53494d000001', '53494d000002'];
  axiosMdu.defaults.adapter = async (config) => {
    const { pageIndex, pageSize } = config.params;
    if (pageIndex === 1) await pageResponse;
    const device = { serialNumber: serials[pageIndex], name: serials[pageIndex], model: 'AP', connected: true };
    return { data: { devices: [device], pageIndex, pageSize, totalCount: 2, totalPages: 2 },
      status: 200, headers: {}, config };
  };
  const downloads = [];
  let exportedBlob;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => { exportedBlob = blob; return 'blob:csv-test'; };
  URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
  t.after(() => {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  await render();
  await until(() => exportButton()?.disabled === false);
  await act(async () => window.document.querySelector('[title="Next page"]').click());
  await until(() => exportButton().disabled);
  assert.equal(useDevicesUiStore.getState().pageIndex, 1);
  assert.doesNotMatch(window.document.body.textContent, /53494d000001/);
  await act(async () => exportButton().click());
  assert.deepEqual(downloads, []);

  await act(async () => finishPage());
  await until(() => exportButton().disabled === false && window.document.body.textContent.includes(serials[1]));
  await act(async () => exportButton().click());
  assert.equal(downloads.length, 1);
  assert.match(downloads[0], /^mango_devices_page_2_/);
  assert.match(await exportedBlob.text(), /53494d000002/);
  assert.doesNotMatch(await exportedBlob.text(), /53494d000001/);
});

for (const { initial, remaining } of [
  { initial: 21, remaining: 19 },
  { initial: 21, remaining: 0 },
  { initial: 41, remaining: 12 },
  { initial: 21, remaining: 20 },
]) {
  test(`fleet corrects its page when the total drops from ${initial} to ${remaining}`, async (t) => {
    const { window, axiosMdu, act, useDevicesUiStore, queryClient, render, exportButton, until } = await setupFleetTable(t);
    const initialPage = Math.ceil(initial / 10) - 1;
    const correctedPage = Math.max(0, Math.ceil(remaining / 10) - 1);
    useDevicesUiStore.getState().setStatusFilter('online');
    useDevicesUiStore.getState().setPageIndex(initialPage);

    let total = initial;
    let fail = false;
    let finishPage;
    const delayedPage = new Promise((resolve) => { finishPage = resolve; });
    const requests = [];
    axiosMdu.defaults.adapter = async (config) => {
      const { pageIndex, pageSize } = config.params;
      requests.push(pageIndex);
      if (fail) throw new Error('temporary fleet error');
      if (pageIndex === correctedPage) await delayedPage;
      const devices = Array.from({ length: Math.max(0, Math.min(pageSize, total - pageIndex * pageSize)) }, (_, i) => ({
        serialNumber: `fleet-${pageIndex}-${i}`, model: 'AP', connected: true,
      }));
      return { data: { devices, pageIndex, pageSize, totalCount: total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
        status: 200, headers: {}, config };
    };
    await render();
    await until(() => exportButton()?.disabled === false);

    const refresh = () => queryClient.invalidateQueries({ queryKey: ['paginated-fleet-devices'] });
    fail = true;
    await act(async () => { await refresh(); });
    await until(() => window.document.body.textContent.includes('Failed to load fleet devices'));
    assert.equal(useDevicesUiStore.getState().pageIndex, initialPage);
    assert.equal(exportButton().disabled, true);

    fail = false;
    total = remaining;
    await act(async () => { await refresh(); });
    await until(() => requests.at(-1) === correctedPage);
    assert.equal(exportButton().disabled, true);
    assert.equal(useDevicesUiStore.getState().pageIndex, correctedPage);

    await act(async () => finishPage());
    const rows = Math.max(0, remaining - correctedPage * 10);
    await until(() => queryClient.getQueryState(['paginated-fleet-devices', correctedPage, 10, false, 'online'])?.status === 'success' &&
      (rows ? !exportButton().disabled : window.document.body.textContent.includes('No devices match')));
    if (rows) assert.match(window.document.body.textContent, new RegExp(`${remaining} Devices`));
    assert.equal((window.document.body.textContent.match(new RegExp(`fleet-${correctedPage}-\\d+`, 'g')) ?? []).length, rows);
    assert.equal(exportButton().disabled, rows === 0);
    assert.deepEqual(requests, [initialPage, initialPage, initialPage, initialPage, correctedPage]);
  });
}
