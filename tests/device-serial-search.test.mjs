import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Window } from 'happy-dom';
import { createServer } from 'vite';

test('serial finder debounces authorized OWPROV suggestions and opens the selected serial', async (t) => {
  const window = new Window({ url: 'http://localhost/' });
  window._env_ = { VITE_UCENTRALPROV_URL: 'http://owprov.test' };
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
  const { axiosProv, setApiToken } = await server.ssrLoadModule('/src/api/client.ts');
  const { DeviceSerialSearch } = await server.ssrLoadModule(
    '/src/pages/Devices/components/DeviceFleetTable/DeviceSerialSearch.tsx',
  );
  const root = createRoot(window.document.body.appendChild(window.document.createElement('div')));
  t.after(async () => {
    await act(async () => root.unmount());
    await server.close();
    await window.happyDOM.close();
  });

  const selected = [];
  const requests = [];
  setApiToken('operator-token');
  axiosProv.defaults.adapter = async (config) => {
    requests.push({ url: config.url, search: config.params.search, token: config.headers.Authorization });
    return { data: { serialNumbers: ['53494d0002f0'] }, status: 200, headers: {}, config };
  };
  await act(async () => root.render(h(ChakraProvider, { value: theme },
    h(DeviceSerialSearch, { onSelect: (serial) => selected.push(serial) }))));
  const input = window.document.querySelector('[aria-label="Search device serial numbers"]');
  await act(async () => input.focus());
  const type = async (value) => act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });

  await type('5');
  await act(async () => { await delay(320); });
  assert.deepEqual(requests, []);
  await type('53');
  await type('5349');
  assert.deepEqual(requests, []);
  await act(async () => { await delay(330); });
  assert.deepEqual(requests, [{ url: 'serialNumberSearch', search: '5349', token: 'Bearer operator-token' }]);

  const option = window.document.querySelector('[role="option"]');
  assert.equal(option?.textContent, '53494d0002f0');
  await act(async () => option.click());
  assert.deepEqual(selected, ['53494d0002f0']);
});
