import { ImmutableSourceAssetMetadata, PROJECT_SAMPLE_RATE } from '../audio/AudioStandard';
import {
  ChannelInputSelect,
  ChannelMonitorSource,
  isExternalChannelInput,
  MachineId,
  MonitoringMode,
  RecordingMode,
} from '../machines/Machine';
import { DEFAULT_MACHINE_ID, isMachineDspImplemented, resolveMachineHardwareConfig } from '../machines/MachineRegistry';
import {
  createDefaultUniversalRoutingConfig,
  ensureThreeChannelInsertSlots,
} from '../routing/UniversalRoutingEngine';
import { UniversalRoutingGraphConfig } from '../routing/UniversalRoutingTypes';
import { createInitialTrackStates, TrackState } from './Track';

export type TransportStateName =
  | 'STOP'
  | 'PLAY'
  | 'RECORD'
  | 'RECORD_READY'
  | 'RECORD_PAUSE'
  | 'PAUSE'
  | 'FAST_FORWARD'
  | 'REWIND'
  | 'ZERO_RETURN'
  | 'STARTING'
  | 'DECELERATING'
  | 'BRAKING'
  | 'SETTLING';

export interface TransportSnapshot {
  state: TransportStateName;
  positionMeters: number;
  linearVelocityMetersPerSec: number;
  headEngagement: number; // 0..1 from DC control motor
  pitchFraction: number; // -0.15..+0.15
  zeroReferenceMeters: number;
}

export type { ChannelInputSelect, ChannelMonitorSource };
export { isExternalChannelInput };

export interface ChannelMixerState {
  id: 1 | 2 | 3 | 4;
  preampModelId?: MachineId; // Hardware PRE module (defaults to active machine)
  eqModelId?: MachineId; // Hardware EQ module (defaults to active machine)
  audioInputDeviceId?: string; // 'default', 'test-synth', or MediaDeviceInfo.deviceId
  audioInputChannel?: 1 | 2 | 3 | 4; // 1-based physical input channel on selected device
  inputSelect: ChannelInputSelect;
  recArmed?: boolean; // Independent per-channel record arming switch (undefined defaults to legacy bus/input-driven behavior)
  monitorEnabled?: boolean; // Independent per-channel monitor activation switch
  monitorSource?: ChannelMonitorSource; // 'channel' (Post-EQ ext) | 'input' (Direct IN)
  monitorLevel?: number; // 0..1 independent per-channel monitor volume
  trimDb: number; // 0..50 dB range
  eqLowMidFreqHz: number; // 62..1500
  eqLowMidGainDb: number; // -15..+15
  eqMidHighFreqHz: number; // 1000..8000
  eqMidHighGainDb: number; // -15..+15
  auxMode: 'pre' | 'off' | 'post';
  auxGain: number; // 0..1
  auxPan: number; // -1..+1
  fader: number; // 0..1
  pan: number; // -1..+1
  busLAssign: 'off' | 1 | 3;
  busRAssign: 'off' | 2 | 4;
  tapeCueGain: number; // 0..1
  tapeCuePan: number; // -1..+1
  mute?: boolean;
  solo?: boolean;
}

export interface MixerState {
  channels: [ChannelMixerState, ChannelMixerState, ChannelMixerState, ChannelMixerState];
  masterFader: number;
  dbxGlobalEnabled: boolean;
}

export interface SessionOperation {
  id: string;
  timestampIso: string;
  type: 'record' | 'punch-in' | 'bounce' | 'four-ch-rec' | 'insert-cassette' | 'export-mixdown';
  detail: string;
}

export interface LoopRangeState {
  enabled: boolean;
  inMeters: number | null;
  outMeters: number | null;
}

export interface Tascam244Session {
  id: string;
  machineId: MachineId;
  cassetteId: string;
  sampleRate: number;
  tracks: [TrackState, TrackState, TrackState, TrackState];
  mixer: MixerState;
  transport: TransportSnapshot;
  loop?: LoopRangeState;
  recordingMode: RecordingMode;
  monitoringMode: MonitoringMode;
  auxReturnGain?: number;
  auxLoopback?: boolean;
  phonesLevel?: number;
  universalRouting?: UniversalRoutingGraphConfig;
  sourceAssets?: Record<string, ImmutableSourceAssetMetadata>;
  history: SessionOperation[];
  productionMetadata: {
    title: string;
    notes: string;
    createdAtIso: string;
    updatedAtIso: string;
  };
}

