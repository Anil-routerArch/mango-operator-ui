import type { CreateInventoryDevicePayload } from '@/api/devices';
import { normalizeSerial } from '@/api/serial';
import type { PropertyTreeNode } from '@/api/properties';
import type { ConfigurationSectionsState } from '@/pages/Configuration/components/ConfigurationSectionsCard/types';
import { compileStateToModularConfigurationElements } from '@/pages/Configuration/components/ConfigurationSectionsCard/utils';
import type { DeviceRules } from '@/types/device';

export const serialPattern = '([0-9A-Fa-f]{12}|([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}|([0-9A-Fa-f]{2}-){5}[0-9A-Fa-f]{2})';
const validSerial = new RegExp(`^${serialPattern}$`);
type Parent = Pick<PropertyTreeNode, 'type' | 'id'>;

interface ValidatedDevice {
  serialNumber: string;
  name: string;
  deviceGroup: string;
  deviceType: string;
  parent?: Parent;
}

export function validateDeviceCreation({
  serial, name, deviceGroup, deviceType, groups, modelsByGroup, parent, parentSelection, isRoot, canConfigure,
}: {
  serial: string;
  name: string;
  deviceGroup: string;
  deviceType: string;
  groups: readonly string[];
  modelsByGroup: Record<string, readonly string[]>;
  parent?: Parent;
  parentSelection?: Parent;
  isRoot: boolean;
  canConfigure: boolean;
}): ValidatedDevice | undefined {
  const trimmedName = name.trim();
  const parentValid = parentSelection
    ? parent?.id === parentSelection.id && parent.type === parentSelection.type
    : isRoot && !parent;
  if (!validSerial.test(serial) || serial !== serial.trim() || !trimmedName ||
      !groups.includes(deviceGroup) || !modelsByGroup[deviceGroup]?.includes(deviceType) ||
      !parentValid || !canConfigure) return undefined;

  return { serialNumber: normalizeSerial(serial), name: trimmedName, deviceGroup, deviceType, parent };
}

export function buildInventoryPayload(
  { serialNumber, name, deviceGroup, deviceType, parent }: ValidatedDevice,
  { devClass, description, note, rules, ignoreOverrides, configuration }: {
    devClass: string;
    description: string;
    note: string;
    rules: DeviceRules;
    ignoreOverrides: boolean;
    configuration?: { rules: DeviceRules; sections?: ConfigurationSectionsState };
  },
): CreateInventoryDevicePayload {
  return {
    serialNumber, name, deviceGroup, deviceType, devClass,
    ...(parent?.type === 'property' && { entity: parent.id }),
    ...(parent?.type === 'venue' && { venue: parent.id }),
    description: description.trim() || undefined,
    notes: note.trim() ? [{ note: note.trim() }] : undefined,
    deviceRules: rules,
    doNotAllowOverrides: ignoreOverrides,
    createObjects: configuration ? {
      objects: [{ configuration: {
        name: `device:${serialNumber}`,
        deviceGroup,
        deviceTypes: [deviceType],
        deviceRules: configuration.rules,
        configuration: configuration.sections ? compileStateToModularConfigurationElements(configuration.sections) : [],
      } }],
    } : undefined,
  };
}
