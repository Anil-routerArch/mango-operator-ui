import assert from 'node:assert/strict';
import test from 'node:test';
import { createSourceLoader } from './load-api-module.mjs';

const load = createSourceLoader();
const { validateDeviceCreation, buildInventoryPayload } = load('pages/Devices/components/DeviceFleetTable/deviceCreation');
const { getInitialSectionsState } = load('pages/Configuration/components/ConfigurationSectionsCard/utils');

const draft = {
  serial: 'AA:BB:CC:DD:EE:FF', name: ' Lobby ', deviceGroup: 'ap', deviceType: 'model',
  groups: ['ap', 'switch'], modelsByGroup: { ap: ['model'], switch: ['switch-model'] }, isRoot: true, canConfigure: true,
};
const fields = {
  devClass: 'any', description: ' Floor 2 ', note: ' Install ', ignoreOverrides: true,
  rules: { firmwareUpgrade: 'inherit' },
};
const expected = {
  serialNumber: 'aabbccddeeff', name: 'Lobby', deviceGroup: 'ap', deviceType: 'model',
  devClass: 'any', description: 'Floor 2', notes: [{ note: 'Install' }],
  deviceRules: fields.rules, doNotAllowOverrides: true, createObjects: undefined,
};

test('device validation normalizes supported serials and rejects invalid drafts', () => {
  for (const serial of ['AABBCCDDEEFF', draft.serial, 'AA-BB-CC-DD-EE-FF']) {
    assert.equal(validateDeviceCreation({ ...draft, serial })?.serialNumber, expected.serialNumber);
  }
  for (const invalid of [
    { serial: 'abc' }, { serial: 'AA:BB-CC:DD:EE:FF' }, { name: ' ' },
    { deviceGroup: 'switch' }, { deviceType: 'removed' }, { canConfigure: false },
    { isRoot: false }, { parentSelection: { id: 'removed', type: 'venue' } },
  ]) assert.equal(validateDeviceCreation({ ...draft, ...invalid }), undefined);
});

test('inventory payload preserves explicit placement and separate inline configuration rules', () => {
  assert.deepEqual(buildInventoryPayload(validateDeviceCreation(draft), fields), expected);
  for (const [type, field] of [['property', 'entity'], ['venue', 'venue']]) {
    const parent = { id: 'site', type };
    const device = validateDeviceCreation({ ...draft, isRoot: false, parentSelection: parent, parent });
    assert.deepEqual(buildInventoryPayload(device, fields), { ...expected, [field]: 'site' });
  }
  const sections = getInitialSectionsState();
  sections.activeSections = ['globals'];
  const rules = { firmwareUpgrade: 'no' };
  const payload = buildInventoryPayload(validateDeviceCreation(draft), {
    ...fields, configuration: { rules, sections },
  });
  const [object] = payload.createObjects.objects;
  assert.deepEqual(object.configuration, {
    name: 'device:aabbccddeeff', deviceGroup: 'ap', deviceTypes: ['model'], deviceRules: rules,
    configuration: load('pages/Configuration/components/ConfigurationSectionsCard/utils')
      .compileStateToModularConfigurationElements(sections),
  });
  assert.equal(object.configuration.configuration.length, 1);
  assert.deepEqual({ ...payload, createObjects: undefined }, expected);
});