export function createInitialSessionForMachine(params: {
  id: string;
  cassetteId: string;
  machineId?: MachineId;
  sampleRate?: number;
  title?: string;
}): Tascam244Session {
  const resolved = resolveMachineHardwareConfig(params.machineId);
  const hw = resolved.hardwareConfig;

  const isShelvingEq = hw.equalizer.topology === 'two-band-shelving';
  const defaultLowHz = isShelvingEq
    ? hw.equalizer.lowShelfCornerHz?.value ?? 100
    : Math.round((hw.equalizer.lowMidMinHz.value + hw.equalizer.lowMidMaxHz.value) / 2);
  const defaultHighHz = isShelvingEq
    ? hw.equalizer.highShelfCornerHz?.value ?? 10000
    : Math.round((hw.equalizer.midHighMinHz.value + hw.equalizer.midHighMaxHz.value) / 2);

  const now = new Date().toISOString();
  const effectiveMachineId: MachineId = params.machineId
    ? resolved.resolvedMachineId
    : hw.identity.machineId;

  const makeChannel = (id: 1 | 2 | 3 | 4): ChannelMixerState => ({
    id,
    preampModelId: effectiveMachineId,
    eqModelId: effectiveMachineId,
    audioInputDeviceId: 'default',
    audioInputChannel: id === 2 || id === 4 ? 2 : 1,
    inputSelect: 'tape',
    monitorEnabled: false,
    monitorSource: 'channel',
    monitorLevel: 0,
    trimDb: 0,
    eqLowMidFreqHz: defaultLowHz,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: defaultHighHz,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0,
    tapeCuePan: 0,
    mute: false,
    solo: false,
  });

  return {
    id: params.id,
    machineId: effectiveMachineId,
    cassetteId: params.cassetteId,
    sampleRate: params.sampleRate ?? PROJECT_SAMPLE_RATE,
    tracks: createInitialTrackStates(),
    mixer: {
      channels: [makeChannel(1), makeChannel(2), makeChannel(3), makeChannel(4)],
      masterFader: 0.7,
      dbxGlobalEnabled:
        hw.noiseReduction.system === 'dbx-type-ii' && hw.noiseReduction.enabledByDefault,
    },
    transport: {
      state: 'STOP',
      positionMeters: 0,
      linearVelocityMetersPerSec: 0,
      headEngagement: 0,
      pitchFraction: 0,
      zeroReferenceMeters: 0,
    },
    loop: {
      enabled: false,
      inMeters: null,
      outMeters: null,
    },
    recordingMode: hw.recording.defaultMode,
    monitoringMode: 'remix',
    auxReturnGain: 0,
    auxLoopback: false,
    phonesLevel: 0,
    universalRouting: createDefaultUniversalRoutingConfig(hw.capabilities),
    sourceAssets: {},
    history: [],
    productionMetadata: {
      title: params.title ?? `Sesión ${hw.identity.shortName}`,
      notes: '',
      createdAtIso: now,
      updatedAtIso: now,
    },
  };
}

