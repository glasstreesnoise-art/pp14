import type { MachineId } from './Machine';
import type {
  EqualizerHardwareConfig,
  EqualizerTopology,
  PreampHardwareConfig,
} from './MachineHardwareConfig';
import { defaultMachineRegistry } from './MachineRegistry';

export interface HardwarePreampModuleDescriptor {
  readonly modelId: MachineId;
  readonly shortName: string;
  readonly displayName: string;
  readonly releaseYear: number;
  readonly summary: string;
  readonly config: PreampHardwareConfig;
}

export interface HardwareEqualizerModuleDescriptor {
  readonly modelId: MachineId;
  readonly shortName: string;
  readonly displayName: string;
  readonly releaseYear: number;
  readonly topology: EqualizerTopology;
  readonly summary: string;
  readonly config: EqualizerHardwareConfig;
}

function summarizePreamp(config: PreampHardwareConfig): string {
  const trim = config.trimRangeDb.value;
  const maxV = config.maxInputVolts.value;
  const hasOl = config.hasOverloadLed !== false;
  const ol = config.overloadLedAboveNominalDb.value;
  const isDiscrete = config.topology === 'discrete-jfet-class-a';
  const topoLabel = isDiscrete ? 'Clase A JFET/BJT' : 'Dif. JFET/NJM072D';
  return hasOl
    ? `Trim ${trim} dB · Máx ${maxV} V · OL +${ol} dB · ${topoLabel}`
    : `Trim ${trim} dB · Máx ${maxV} V · Sin OL LED · ${topoLabel}`;
}

function summarizeEqualizer(config: EqualizerHardwareConfig): string {
  if (config.topology === 'two-band-shelving') {
    const lowHz = config.lowShelfCornerHz?.value ?? config.lowMidMinHz.value;
    const highKhz = Math.round((config.highShelfCornerHz?.value ?? config.midHighMaxHz.value) / 1000);
    return `Baxandall acoplado ${lowHz}Hz/${highKhz}kHz ±${config.gainRangeDb.value} dB`;
  }
  return `Puente Wien ${config.lowMidMinHz.value}–${config.midHighMaxHz.value / 1000}kHz ±${config.gainRangeDb.value} dB`;
}

/**
 * Lists original Portastudio preamp hardware modules in ascending historical release order.
 * Strictly separate from the Universal Effects Catalog.
 */
export function listPreampHardwareModules(): HardwarePreampModuleDescriptor[] {
  return defaultMachineRegistry.listDspImplemented().map((entry) => {
    const hw = entry.hardwareConfig!;
    return {
      modelId: entry.machineId,
      shortName: hw.identity.shortName,
      displayName: hw.identity.displayName,
      releaseYear: entry.releaseYear,
      summary: summarizePreamp(hw.preamp),
      config: hw.preamp,
    };
  });
}

/**
 * Lists original Portastudio equalizer hardware modules in ascending historical release order.
 * Strictly separate from the Universal Effects Catalog.
 */
export function listEqualizerHardwareModules(): HardwareEqualizerModuleDescriptor[] {
  return defaultMachineRegistry.listDspImplemented().map((entry) => {
    const hw = entry.hardwareConfig!;
    return {
      modelId: entry.machineId,
      shortName: hw.identity.shortName,
      displayName: hw.identity.displayName,
      releaseYear: entry.releaseYear,
      topology: hw.equalizer.topology ?? 'two-band-parametric',
      summary: summarizeEqualizer(hw.equalizer),
      config: hw.equalizer,
    };
  });
}

export function resolvePreampModuleConfig(
  modelId?: MachineId | null,
  fallbackConfig?: PreampHardwareConfig
): { modelId: MachineId; shortName: string; releaseYear: number; config: PreampHardwareConfig } {
  const entry = modelId ? defaultMachineRegistry.getEntry(modelId) : undefined;
  if (entry?.hardwareConfig && entry.implementationStatus === 'full-dsp') {
    return {
      modelId: entry.machineId,
      shortName: entry.hardwareConfig.identity.shortName,
      releaseYear: entry.releaseYear,
      config: entry.hardwareConfig.preamp,
    };
  }
  const fallback = defaultMachineRegistry.resolveHardwareConfig(null);
  return {
    modelId: fallback.resolvedMachineId,
    shortName: fallback.hardwareConfig.identity.shortName,
    releaseYear: fallback.hardwareConfig.identity.releaseYear,
    config: fallbackConfig ?? fallback.hardwareConfig.preamp,
  };
}

export function resolveEqualizerModuleConfig(
  modelId?: MachineId | null,
  fallbackConfig?: EqualizerHardwareConfig
): { modelId: MachineId; shortName: string; releaseYear: number; config: EqualizerHardwareConfig } {
  const entry = modelId ? defaultMachineRegistry.getEntry(modelId) : undefined;
  if (entry?.hardwareConfig && entry.implementationStatus === 'full-dsp') {
    return {
      modelId: entry.machineId,
      shortName: entry.hardwareConfig.identity.shortName,
      releaseYear: entry.releaseYear,
      config: entry.hardwareConfig.equalizer,
    };
  }
  const fallback = defaultMachineRegistry.resolveHardwareConfig(null);
  return {
    modelId: fallback.resolvedMachineId,
    shortName: fallback.hardwareConfig.identity.shortName,
    releaseYear: fallback.hardwareConfig.identity.releaseYear,
    config: fallbackConfig ?? fallback.hardwareConfig.equalizer,
  };
}
