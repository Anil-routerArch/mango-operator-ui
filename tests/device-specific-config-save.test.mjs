import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Window } from 'happy-dom';
import { createSourceLoader } from './load-api-module.mjs';

const require = createRequire(import.meta.url);
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const serialNumber = '7c273c921dcd';
const configId = 'existing-config';
const inventoryId = 'inventory-tag';
const inventoryPath = `inventory/${serialNumber}`;
const configPath = `configuration/${configId}`;
const configuration = [{ name: 'Unit', weight: 10, configuration: { unit: { name: 'AP' } } }];

function setup({
  config, attachedId = config?.id ?? '', liveConfig = config, scopes = {}, writeError, onWrite,
} = {}) {
  const writes = [];
  const notifications = [];
  const reads = [];
  const tag = {
    id: inventoryId,
    name: 'AP',
    serialNumber,
    platform: 'AP',
    deviceType: 'example-ap',
    entity: 'entity-id',
    deviceConfiguration: attachedId,
    deviceRules: { rrm: 'inherit', firmwareUpgrade: 'no' },
  };
  const axiosProv = {
    async get(path) {
      reads.push(path);
      if (path === inventoryPath) return { data: tag };
      if (path === `${configPath}?withExtendedInfo=true`) {
        if (liveConfig instanceof Error) throw liveConfig;
        return { data: liveConfig };
      }
      assert.ok(Object.hasOwn(scopes, path), `Unexpected OWPROV read ${path}`);
      return { data: scopes[path] };
    },
    async put(path, payload) {
      writes.push([path, payload]);
      if (writeError) throw writeError;
      if (onWrite) return { data: onWrite(path, payload, tag, liveConfig) };
      return { data: path === inventoryPath ? { ...tag, deviceConfiguration: 'new-config' } : config };
    },
  };

  let clickSave;
  let retryRules;
  let editRrm;
  const load = createSourceLoader({
    moduleOverrides: {
      './client': { axiosProv },
      '@/api/protectedQueryPolicy': { protectedEnabled: (enabled) => enabled, protectedRetry: () => false },
      '@/components/ui/toaster': { toaster: { create: (notification) => notifications.push(notification) } },
      '@/components/icons/Icon': { Icon: () => null },
      '@/pages/Configuration/components/ConfigurationSectionsCard': { ConfigurationSectionsCard: () => null },
      '../../../common/RrmEditorField': { RrmEditorField: ({ onChange }) => { editRrm = onChange; return null; } },
      '@chakra-ui/react': {
        Box: ({ children }) => children,
        Flex: ({ children }) => children,
        Text: ({ children }) => children,
        VStack: ({ children }) => children,
        Spinner: () => null,
        Button: ({ children, onClick }) => {
          if (Array.isArray(children) && children.includes('Save Configuration')) clickSave = onClick;
          if (Array.isArray(children) && children.includes('Retry Device Rules')) retryRules = onClick;
          return children;
        },
      },
      '@/theme': { themeColors: { text: {}, brand: {}, panel: {} } },
    },
  });
  const { DeviceSpecificConfigSubTab } = load(
    'pages/Devices/components/DeviceWorkspace/tabs/ConfigurationTab/DeviceSpecificConfigSubTab',
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  if (config) queryClient.setQueryData(['modular-configuration-device', config.id], config);
  const view = h(QueryClientProvider, { client: queryClient }, h(DeviceSpecificConfigSubTab, {
    device: { ...tag, configId: config?.id, provTag: { ...tag, deviceConfiguration: config?.id ?? '' } },
  }));
  return {
    reads, writes, notifications, queryClient, view,
    save: () => clickSave(),
    retry: () => retryRules(),
    editRrm: (value) => editRrm(value),
  };
}

function render(options) {
  const editor = setup(options);
  renderToStaticMarkup(editor.view);
  return editor;
}

const exclusive = { id: configId, modified: 10, inUse: [`inv:${inventoryId}`], configuration };

test('saving an exclusive attached config updates its existing ID', async () => {
  const { writes, notifications, save } = render({
    config: { ...exclusive, entity: 'entity-id', deviceRules: { firmwareUpgrade: 'yes' } },
    scopes: { 'entity/entity-id': { configurations: [] } },
  });
  await save();
  assert.deepEqual(writes, [[configPath, { deviceGroup: 'ap', configuration }]]);
  assert.equal(notifications.at(-1).type, 'success');
});

test('first save creates and attaches a config in one inventory update', async () => {
  const { writes, notifications, save } = render();
  await save();
  assert.equal(writes.length, 1);
  const [[path, payload]] = writes;
  assert.equal(path, inventoryPath);
  assert.equal(payload.deviceConfiguration, undefined);
  assert.equal(payload.createObjects.objects[0].configuration.name, `device:${serialNumber}`);
  assert.equal(notifications.at(-1).type, 'success');
});

for (const [label, config, scopes] of [
  ['it is shared with another device', { ...exclusive, inUse: [...exclusive.inUse, 'inv:other-device'] }],
  ['it is inherited by the entity', { ...exclusive, entity: 'entity-id' }, { 'entity/entity-id': { configurations: [configId] } }],
  ['usage is unavailable', { ...exclusive, inUse: undefined }],
]) {
  test(`save creates a device-specific copy when ${label}`, async () => {
    const { writes, notifications, save } = render({
      config: { ...config, variables: ['variable-id'], deviceRules: { customVendorRule: 'keep' } },
      scopes,
    });
    await save();
    assert.equal(writes.length, 1);
    const [[path, payload]] = writes;
    assert.equal(path, inventoryPath);
    assert.equal(payload.deviceRules, undefined);
    assert.deepEqual(payload.createObjects.objects[0].configuration.configuration, configuration);
    assert.deepEqual(payload.createObjects.objects[0].configuration.variables, ['variable-id']);
    assert.equal(payload.createObjects.objects[0].configuration.deviceRules.customVendorRule, 'keep');
    assert.equal(notifications.at(-1).type, 'success');
  });
}

test('a changed inventory attachment is caught before saving', async () => {
  const { writes, notifications, save } = render({ config: exclusive, attachedId: 'replaced-config' });
  await save();
  assert.deepEqual(writes, []);
  assert.match(notifications.at(-1).description, /attached configuration changed/);
});

for (const [liveConfig, message] of [
  [{ ...exclusive, modified: 11 }, /configuration changed/],
  [{ ...exclusive, configuration: undefined }, /configuration blocks are unavailable/],
  [new Error('Configuration read failed'), /Configuration read failed/],
]) {
  test(`save performs no writes when the server reports ${message.source}`, async () => {
    const { writes, notifications, save } = render({ config: exclusive, liveConfig });
    await save();
    assert.deepEqual(writes, []);
    assert.match(notifications.at(-1).description, message);
  });
}

test('inline creation failure reports an error without issuing another write', async () => {
  const { writes, notifications, save } = render({ writeError: new Error('Inline configuration rejected') });
  await save();
  assert.equal(writes.length, 1);
  assert.equal(notifications.at(-1).type, 'error');
});

async function mountEditor(t, options) {
  const browser = new Window();
  const previousGlobals = new Map();
  for (const [key, value] of Object.entries({
    window: browser, document: browser.document, navigator: browser.navigator, IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previousGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }

  const { createRoot } = require('react-dom/client');
  const editor = setup(options);
  const host = browser.document.body.appendChild(browser.document.createElement('div'));
  const root = createRoot(host);
  t.after(async () => {
    await act(async () => { root.unmount(); });
    editor.queryClient.clear();
    await browser.happyDOM.close();
    for (const [key, descriptor] of previousGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  await act(async () => { root.render(editor.view); });
  await act(async () => { editor.editRrm('no'); });
  return editor;
}

test('an unconfirmed configuration update does not attempt the inventory rules write', async (t) => {
  const editor = await mountEditor(t, { config: exclusive, writeError: new Error('Configuration timed out') });
  await act(editor.save);
  assert.deepEqual(editor.writes.map(([path]) => path), [configPath]);
  assert.deepEqual(editor.notifications.at(-1), {
    title: 'Save Failed',
    description: 'Configuration timed out',
    type: 'error',
  });
});

for (const committedBeforeTimeout of [false, true]) {
  test(`inventory retry reconciles a timeout with committed=${committedBeforeTimeout}`, async (t) => {
    let inventoryWrites = 0;
    const editor = await mountEditor(t, {
      config: exclusive,
      liveConfig: { ...exclusive },
      onWrite(path, payload, tag, liveConfig) {
        if (path === configPath) {
          Object.assign(liveConfig, payload, { modified: liveConfig.modified + 1 });
          return liveConfig;
        }
        inventoryWrites += 1;
        if (inventoryWrites > 1 || committedBeforeTimeout) tag.deviceRules = payload.deviceRules;
        if (inventoryWrites === 1) {
          tag.deviceRules = { ...tag.deviceRules, firmwareUpgrade: 'yes' };
          throw new Error('Inventory timed out');
        }
        return tag;
      },
    });
    const overviewKey = ['single-device-overview', serialNumber];
    const initialConfigReadCount = editor.reads.filter((path) => path.startsWith(configPath)).length;
    editor.queryClient.setQueryData(overviewKey, {});
    await act(editor.save);

    assert.deepEqual(editor.writes.map(([path]) => path), [configPath, inventoryPath]);
    assert.equal(editor.notifications.at(-1).title, 'Configuration Partially Saved');
    assert.equal(editor.queryClient.getQueryState(overviewKey).isInvalidated, true);
    assert.ok(editor.reads.filter((path) => path.startsWith(configPath)).length >= initialConfigReadCount + 2);

    await act(editor.retry);
    assert.deepEqual(
      editor.writes.map(([path]) => path),
      committedBeforeTimeout ? [configPath, inventoryPath] : [configPath, inventoryPath, inventoryPath],
    );
    if (!committedBeforeTimeout) {
      assert.deepEqual(editor.writes.at(-1)[1].deviceRules, { rrm: 'no', firmwareUpgrade: 'yes' });
    }
    assert.equal(editor.notifications.at(-1).title, 'Device Inventory Rules Saved');
  });
}