export function normalizeLoadedSession(
  rawSession: Omit<Tascam244Session, 'machineId'> & { machineId?: MachineId | null }
): Tascam244Session {
  const cloned = JSON.parse(JSON.stringify(rawSession)) as Tascam244Session & {
    machineId?: MachineId | null;
  };
  const requestedId =
    typeof cloned.machineId === 'string' && cloned.machineId.trim().length > 0
      ? cloned.machineId.trim()
      : DEFAULT_MACHINE_ID;
  const resolved = resolveMachineHardwareConfig(requestedId);
  const hw = resolved.hardwareConfig;

  const validMode = hw.recording.supportedModes.includes(cloned.recordingMode)
    ? cloned.recordingMode
    : hw.recording.defaultMode;
  const validDbx =
    hw.noiseReduction.system === 'dbx-type-ii'
      ? hw.noiseReduction.switchable
        ? Boolean(cloned.mixer?.dbxGlobalEnabled)
        : hw.noiseReduction.enabledByDefault
      : false;

  const normalizedChannels = Array.isArray(cloned.mixer?.channels)
    ? (cloned.mixer.channels.map((ch) => ({
        ...ch,
        preampModelId:
          typeof ch.preampModelId === 'string' && isMachineDspImplemented(ch.preampModelId)
            ? ch.preampModelId
            : resolved.resolvedMachineId,
        eqModelId:
          typeof ch.eqModelId === 'string' && isMachineDspImplemented(ch.eqModelId)
            ? ch.eqModelId
            : resolved.resolvedMachineId,
        audioInputDeviceId:
          typeof ch.audioInputDeviceId === 'string' && ch.audioInputDeviceId.trim().length > 0
            ? ch.audioInputDeviceId.trim()
            : 'default',
        audioInputChannel:
          ch.audioInputChannel === 1 ||
          ch.audioInputChannel === 2 ||
          ch.audioInputChannel === 3 ||
          ch.audioInputChannel === 4
            ? ch.audioInputChannel
            : 1,
        inputSelect:
          ch.inputSelect === 'mic-line' ||
          ch.inputSelect === 'line' ||
          ch.inputSelect === 'off' ||
          ch.inputSelect === 'tape'
            ? ch.inputSelect
            : 'tape',
        ...(typeof ch.recArmed === 'boolean' ? { recArmed: ch.recArmed } : {}),
        monitorEnabled: Boolean(ch.monitorEnabled),
        monitorSource: ch.monitorSource === 'input' ? 'input' : 'channel',
        monitorLevel:
          typeof ch.monitorLevel === 'number' && Number.isFinite(ch.monitorLevel)
            ? Math.max(0, Math.min(1, ch.monitorLevel))
            : 0,
        mute: Boolean(ch.mute),
        solo: Boolean(ch.solo),
      })) as [ChannelMixerState, ChannelMixerState, ChannelMixerState, ChannelMixerState])
    : cloned.mixer?.channels;

  const rawLoop = cloned.loop;
  const normalizedIn =
    rawLoop && typeof rawLoop.inMeters === 'number' && Number.isFinite(rawLoop.inMeters) && rawLoop.inMeters >= 0
      ? rawLoop.inMeters
      : null;
  const normalizedOut =
    rawLoop && typeof rawLoop.outMeters === 'number' && Number.isFinite(rawLoop.outMeters) && rawLoop.outMeters >= 0
      ? rawLoop.outMeters
      : null;
  const loopValidOnLoad =
    normalizedIn !== null && normalizedOut !== null && normalizedOut > normalizedIn;

  const rawMasterFader = cloned.mixer?.masterFader;
  const normalizedMasterFader =
    typeof rawMasterFader === 'number' && Number.isFinite(rawMasterFader)
      ? Math.max(0, Math.min(1, rawMasterFader))
      : 0.7;

  return {
    ...cloned,
    machineId: requestedId,
    sampleRate: cloned.sampleRate || PROJECT_SAMPLE_RATE,
    recordingMode: validMode,
    loop: {
      enabled: Boolean(rawLoop?.enabled) && loopValidOnLoad,
      inMeters: normalizedIn,
      outMeters: normalizedOut,
    },
    auxReturnGain:
      typeof cloned.auxReturnGain === 'number' && Number.isFinite(cloned.auxReturnGain)
        ? Math.max(0, Math.min(1, cloned.auxReturnGain))
        : 0,
    auxLoopback: Boolean(cloned.auxLoopback),
    phonesLevel:
      typeof cloned.phonesLevel === 'number' && Number.isFinite(cloned.phonesLevel)
        ? Math.max(0, Math.min(1, cloned.phonesLevel))
        : 0,
    mixer: {
      ...cloned.mixer,
      channels: normalizedChannels,
      masterFader: normalizedMasterFader,
      dbxGlobalEnabled: validDbx,
    },
    universalRouting: ensureThreeChannelInsertSlots(
      cloned.universalRouting ?? createDefaultUniversalRoutingConfig(hw.capabilities),
      hw.capabilities
    ),
  };
}

export function createInitialTascam244Session(params: {
  id: string;
  cassetteId: string;
  sampleRate?: number;
  title?: string;
}): Tascam244Session {
  return createInitialSessionForMachine({
    ...params,
    machineId: DEFAULT_MACHINE_ID,
    title: params.title ?? 'Sesión CATSAM 244',
  });
}
