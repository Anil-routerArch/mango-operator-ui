import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createSourceLoader } from './load-api-module.mjs';

const require = createRequire(import.meta.url);
const { QueryClient, QueryClientProvider } = require('@tanstack/react-query');
const serialNumber = '7c273c921dcd';
const configId = 'existing-config';
const inventoryId = 'inventory-tag';
const inventoryPath = `inventory/${serialNumber}`;
const configPath = `configuration/${configId}`;
const configuration = [{ name: 'Unit', weight: 10, configuration: { unit: { name: 'AP' } } }];

function setup({ config, attachedId = config?.id ?? '', liveConfig = config, scopes = {}, writeError } = {}) {
  const writes = [];
  const notifications = [];
  const tag = {
    id: inventoryId,
    name: 'AP',
    serialNumber,
    platform: 'AP',
    deviceType: 'example-ap',
    entity: 'entity-id',
    deviceConfiguration: attachedId,
  };
  const axiosProv = {
    async get(path) {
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
      return { data: path === inventoryPath ? { ...tag, deviceConfiguration: 'new-config' } : config };
    },
  };

  let clickSave;
  const load = createSourceLoader({
    moduleOverrides: {
      './client': { axiosProv },
      '@/api/protectedQueryPolicy': { protectedEnabled: (enabled) => enabled, protectedRetry: () => false },
      '@/components/ui/toaster': { toaster: { create: (notification) => notifications.push(notification) } },
      '@/components/icons/Icon': { Icon: () => null },
      '@/pages/Configuration/components/ConfigurationSectionsCard': { ConfigurationSectionsCard: () => null },
      '../../../common/RrmEditorField': { RrmEditorField: () => null },
      '@chakra-ui/react': {
        Box: ({ children }) => children,
        Flex: ({ children }) => children,
        Text: ({ children }) => children,
        VStack: ({ children }) => children,
        Spinner: () => null,
        Button: ({ children, onClick }) => {
          if (Array.isArray(children) && children.includes('Save Configuration')) clickSave = onClick;
          return children;
        },
      },
      '@/theme': { themeColors: { text: {}, brand: {}, panel: {} } },
    },
  });
  const { DeviceSpecificConfigSubTab } = load(
    'pages/Devices/components/DeviceWorkspace/tabs/ConfigurationTab/DeviceSpecificConfigSubTab',
  );
  const queryClient = new QueryClient();
  if (config) queryClient.setQueryData(['modular-configuration-device', config.id], config);
  renderToStaticMarkup(h(QueryClientProvider, { client: queryClient }, h(DeviceSpecificConfigSubTab, {
    device: { ...tag, configId: config?.id, provTag: { ...tag, deviceConfiguration: config?.id ?? '' } },
  })));
  assert.equal(typeof clickSave, 'function');
  return { writes, notifications, save: clickSave };
}

const exclusive = { id: configId, modified: 10, inUse: [`inv:${inventoryId}`], configuration };

test('saving an exclusive attached config updates its existing ID', async () => {
  const { writes, notifications, save } = setup({
    config: { ...exclusive, entity: 'entity-id', deviceRules: { firmwareUpgrade: 'yes' } },
    scopes: { 'entity/entity-id': { configurations: [] } },
  });
  await save();
  assert.deepEqual(writes, [[configPath, { deviceGroup: 'ap', configuration }]]);
  assert.equal(notifications.at(-1).type, 'success');
});

test('first save creates and attaches a config in one inventory update', async () => {
  const { writes, notifications, save } = setup();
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
    const { writes, notifications, save } = setup({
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
  const { writes, notifications, save } = setup({ config: exclusive, attachedId: 'replaced-config' });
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
    const { writes, notifications, save } = setup({ config: exclusive, liveConfig });
    await save();
    assert.deepEqual(writes, []);
    assert.match(notifications.at(-1).description, message);
  });
}

test('inline creation failure reports an error without issuing another write', async () => {
  const { writes, notifications, save } = setup({ writeError: new Error('Inline configuration rejected') });
  await save();
  assert.equal(writes.length, 1);
  assert.equal(notifications.at(-1).type, 'error');
});
