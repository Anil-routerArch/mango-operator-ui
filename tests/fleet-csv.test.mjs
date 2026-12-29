import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Window } from 'happy-dom';
import { createServer } from 'vite';

test('fleet CSV waits for the selected page and exports its rows and page number', async (t) => {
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
  const root = createRoot(window.document.body.appendChild(window.document.createElement('div')));
  t.after(async () => {
    await act(async () => root.unmount());
    await server.close();
    await window.happyDOM.close();
  });

  const { MemoryRouter } = await import('react-router-dom');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const queryClient = new QueryClient();
  t.after(() => queryClient.clear());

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

  await act(async () => root.render(h(ChakraProvider, { value: theme },
    h(QueryClientProvider, { client: queryClient }, h(MemoryRouter, {}, h(DeviceFleetTable))))));
  const exportButton = () => window.document.querySelector('[aria-label="Export devices table"]');
  const until = async (predicate) => {
    for (let i = 0; i < 50 && !predicate(); i++) await act(async () => { await delay(10); });
    assert.ok(predicate());
  };

  await until(() => exportButton()?.disabled === false);
  await act(async () => window.document.querySelector('[title="Next page"]').click());
  await until(() => exportButton().disabled);
  assert.match(window.document.body.textContent, /53494d000001/);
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
