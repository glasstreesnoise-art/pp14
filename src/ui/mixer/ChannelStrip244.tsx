import React, { useMemo, useRef } from 'react';
import { FolderOpen } from 'lucide-react';
import {
  getMonoInsertCatalog,
  getProcessorDescriptor,
  UniversalProcessorDescriptor,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import {
  ProcessorRackSlotConfig,
  SendInsertTap,
} from '../../routing/UniversalRoutingTypes';
import { RecordingMode } from '../../machines/Machine';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../../machines/HardwareModuleCatalog';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  createIdleStageMeterTelemetry,
  type StageMeterTelemetry,
} from '../../dsp/metering/ChannelMeter';
import {
  buildPhysicalInputDescriptors,
  sanitizeAudioDeviceLabel,
  type AudioInputDeviceInfo,
  type EngineLiveTelemetry,
} from '../../engine/AudioEngine';
import {
  ChannelMixerState,
  ChannelMonitorSource,
  isExternalChannelInput,
} from '../../session/Session';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { ChannelInputLedMeter } from '../meters/ChannelInputLedMeter';

export interface ChannelFxSendViewState {
  gain: number;
  insertTap: SendInsertTap;
}

interface ChannelStrip244Props {
  channelIndex: number;
  state: ChannelMixerState;
  allChannels: readonly [ChannelMixerState, ChannelMixerState, ChannelMixerState, ChannelMixerState];
  recordingMode: RecordingMode;
  availablePhysicalInputs: number;
  audioInputDevices?: AudioInputDeviceInfo[];
  hasEnumeratedAudioDevices?: boolean;
  inputSignalPresent?: boolean;
  inputSignalLevel?: number;
  inputMeter?: StageMeterTelemetry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  masterFaderZero?: boolean;
  accessInsert: UniversalProcessorType;
  inputInsertSlot?: ProcessorRackSlotConfig | null;
  postEqInsertSlots?: readonly ProcessorRackSlotConfig[];
  insertSlots?: readonly ProcessorRackSlotConfig[];
  fxSendA?: ChannelFxSendViewState;
  fxSendB?: ChannelFxSendViewState;
  overloadLedLit: boolean;
  isArmedForRec: boolean;
  isActivelyRecording: boolean;
  hasRecordedAudio: boolean;
  hardwareConfig?: PortastudioHardwareConfig;
  activeFxCount?: number;
  onOpenChannelFx?: () => void;
  onSelectChannelSlotProcessor?: (slotId: string, processorType: UniversalProcessorType) => void;
  onSwapPostEqInserts?: () => void;
  onAddInsert?: (processorType: UniversalProcessorType) => void;
  onToggleInsertBypass?: (slotId: string) => void;
  onReorderInsert?: (slotId: string, delta: -1 | 1) => void;
  onRemoveInsert?: (slotId: string) => void;
  onEditInsertSlot?: (slotId: string) => void;
  onFxSendChange?: (
    busId: 'fx-bus-1' | 'fx-bus-2',
    patch: { gain?: number; insertTap?: SendInsertTap }
  ) => void;
  onChange: (next: ChannelMixerState) => void;
  onAudioInputChange?: (deviceId: string, inputChannel: 1 | 2 | 3 | 4) => void;
  onDetectAudioDevices?: () => void;
  onRecordingConflict?: (message: string | null) => void;
  onAccessInsertChange: (insert: UniversalProcessorType) => void;
  onImportAudioFile: (file: File) => void;
}

const INPUT_OPTIONS: Array<{ value: ChannelMixerState['inputSelect']; label: string }> = [
  { value: 'mic-line', label: 'MIC/LINE' },
  { value: 'line', label: 'LINE' },
  { value: 'tape', label: 'TAPE' },
  { value: 'off', label: 'OFF' },
];

const MONITOR_SOURCE_OPTIONS: Array<{ value: ChannelMonitorSource; label: string; title: string }> = [
  { value: 'channel', label: 'CH', title: 'Monitorear señal de entrada procesada en el canal (Preamp + EQ)' },
  { value: 'input', label: 'IN', title: 'Monitorear señal externa directa de la entrada de audio' },
];

const AUX_MODES: Array<{ value: ChannelMixerState['auxMode']; label: string }> = [
  { value: 'pre', label: 'PRE' },
  { value: 'off', label: 'OFF' },
  { value: 'post', label: 'POST' },
];

const MONO_CATEGORY_LABELS: Array<{
  key: UniversalProcessorDescriptor['category'];
  label: string;
}> = [
  { key: 'eq', label: 'Ecualizadores (Mono)' },
  { key: 'filter', label: 'Filtros (Mono)' },
  { key: 'dynamics', label: 'Dinámica (Mono)' },
  { key: 'saturation', label: 'Saturación / Overdrive (Mono)' },
  { key: 'modulation', label: 'Modulación (Mono)' },
  { key: 'time', label: 'Delay (Mono)' },
];

export const ChannelStrip244: React.FC<ChannelStrip244Props> = React.memo(({
  channelIndex,
  state,
  allChannels,
  recordingMode,
  availablePhysicalInputs,
  audioInputDevices = [],
  hasEnumeratedAudioDevices = false,
  inputSignalPresent = false,
  inputSignalLevel = 0,
  inputMeter,
  subscribeLiveTelemetry,
  masterFaderZero = false,
  accessInsert,
  inputInsertSlot = null,
  postEqInsertSlots = [],
  insertSlots = [],
  fxSendA = { gain: 0, insertTap: 'post-fx2' },
  fxSendB = { gain: 0, insertTap: 'post-fx2' },
  overloadLedLit,
  isArmedForRec,
  isActivelyRecording,
  hasRecordedAudio,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  activeFxCount = 0,
  onOpenChannelFx,
  onSelectChannelSlotProcessor,
  onSwapPostEqInserts,
  onToggleInsertBypass,
  onEditInsertSlot,
  onFxSendChange,
  onChange,
  onAudioInputChange,
  onDetectAudioDevices,
  onRecordingConflict,
  onAccessInsertChange,
  onImportAudioFile,
}) => {
  const monoInsertGroups = useMemo(() => {
    const monoCatalog = getMonoInsertCatalog();
    return MONO_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: monoCatalog.filter((p) => p.category === cat.key),
    })).filter((g) => g.items.length > 0);
  }, []);
  const resolvedInputSlot = useMemo<ProcessorRackSlotConfig | null>(
    () => inputInsertSlot ?? insertSlots.find((s) => s.id === `slot-ch${state.id}-access`) ?? insertSlots[0] ?? null,
    [inputInsertSlot, insertSlots, state.id]
  );
  const resolvedPostEqSlots = useMemo<readonly ProcessorRackSlotConfig[]>(() => {
    if (postEqInsertSlots.length >= 2) return postEqInsertSlots.slice(0, 2);
    const list = [...postEqInsertSlots];
    while (list.length < 2) {
      const idx = list.length + 1;
      list.push({
        id: `slot-ch${state.id}-posteq-${idx}`,
        label: `CH ${state.id} · Insert Post EQ ${idx}`,
        processorType: 'bypass',
        bypassed: false,
        params: {},
      });
    }
    return list;
  }, [postEqInsertSlots, state.id]);
  const fileRef = useRef<HTMLInputElement>(null);
  const patch = (partial: Partial<ChannelMixerState>) => onChange({ ...state, ...partial });

  const hostMachineId = hardwareConfig.identity.machineId;
  const preampCatalog = useMemo(() => listPreampHardwareModules(), []);
  const eqCatalog = useMemo(() => listEqualizerHardwareModules(), []);

  const resolvedPreamp = useMemo(
    () => resolvePreampModuleConfig(state.preampModelId ?? hostMachineId, hardwareConfig.preamp),
    [state.preampModelId, hostMachineId, hardwareConfig.preamp]
  );
  const resolvedEq = useMemo(
    () => resolveEqualizerModuleConfig(state.eqModelId ?? hostMachineId, hardwareConfig.equalizer),
    [state.eqModelId, hostMachineId, hardwareConfig.equalizer]
  );

  const activePreampModelId = resolvedPreamp.modelId;
  const activeEqModelId = resolvedEq.modelId;
  const activePreamp = resolvedPreamp.config;
  const activeEq = resolvedEq.config;
  const isFactoryPreEq = activePreampModelId === hostMachineId && activeEqModelId === hostMachineId;

  const handleChangePreampModule = (nextPreampModelId: string) => {
    const nextResolved = resolvePreampModuleConfig(nextPreampModelId, hardwareConfig.preamp);
    const nextTrimMax = nextResolved.config.trimRangeDb.value;
    patch({
      preampModelId: nextResolved.modelId,
      trimDb: Math.max(0, Math.min(nextTrimMax, state.trimDb)),
    });
  };

  const handleChangeEqModule = (nextEqModelId: string) => {
    const nextResolved = resolveEqualizerModuleConfig(nextEqModelId, hardwareConfig.equalizer);
    const nextEq = nextResolved.config;
    const nextGainLimit = nextEq.gainRangeDb.value;
    const nextIsShelving = nextEq.topology === 'two-band-shelving';
    patch({
      eqModelId: nextResolved.modelId,
      eqLowMidGainDb: Math.max(-nextGainLimit, Math.min(nextGainLimit, state.eqLowMidGainDb)),
      eqMidHighGainDb: Math.max(-nextGainLimit, Math.min(nextGainLimit, state.eqMidHighGainDb)),
      eqLowMidFreqHz: nextIsShelving
        ? nextEq.lowShelfCornerHz?.value ?? 100
        : Math.max(nextEq.lowMidMinHz.value, Math.min(nextEq.lowMidMaxHz.value, state.eqLowMidFreqHz)),
      eqMidHighFreqHz: nextIsShelving
        ? nextEq.highShelfCornerHz?.value ?? 10000
        : Math.max(nextEq.midHighMinHz.value, Math.min(nextEq.midHighMaxHz.value, state.eqMidHighFreqHz)),
    });
  };

  const handleRestoreChannelFactoryModules = () => {
    const hostPreampMax = hardwareConfig.preamp.trimRangeDb.value;
    const hostEq = hardwareConfig.equalizer;
    const hostGainLimit = hostEq.gainRangeDb.value;
    const hostIsShelving = hostEq.topology === 'two-band-shelving';
    patch({
      preampModelId: hostMachineId,
      eqModelId: hostMachineId,
      trimDb: Math.max(0, Math.min(hostPreampMax, state.trimDb)),
      eqLowMidGainDb: Math.max(-hostGainLimit, Math.min(hostGainLimit, state.eqLowMidGainDb)),
      eqMidHighGainDb: Math.max(-hostGainLimit, Math.min(hostGainLimit, state.eqMidHighGainDb)),
      eqLowMidFreqHz: hostIsShelving
        ? hostEq.lowShelfCornerHz?.value ?? 100
        : Math.max(hostEq.lowMidMinHz.value, Math.min(hostEq.lowMidMaxHz.value, state.eqLowMidFreqHz)),
      eqMidHighFreqHz: hostIsShelving
        ? hostEq.highShelfCornerHz?.value ?? 10000
        : Math.max(hostEq.midHighMinHz.value, Math.min(hostEq.midHighMaxHz.value, state.eqMidHighFreqHz)),
    });
  };

  const activeDeviceId = state.audioInputDeviceId ?? 'default';
  const activeInputChannel = (state.audioInputChannel ?? 1) as 1 | 2 | 3 | 4;
  const selectedDeviceInfo = useMemo(() => {
    const found = audioInputDevices.find((d) => d.deviceId === activeDeviceId);
    if (found) return found;
    const fallbackChCount =
      activeDeviceId === 'test-synth' ? 1 : Math.max(2, availablePhysicalInputs);
    return {
      deviceId: activeDeviceId,
      label:
        activeDeviceId === 'test-synth'
          ? 'Sinte de prueba interno'
          : 'Placa predeterminada del sistema',
      channelCount: fallbackChCount,
      connected: false,
      isVirtual: activeDeviceId === 'test-synth',
      physicalInputs: buildPhysicalInputDescriptors(
        fallbackChCount,
        activeDeviceId === 'test-synth'
      ),
    };
  }, [audioInputDevices, activeDeviceId, availablePhysicalInputs]);

  const displayedInputCount = selectedDeviceInfo.isVirtual
    ? 1
    : Math.max(2, Math.min(4, selectedDeviceInfo.connected ? selectedDeviceInfo.channelCount : Math.max(2, availablePhysicalInputs)));

  const physicalInputOptions = useMemo(() => {
    const total = Math.max(displayedInputCount, activeInputChannel);
    return buildPhysicalInputDescriptors(total, selectedDeviceInfo.isVirtual);
  }, [displayedInputCount, activeInputChannel, selectedDeviceInfo.isVirtual]);

  const trimMaxDb = activePreamp.trimRangeDb.value;
  const overloadDb = activePreamp.overloadLedAboveNominalDb.value;
  const hasPreampOverloadLed = activePreamp.hasOverloadLed !== false;

  const isTwoBandShelving = activeEq.topology === 'two-band-shelving';
  const eqGainLimit = activeEq.gainRangeDb.value;
  const lowShelfHz = activeEq.lowShelfCornerHz?.value ?? 100;
  const highShelfHz = activeEq.highShelfCornerHz?.value ?? 10000;
  const lowMidMinHz = activeEq.lowMidMinHz.value;
  const lowMidMaxHz = activeEq.lowMidMaxHz.value;
  const midHighMinHz = activeEq.midHighMinHz.value;
  const midHighMaxHz = activeEq.midHighMaxHz.value;

  const isMonoAux = hardwareConfig.busesAndInserts.auxFormat === 'mono';

  const canAssignBusTarget = (
    bus: 'L' | 'R',
    targetTrack: 1 | 2 | 3 | 4
  ): { allowed: boolean; reason?: string } => {
    const busId = bus === 'L' ? 'machine-bus-l' : 'machine-bus-r';
    const busDesc = hardwareConfig.busesAndInserts.machineBuses.find((b) => b.id === busId);
    if (busDesc && !busDesc.recordAssignableTracks.includes(targetTrack)) {
      return { allowed: false, reason: `${busId} no admite pista ${targetTrack}.` };
    }
    for (let i = 0; i < 4; i++) {
      if (i === channelIndex) continue;
      const other = allChannels[i];
      if (other.inputSelect === 'off' || other.recArmed === false) continue;
      if (bus === 'L' && other.busLAssign !== 'off' && other.busLAssign !== targetTrack) {
        return { allowed: false, reason: `El BUS L ya está asignado a CH ${other.id} (Pista ${other.busLAssign}).` };
      }
      if (bus === 'R' && other.busRAssign !== 'off' && other.busRAssign !== targetTrack) {
        return { allowed: false, reason: `El BUS R ya está asignado a CH ${other.id} (Pista ${other.busRAssign}).` };
      }
    }
    return { allowed: true };
  };

  const canBusL1 = canAssignBusTarget('L', 1);
  const canBusL3 = canAssignBusTarget('L', 3);
  const canBusR2 = canAssignBusTarget('R', 2);
  const canBusR4 = canAssignBusTarget('R', 4);

  const isBusTargetActive = (bus: 'L' | 'R', target: 1 | 2 | 3 | 4): boolean => {
    const assigned = bus === 'L' ? state.busLAssign === target : state.busRAssign === target;
    return assigned && state.inputSelect !== 'off' && state.recArmed !== false;
  };

  const toggleBusL = (target: 1 | 3) => {
    if (recordingMode !== 'sync') return;
    if (isBusTargetActive('L', target)) {
      patch({
        busLAssign: 'off',
        ...(state.busRAssign === 'off' ? { recArmed: false } : {}),
      });
      return;
    }
    const allowed = target === 1 ? canBusL1.allowed : canBusL3.allowed;
    if (!allowed) return;
    patch({
      busLAssign: target,
      recArmed: true,
      inputSelect: state.inputSelect === 'off' ? 'mic-line' : state.inputSelect,
    });
  };

  const toggleBusR = (target: 2 | 4) => {
    if (recordingMode !== 'sync') return;
    if (isBusTargetActive('R', target)) {
      patch({
        busRAssign: 'off',
        ...(state.busLAssign === 'off' ? { recArmed: false } : {}),
      });
      return;
    }
    const allowed = target === 2 ? canBusR2.allowed : canBusR4.allowed;
    if (!allowed) return;
    patch({
      busRAssign: target,
      recArmed: true,
      inputSelect: state.inputSelect === 'off' ? 'mic-line' : state.inputSelect,
    });
  };

  const naturalSyncBus: 'L' | 'R' = channelIndex % 2 === 0 ? 'L' : 'R';
  const naturalSyncTrack = (channelIndex + 1) as 1 | 2 | 3 | 4;
  const assignedTrackInSync: number | null =
    state.busLAssign !== 'off'
      ? state.busLAssign
      : state.busRAssign !== 'off'
      ? state.busRAssign
      : null;

  const isChannelRecArmed =
    recordingMode === 'four-channel'
      ? isArmedForRec && state.recArmed !== false
      : state.recArmed !== false && state.inputSelect !== 'off' && assignedTrackInSync !== null;

  const armedTrackNumber =
    recordingMode === 'four-channel'
      ? state.id
      : assignedTrackInSync ?? naturalSyncTrack;

  const fourChOtherArmedCount = allChannels.reduce(
    (acc, c, idx) =>
      idx !== channelIndex && isExternalChannelInput(c.inputSelect) && c.recArmed !== false
        ? acc + 1
        : acc,
    0
  );

  const syncBusConflict = (() => {
    if (recordingMode !== 'sync') return null;
    for (let i = 0; i < 4; i++) {
      if (i === channelIndex) continue;
      const other = allChannels[i];
      if (other.inputSelect === 'off' || other.recArmed === false) continue;
      if (naturalSyncBus === 'L' && other.busLAssign !== 'off' && other.busLAssign !== naturalSyncTrack) {
        return `BUS L en uso por CH ${other.id} (P${other.busLAssign})`;
      }
      if (naturalSyncBus === 'R' && other.busRAssign !== 'off' && other.busRAssign !== naturalSyncTrack) {
        return `BUS R en uso por CH ${other.id} (P${other.busRAssign})`;
      }
    }
    return null;
  })();

  const handleToggleChannelRecordArm = () => {
    onRecordingConflict?.(null);

    if (recordingMode === 'four-channel') {
      if (isChannelRecArmed) {
        patch({ recArmed: false });
        return;
      }
      if (fourChOtherArmedCount >= availablePhysicalInputs) {
        onRecordingConflict?.(
          `La configuración actual detectó ${availablePhysicalInputs} entrada(s) física(s); desarmá otro canal.`
        );
        return;
      }
      patch({
        recArmed: true,
        inputSelect: isExternalChannelInput(state.inputSelect) ? state.inputSelect : 'mic-line',
      });
      return;
    }

    // SYNC mode
    if (isChannelRecArmed) {
      patch({
        recArmed: false,
        busLAssign: 'off',
        busRAssign: 'off',
      });
      return;
    }

    const canNatural = canAssignBusTarget(naturalSyncBus, naturalSyncTrack);
    if (!canNatural.allowed) {
      onRecordingConflict?.(
        `${canNatural.reason ?? `El BUS ${naturalSyncBus} ya está ocupado.`} Desarmá el otro canal o cambiá a 4 CH REC.`
      );
      return;
    }

    const nextExtInput = isExternalChannelInput(state.inputSelect) ? state.inputSelect : 'mic-line';
    if (naturalSyncBus === 'L') {
      patch({
        recArmed: true,
        inputSelect: nextExtInput,
        busLAssign: naturalSyncTrack as 1 | 3,
      });
    } else {
      patch({
        recArmed: true,
        inputSelect: nextExtInput,
        busRAssign: naturalSyncTrack as 2 | 4,
      });
    }
  };

  const handleSelectDevice = (nextDeviceId: string) => {
    const nextDevice = audioInputDevices.find((d) => d.deviceId === nextDeviceId);
    const maxCh = nextDevice?.isVirtual ? 1 : Math.max(1, nextDevice?.channelCount ?? 2);
    const nextCh = (Math.min(activeInputChannel, maxCh) || 1) as 1 | 2 | 3 | 4;
    if (onAudioInputChange) {
      onAudioInputChange(nextDeviceId, nextCh);
    } else {
      patch({ audioInputDeviceId: nextDeviceId, audioInputChannel: nextCh });
    }
  };

  const handleSelectPhysicalInput = (inCh: 1 | 2 | 3 | 4) => {
    if (onAudioInputChange) {
      onAudioInputChange(activeDeviceId, inCh);
    } else {
      patch({ audioInputDeviceId: activeDeviceId, audioInputChannel: inCh });
    }
  };

  return (
    <section
      aria-label={`Canal ${state.id}`}
      style={{
        borderColor: 'var(--case-face-divider)',
        color: 'var(--case-face-ink)',
      }}
      className="flex flex-col items-center justify-between px-1 py-0.5 border-r last:border-r-0 min-w-[144px]"
    >
      {/* Header strip + Armed status text */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full flex items-center justify-between pb-[1px] mb-[2px] border-b"
      >
        <span
          style={{ color: 'var(--case-face-ink)' }}
          className="font-display font-bold text-[10.5px] tracking-wider leading-tight"
        >
          CH {state.id}
        </span>
        <div className="flex items-center gap-1 text-[8px] font-mono tabular-nums leading-tight">
          <span
            style={{
              color: isActivelyRecording
                ? 'var(--case-danger)'
                : isChannelRecArmed
                ? 'var(--case-accent)'
                : hasRecordedAudio
                ? 'var(--case-face-ink)'
                : 'var(--case-face-ink-muted)',
            }}
            className="font-bold"
          >
            {isActivelyRecording
              ? 'REC'
              : isChannelRecArmed
              ? `ARM P${armedTrackNumber}`
              : hasRecordedAudio
              ? 'CINTA'
              : 'VACÍO'}
          </span>
        </div>
      </div>

      {/* Independent Per-Channel Record Arm Switch */}
      <button
        type="button"
        aria-pressed={isChannelRecArmed}
        aria-label={`Activar grabación canal ${state.id}`}
        onClick={handleToggleChannelRecordArm}
        title={
          isChannelRecArmed
            ? `Desactivar grabación del Canal ${state.id} (Pista ${armedTrackNumber})`
            : syncBusConflict
            ? `${syncBusConflict} — Click para ver detalle`
            : `Activar Canal ${state.id} para grabar en Pista ${armedTrackNumber}`
        }
        style={
          isActivelyRecording
            ? {
                backgroundColor: 'var(--case-danger)',
                color: 'var(--case-danger-ink)',
                borderColor: 'var(--case-border)',
              }
            : isChannelRecArmed
            ? {
                backgroundColor: 'var(--case-danger)',
                color: 'var(--case-danger-ink)',
                borderColor: 'var(--case-border)',
              }
            : undefined
        }
        className={`w-full mb-[2px] py-[1px] px-1.5 text-[8px] font-display font-bold tracking-wider rounded-[3px] border flex items-center justify-between gap-1 transition-colors cursor-pointer ${
          isChannelRecArmed ? '' : 'case-drawn-btn'
        }`}
      >
        <span className="flex items-center gap-1 whitespace-nowrap">
          <span
            aria-hidden="true"
            style={{
              backgroundColor: isChannelRecArmed ? 'var(--case-danger-ink)' : 'var(--case-danger)',
            }}
            className="w-2 h-2 rounded-full inline-block shrink-0"
          />
          {isActivelyRecording
            ? 'GRABANDO'
            : isChannelRecArmed
            ? 'REC ARMADO'
            : 'GRABAR'}
        </span>
        <span className="font-mono text-[8px] opacity-90 whitespace-nowrap">
          → P{armedTrackNumber}
        </span>
      </button>

      {/* DEDICATED INPUT INTERFACE & CHANNEL SELECTOR TAB (BEFORE PRE) */}
      <div
        style={{
          borderColor: 'var(--case-face-divider)',
          backgroundColor: 'rgba(0, 0, 0, 0.055)',
        }}
        className="w-full rounded-[3px] border px-1 py-[2px] mb-[2px] flex flex-col gap-[2px]"
      >
        <div className="w-full flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 min-w-0">
            <span
              style={{
                backgroundColor: inputSignalPresent ? 'var(--case-ok)' : 'transparent',
                borderColor: inputSignalPresent ? 'var(--case-border)' : 'var(--case-ok)',
              }}
              title={
                inputSignalPresent
                  ? 'Señal de entrada física detectada'
                  : 'Sin señal física activa en esta entrada'
              }
              className="w-1.5 h-1.5 rounded-full border shrink-0 transition-colors duration-75"
            />
            <span
              style={{ color: 'var(--case-face-ink-muted)' }}
              className="text-[6.5px] font-display font-bold tracking-wider uppercase truncate leading-none"
            >
              {selectedDeviceInfo.isVirtual
                ? 'PLACA · SINTE'
                : `PLACA · EF ${activeInputChannel}`}
            </span>
          </div>
          {onDetectAudioDevices &&
            (!hasEnumeratedAudioDevices ||
              (!selectedDeviceInfo.connected && !selectedDeviceInfo.isVirtual)) && (
              <button
                type="button"
                onClick={onDetectAudioDevices}
                title="Conectar y detectar canales de tu placa de audio (ej. 2 entradas)"
                className="case-drawn-btn px-1 py-0 text-[6.5px] font-mono font-bold whitespace-nowrap cursor-pointer leading-tight"
              >
                {hasEnumeratedAudioDevices ? 'Conectar' : 'Detectar'}
              </button>
            )}
        </div>

        {/* Side-by-side Sound Card + Physical Input Selector */}
        <div className="grid grid-cols-[1.25fr_0.75fr] gap-[2px] w-full">
          <select
            aria-label={`Placa de audio canal ${state.id}`}
            value={activeDeviceId}
            onChange={(e) => handleSelectDevice(e.target.value)}
            title={`Fuente seleccionada: ${sanitizeAudioDeviceLabel(selectedDeviceInfo.label) || selectedDeviceInfo.label}`}
            className="case-select w-full px-1 py-0 text-[7.5px] font-mono font-semibold cursor-pointer leading-tight min-w-0"
          >
            {audioInputDevices.length > 0 ? (
              audioInputDevices.map((dev) => {
                const cleanLabel = sanitizeAudioDeviceLabel(dev.label) || dev.label;
                return (
                  <option key={dev.deviceId} value={dev.deviceId}>
                    {cleanLabel}
                    {!dev.isVirtual && dev.connected ? ` (${dev.channelCount} ent.)` : ''}
                  </option>
                );
              })
            ) : (
              <>
                <option value="default">Placa predeterminada</option>
                <option value="test-synth">Sinte de prueba interno</option>
              </>
            )}
          </select>

          <select
            aria-label={`Entrada física canal ${state.id}`}
            value={activeInputChannel}
            disabled={selectedDeviceInfo.isVirtual}
            onChange={(e) => handleSelectPhysicalInput(Number(e.target.value) as 1 | 2 | 3 | 4)}
            title={`Entrada física asignada a CH ${state.id}`}
            className="case-select w-full px-0.5 py-0 text-[7.5px] font-mono font-semibold cursor-pointer leading-tight min-w-0"
          >
            {physicalInputOptions.map((opt) => {
              const unavailable =
                !selectedDeviceInfo.isVirtual &&
                selectedDeviceInfo.connected &&
                opt.inputChannel > selectedDeviceInfo.channelCount;
              return (
                <option key={opt.inputChannel} value={opt.inputChannel} disabled={unavailable}>
                  {opt.label}
                  {unavailable ? ' (no disp.)' : ''}
                </option>
              );
            })}
          </select>
        </div>

        {/* Input Select Switch (MIC/LINE - LINE - TAPE - OFF) */}
        <div
          style={{
            backgroundColor: 'var(--case-well)',
            borderColor: 'var(--case-border)',
          }}
          className="grid grid-cols-2 gap-[1px] w-full rounded-[3px] p-[1px] border"
        >
          {INPUT_OPTIONS.map((opt) => {
            const active = state.inputSelect === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => patch({ inputSelect: opt.value })}
                title={
                  opt.value === 'mic-line'
                    ? 'Entrada MIC/LINE con Preamplificador Trim activo'
                    : opt.value === 'line'
                    ? 'Entrada LINE calibrada a 0 dB (bypass Trim)'
                    : opt.value === 'tape'
                    ? `Reproducción de Pista ${state.id} de la cinta`
                    : 'Canal silenciado (OFF)'
                }
                style={
                  active
                    ? opt.value === 'tape'
                      ? {
                          backgroundColor: 'var(--case-accent)',
                          color: 'var(--case-accent-ink)',
                        }
                      : opt.value === 'mic-line'
                      ? {
                          backgroundColor: 'var(--case-btn-bg)',
                          color: 'var(--case-btn-ink)',
                        }
                      : opt.value === 'line'
                      ? {
                          backgroundColor: 'var(--case-ok)',
                          color: 'var(--case-ok-ink)',
                        }
                      : {
                          backgroundColor: 'var(--case-accent-2)',
                          color: 'var(--case-accent-2-ink)',
                        }
                    : { color: 'var(--case-well-muted)' }
                }
                className="py-0.25 text-[7.5px] font-display font-bold tracking-wider rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {isChannelRecArmed && (state.fader <= 0.01 || (recordingMode === 'sync' && masterFaderZero)) && (
          <span
            style={{ color: 'var(--case-accent)' }}
            className="text-[7px] font-mono text-center leading-tight font-semibold"
          >
            {state.fader <= 0.01 ? 'Subí Fader CH para grabar' : 'Subí MASTER para grabar'}
          </span>
        )}
      </div>

      {/* AUTHENTIC MODEL PREAMP + TRIM + OVERLOAD LED */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full py-[2px] border-y flex flex-col gap-[2px]"
      >
        <div className="w-full flex items-center justify-between gap-1 px-0.5">
          <span
            style={{ color: 'var(--case-face-ink-muted)' }}
            className="text-[7px] font-display font-bold tracking-wider shrink-0 leading-none"
          >
            PRE
          </span>
          <div className="flex items-center gap-1 min-w-0">
            {!isFactoryPreEq && (
              <button
                type="button"
                onClick={handleRestoreChannelFactoryModules}
                aria-label={`Restaurar módulos originales canal ${state.id}`}
                title={`Restaurar PRE y EQ originales de ${hardwareConfig.identity.shortName} en CH ${state.id}`}
                className="case-drawn-btn px-1 py-0 text-[6.5px] font-mono font-bold whitespace-nowrap cursor-pointer leading-tight"
              >
                Orig.
              </button>
            )}
            <span
              style={{ color: 'var(--case-face-ink)' }}
              className="text-[7px] font-mono font-semibold truncate leading-none"
              title={
                hasPreampOverloadLed
                  ? `Preamplificador ${resolvedPreamp.shortName} (${resolvedPreamp.releaseYear}) — Trim +${trimMaxDb} dB, OL +${overloadDb} dB`
                  : `Preamplificador ${resolvedPreamp.shortName} (${resolvedPreamp.releaseYear}) — Trim +${trimMaxDb} dB, Máx ${activePreamp.maxInputVolts.value} V (sin LED OL)`
              }
            >
              {resolvedPreamp.shortName}
            </span>
          </div>
        </div>
        <select
          aria-label={`Preamplificador canal ${state.id}`}
          value={activePreampModelId}
          onChange={(e) => handleChangePreampModule(e.target.value)}
          title={`Seleccionar módulo PRE independiente para CH ${state.id} (no modifica EQ ni modelo activo)`}
          className="case-select w-full px-1 py-0 text-[7.5px] font-mono font-semibold cursor-pointer leading-tight"
        >
          {preampCatalog.map((mod) => (
            <option key={mod.modelId} value={mod.modelId}>
              {mod.shortName} ({mod.releaseYear})
            </option>
          ))}
        </select>

        <div className="w-full flex items-center justify-around">
          <RotaryKnob
            label={`TRIM ${trimMaxDb}`}
            value={state.inputSelect === 'line' ? 0 : Math.min(trimMaxDb, state.trimDb)}
            min={0}
            max={trimMaxDb}
            defaultValue={0}
            step={1}
            capColor={hostMachineId === 'teac-144' ? 'dark' : 'silver'}
            size="xs"
            disabled={state.inputSelect !== 'mic-line'}
            formatValue={(v) =>
              state.inputSelect === 'line'
                ? 'LINE 0dB'
                : v === 0
                ? '0 dB'
                : `+${v.toFixed(0)} dB`
            }
            onChange={(v) => patch({ trimDb: v })}
          />

          <div className="flex flex-col items-center gap-0.5">
            {hasPreampOverloadLed ? (
              <div className="flex flex-col items-center">
                <span
                  aria-label={overloadLedLit ? `Sobrecarga activa +${overloadDb} dB` : 'Sin sobrecarga'}
                  style={{
                    backgroundColor: overloadLedLit ? 'var(--case-danger)' : 'transparent',
                    borderColor: overloadLedLit ? 'var(--case-border)' : 'var(--case-danger)',
                  }}
                  className="w-2.5 h-2.5 rounded-full border-[1.5px] transition-colors duration-75"
                />
                <span
                  style={{ color: 'var(--case-danger)' }}
                  className="mt-0.5 text-[7px] font-display font-bold tracking-wider leading-none"
                >
                  OL +{overloadDb}
                </span>
              </div>
            ) : (
              <span
                style={{ color: 'var(--case-face-ink-muted)' }}
                title="El CATE 144 original no posee LED Overload por canal (máx. +8 dBV / 2,5 V RMS)"
                className="text-[6.5px] font-mono font-bold tracking-tight leading-none text-center whitespace-nowrap"
              >
                MÁX {activePreamp.maxInputVolts.value}V
              </span>
            )}

            <input
              ref={fileRef}
              type="file"
              accept=".wav,.mp3,.flac,audio/wav,audio/x-wav,audio/wave,audio/mpeg,audio/mp3,audio/flac,audio/x-flac"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onImportAudioFile(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              aria-label={`Importar archivo de audio (WAV, MP3, FLAC) en CH ${state.id}`}
              data-testid={`channel-${state.id}-import-folder-btn`}
              title={`Importar WAV, MP3 o FLAC en CH ${state.id}`}
              className="case-drawn-btn px-1.5 py-0.5 flex items-center justify-center shrink-0 cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* ACCESS / PATCH EXT: Ordered Mono INSERT Chain (PRE -> INSERTS -> EQ) */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full py-[2px] border-b flex flex-col gap-[2px]"
      >
        <div className="flex items-center justify-between gap-1">
          <span
            style={{ color: 'var(--case-face-ink-muted)' }}
            title="INSERT INPUT (Mono): posición después de PRE y antes de EQ (INPUT -> PRE -> INSERT INPUT -> EQ)"
            className="text-[7px] font-display font-bold tracking-wider leading-none"
          >
            {hardwareConfig.controls.hasDirectAccessJacks ? 'INS IN · ACCESS INS' : 'INS IN · PATCH EXT'}
          </span>
          {onOpenChannelFx && (
            <button
              type="button"
              onClick={onOpenChannelFx}
              title={`Abrir Rack FX para Canal ${state.id}`}
              className="case-drawn-btn px-1 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight"
            >
              {activeFxCount > 0 ? `FX (${activeFxCount})` : 'MONO'}
            </button>
          )}
        </div>

        {(() => {
          const inSlot = resolvedInputSlot;
          const inType = inSlot?.processorType ?? accessInsert;
          const inDesc = getProcessorDescriptor(inType);
          const hasActiveType = inType !== 'bypass';
          const isBypassed = Boolean(inSlot?.bypassed);
          return (
            <div className="flex flex-col gap-[2px]">
              <select
                aria-label={`${hardwareConfig.controls.hasDirectAccessJacks ? 'Insert Input Access' : 'Insert Input Patch externo'} canal ${state.id}`}
                data-testid={`channel-${state.id}-insert-select`}
                value={inType}
                onChange={(e) => {
                  const nextVal = e.target.value as UniversalProcessorType;
                  if (inSlot && onSelectChannelSlotProcessor) {
                    onSelectChannelSlotProcessor(inSlot.id, nextVal);
                  } else {
                    onAccessInsertChange(nextVal);
                  }
                }}
                title="INSERT INPUT mono individual del canal (después de PRE y antes de EQ)"
                className="case-select w-full px-1 py-0 text-[7.5px] font-mono cursor-pointer leading-tight"
              >
                <option value="bypass">Bypass (Directo)</option>
                {monoInsertGroups.map((group) => (
                  <optgroup key={group.key} label={group.label}>
                    {group.items.map((opt) => (
                      <option key={opt.type} value={opt.type}>
                        {opt.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>

              {hasActiveType && inSlot && (
                <div
                  style={{
                    borderColor: 'var(--case-face-divider)',
                    backgroundColor: isBypassed ? 'rgba(0,0,0,0.03)' : 'rgba(0,0,0,0.08)',
                  }}
                  className={`w-full rounded-[2px] border px-1 py-[1px] flex items-center justify-between gap-1 ${
                    isBypassed ? 'opacity-65' : ''
                  }`}
                >
                  <button
                    type="button"
                    data-testid={`channel-${state.id}-insert-edit-0`}
                    onClick={() => onEditInsertSlot?.(inSlot.id)}
                    title={`Abrir editor de ${inDesc.name} (controles, WET/DRY, ON/BYPASS)`}
                    style={{ color: 'var(--case-face-ink)' }}
                    className="flex-1 min-w-0 text-left text-[7px] font-mono font-semibold truncate hover:underline cursor-pointer leading-tight"
                  >
                    Ed: {inDesc.name}
                  </button>
                  {onToggleInsertBypass && (
                    <button
                      type="button"
                      data-testid={`channel-${state.id}-insert-input-bypass`}
                      aria-label={`${isBypassed ? 'Activar' : 'Desactivar'} ${inDesc.name}`}
                      onClick={() => onToggleInsertBypass(inSlot.id)}
                      style={
                        !isBypassed
                          ? {
                              backgroundColor: 'var(--case-ok)',
                              color: 'var(--case-ok-ink)',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className={`${
                        isBypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                      } px-[3px] py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                    >
                      {isBypassed ? 'BYP' : 'ON'}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })()}
      </div>

      {/* AUTHENTIC MODEL EQ SECTION */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full py-[2px] border-b flex flex-col gap-[2px]"
      >
        <div className="w-full flex items-center justify-between gap-1 px-0.5">
          <span
            style={{ color: 'var(--case-face-ink-muted)' }}
            className="text-[7px] font-display font-bold tracking-wider shrink-0 leading-none"
          >
            EQ
          </span>
          <span
            style={{ color: 'var(--case-face-ink)' }}
            className="text-[7px] font-mono font-semibold truncate leading-none"
            title={`Ecualizador ${resolvedEq.shortName} (${resolvedEq.releaseYear}) — ${
              isTwoBandShelving
                ? `Baxandall ${lowShelfHz}Hz / ${Math.round(highShelfHz / 1000)}kHz ±${eqGainLimit}dB`
                : `Paramétrico ±${eqGainLimit}dB`
            }`}
          >
            {isTwoBandShelving ? 'BAXANDALL' : 'PARAMÉTRICO'}
          </span>
        </div>
        <select
          aria-label={`Ecualizador canal ${state.id}`}
          value={activeEqModelId}
          onChange={(e) => handleChangeEqModule(e.target.value)}
          title={`Seleccionar módulo EQ independiente para CH ${state.id} (no modifica PRE ni modelo activo)`}
          className="case-select w-full px-1 py-0 text-[7.5px] font-mono font-semibold cursor-pointer leading-tight"
        >
          {eqCatalog.map((mod) => (
            <option key={mod.modelId} value={mod.modelId}>
              {mod.shortName} · {mod.topology === 'two-band-shelving' ? 'Baxandall' : 'Paramétrico'}
            </option>
          ))}
        </select>

        {isTwoBandShelving ? (
          <>
            <div
              style={{ color: 'var(--case-face-ink-muted)' }}
              className="text-center text-[7px] font-mono whitespace-nowrap leading-none"
            >
              BAXANDALL {lowShelfHz}Hz/{(highShelfHz / 1000).toFixed(0)}k ±{eqGainLimit}dB
            </div>
            <div className="grid grid-cols-2 gap-0.5 place-items-center py-0">
              <RotaryKnob
                label="TREBLE 10k"
                value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqMidHighGainDb))}
                min={-eqGainLimit}
                max={eqGainLimit}
                defaultValue={0}
                step={0.5}
                capColor="blue"
                size="xs"
                centerDetent
                formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => patch({ eqMidHighGainDb: v, eqMidHighFreqHz: highShelfHz })}
              />
              <RotaryKnob
                label="BASS 100"
                value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqLowMidGainDb))}
                min={-eqGainLimit}
                max={eqGainLimit}
                defaultValue={0}
                step={0.5}
                capColor="blue"
                size="xs"
                centerDetent
                formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
                onChange={(v) => patch({ eqLowMidGainDb: v, eqLowMidFreqHz: lowShelfHz })}
              />
            </div>
          </>
        ) : (
          <div className="grid grid-cols-2 gap-x-0.5 gap-y-0.5 place-items-center">
            <RotaryKnob
              label="HI FREQ"
              value={Math.max(midHighMinHz, Math.min(midHighMaxHz, state.eqMidHighFreqHz))}
              min={midHighMinHz}
              max={midHighMaxHz}
              defaultValue={Math.round((midHighMinHz + midHighMaxHz) / 2)}
              step={50}
              capColor="ivory"
              size="xs"
              formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}Hz`)}
              onChange={(v) => patch({ eqMidHighFreqHz: v })}
            />
            <RotaryKnob
              label={`HI ±${eqGainLimit}`}
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqMidHighGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor="blue"
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqMidHighGainDb: v })}
            />
            <RotaryKnob
              label="LO FREQ"
              value={Math.max(lowMidMinHz, Math.min(lowMidMaxHz, state.eqLowMidFreqHz))}
              min={lowMidMinHz}
              max={lowMidMaxHz}
              defaultValue={Math.round((lowMidMinHz + lowMidMaxHz) / 2)}
              step={10}
              capColor="ivory"
              size="xs"
              formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(2)}k` : `${v.toFixed(0)} Hz`)}
              onChange={(v) => patch({ eqLowMidFreqHz: v })}
            />
            <RotaryKnob
              label={`LO ±${eqGainLimit}`}
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqLowMidGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor="blue"
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqLowMidGainDb: v })}
            />
          </div>
        )}
      </div>

      {/* TWO INDEPENDENT POST-EQ MONO INSERTS (POST EQ 1 & POST EQ 2) WITH REORDER */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full py-[2px] px-0.5 border-b flex flex-col gap-[2px]"
      >
        <div className="flex items-center justify-between gap-1">
          <span
            style={{ color: 'var(--case-face-ink-muted)' }}
            title="Dos espacios mono independientes después del EQ y antes del fader (EQ -> POST EQ 1 -> POST EQ 2 -> FADER)"
            className="text-[6.5px] font-display font-bold tracking-wider leading-none"
          >
            INS POST EQ 1 / 2
          </span>
          {onSwapPostEqInserts && (
            <button
              type="button"
              data-testid={`channel-${state.id}-posteq-swap-btn`}
              onClick={onSwapPostEqInserts}
              title="Intercambiar orden de INSERT POST EQ 1 ↔ INSERT POST EQ 2"
              className="case-drawn-btn px-1 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight"
            >
              1⇄2
            </button>
          )}
        </div>

        {resolvedPostEqSlots.map((slot, idx) => {
          const slotNum = idx + 1;
          const hasProc = slot.processorType !== 'bypass';
          const desc = getProcessorDescriptor(slot.processorType);
          return (
            <div key={slot.id} className="flex items-center gap-[2px] w-full">
              <span
                style={{ color: 'var(--case-face-ink-muted)' }}
                className="text-[6.5px] font-mono font-bold w-2.5 shrink-0 text-center"
              >
                {slotNum}
              </span>
              <select
                aria-label={`Insert Post EQ ${slotNum} canal ${state.id}`}
                data-testid={`channel-${state.id}-posteq-${slotNum}-select`}
                value={slot.processorType}
                disabled={!onSelectChannelSlotProcessor}
                onChange={(e) =>
                  onSelectChannelSlotProcessor?.(
                    slot.id,
                    e.target.value as UniversalProcessorType
                  )
                }
                title={`INSERT POST EQ ${slotNum} (mono, después del EQ)`}
                className="case-select flex-1 min-w-0 px-1 py-0 text-[7px] font-mono cursor-pointer leading-tight"
              >
                <option value="bypass">Bypass</option>
                {monoInsertGroups.map((group) => (
                  <optgroup key={group.key} label={group.label}>
                    {group.items.map((opt) => (
                      <option key={opt.type} value={opt.type}>
                        {opt.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {hasProc && onEditInsertSlot && (
                <button
                  type="button"
                  data-testid={`channel-${state.id}-posteq-${slotNum}-edit`}
                  onClick={() => onEditInsertSlot(slot.id)}
                  title={`Editar ${desc.name} (Post EQ ${slotNum}) y WET/DRY`}
                  className="case-drawn-btn px-[3px] py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0"
                >
                  Ed.
                </button>
              )}
              {hasProc && onToggleInsertBypass && (
                <button
                  type="button"
                  data-testid={`channel-${state.id}-posteq-${slotNum}-bypass`}
                  aria-label={`${slot.bypassed ? 'Activar' : 'Desactivar'} ${desc.name}`}
                  onClick={() => onToggleInsertBypass(slot.id)}
                  style={
                    !slot.bypassed
                      ? {
                          backgroundColor: 'var(--case-ok)',
                          color: 'var(--case-ok-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : undefined
                  }
                  className={`${
                    slot.bypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                  } px-[3px] py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                >
                  {slot.bypassed ? 'BYP' : 'ON'}
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* AUX PRE / OFF / POST + Gain (& Pan on Stereo 244) */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full py-[2px] border-b flex flex-col items-center gap-[2px]"
      >
        <div
          style={{
            backgroundColor: 'var(--case-well)',
            borderColor: 'var(--case-border)',
          }}
          className="grid grid-cols-3 w-full rounded-[3px] p-[1px] border"
        >
          {AUX_MODES.map((m) => {
            const active = state.auxMode === m.value;
            return (
              <button
                key={m.value}
                type="button"
                onClick={() => patch({ auxMode: m.value })}
                style={
                  active
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                      }
                    : { color: 'var(--case-well-muted)' }
                }
                className="py-0 text-[7.5px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer leading-tight"
              >
                {m.label}
              </button>
            );
          })}
        </div>
        <div
          className={`grid ${isMonoAux ? 'grid-cols-1' : 'grid-cols-2'} gap-0.5 place-items-center w-full`}
        >
          <RotaryKnob
            label={isMonoAux ? 'AUX (MONO)' : 'AUX LVL'}
            value={state.auxGain}
            min={0}
            max={1}
            defaultValue={0}
            step={0.02}
            capColor="dark"
            size="xs"
            disabled={state.auxMode === 'off'}
            formatValue={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => patch({ auxGain: v })}
          />
          {!isMonoAux && (
            <RotaryKnob
              label="AUX PAN"
              value={state.auxPan}
              min={-1}
              max={1}
              defaultValue={0}
              step={0.05}
              capColor="dark"
              size="xs"
              centerDetent
              disabled={state.auxMode === 'off'}
              formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
              onChange={(v) => patch({ auxPan: v })}
            />
          )}
        </div>
      </div>

      {/* TWO INDEPENDENT PRE-FADER FX SENDS (FX A & FX B) WITH PRE FX / POST FX1 / POST FX2 TAP */}
      <div
        style={{
          borderColor: 'var(--case-face-divider)',
          backgroundColor: 'rgba(0, 0, 0, 0.045)',
        }}
        className="w-full py-[2px] px-0.5 border-b flex flex-col gap-[2px]"
      >
        <div className="flex items-center justify-between gap-1">
          <span
            style={{ color: 'var(--case-face-ink-muted)' }}
            title="Envíos paralelos pre-fader independientes. PRE FX = antes de INSERTS; POST FX1 = tras INSERT POST EQ 1; POST FX2 = tras INSERT POST EQ 2."
            className="text-[6.5px] font-display font-bold tracking-wider uppercase leading-none"
          >
            ENVÍOS FX (PRE-FADER)
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1 w-full">
          {(
            [
              { key: 'fx-bus-1' as const, label: 'FX A', send: fxSendA, cap: 'amber' as const },
              { key: 'fx-bus-2' as const, label: 'FX B', send: fxSendB, cap: 'blue' as const },
            ] as const
          ).map((item) => {
            const tapValue: 'pre-insert' | 'post-fx1' | 'post-fx2' =
              item.send.insertTap === 'pre-insert'
                ? 'pre-insert'
                : item.send.insertTap === 'post-fx1'
                ? 'post-fx1'
                : 'post-fx2';
            const testKey = item.key === 'fx-bus-1' ? 'fxa' : 'fxb';
            return (
              <div key={item.key} className="flex flex-col items-center gap-[1px]">
                <RotaryKnob
                  label={item.label}
                  value={item.send.gain}
                  min={0}
                  max={1.2}
                  defaultValue={0}
                  step={0.02}
                  capColor={item.cap}
                  size="xs"
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => onFxSendChange?.(item.key, { gain: v })}
                />
                <select
                  aria-label={`Toma ${item.label} canal ${state.id}`}
                  data-testid={`channel-${state.id}-${testKey}-tap-select`}
                  value={tapValue}
                  onChange={(e) =>
                    onFxSendChange?.(item.key, {
                      insertTap: e.target.value as SendInsertTap,
                    })
                  }
                  title="PRE FX: antes de inserts · POST FX1: tras Insert Post EQ 1 · POST FX2: tras Insert Post EQ 2"
                  className="case-select w-full px-0.5 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight text-center"
                >
                  <option value="pre-insert">PRE FX</option>
                  <option value="post-fx1">POST FX1</option>
                  <option value="post-fx2">POST FX2</option>
                </select>
              </div>
            );
          })}
        </div>
      </div>

      {/* Side-by-side PAN + BUS L (1/3) & BUS R (2/4) Record Routing */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full py-[2px] border-b grid grid-cols-[auto_1fr] items-center gap-1"
      >
        <RotaryKnob
          label="PAN"
          value={state.pan}
          min={-1}
          max={1}
          defaultValue={0}
          step={0.04}
          capColor="amber"
          size="xs"
          centerDetent
          formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
          onChange={(v) => patch({ pan: v })}
        />

        {recordingMode === 'sync' ? (
          <div className="w-full flex flex-col gap-[2px] min-w-0">
            <div className="grid grid-cols-2 gap-0.5">
              <button
                type="button"
                disabled={!isBusTargetActive('L', 1) && !canBusL1.allowed}
                title={canBusL1.reason || 'Asignar BUS L → Pista 1'}
                onClick={() => toggleBusL(1)}
                style={
                  isBusTargetActive('L', 1)
                    ? {
                        backgroundColor: 'var(--case-danger)',
                        color: 'var(--case-danger-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : canBusL1.allowed
                    ? undefined
                    : {
                        backgroundColor: 'var(--case-btn-disabled-bg)',
                        color: 'var(--case-btn-disabled-ink)',
                        borderColor: 'var(--case-border-muted)',
                      }
                }
                className={`py-0.25 text-[8px] font-mono font-bold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap ${
                  isBusTargetActive('L', 1)
                    ? 'cursor-pointer'
                    : canBusL1.allowed
                    ? 'case-drawn-btn cursor-pointer'
                    : 'cursor-not-allowed opacity-70'
                }`}
              >
                L → P1
              </button>
              <button
                type="button"
                disabled={!isBusTargetActive('L', 3) && !canBusL3.allowed}
                title={canBusL3.reason || 'Asignar BUS L → Pista 3'}
                onClick={() => toggleBusL(3)}
                style={
                  isBusTargetActive('L', 3)
                    ? {
                        backgroundColor: 'var(--case-danger)',
                        color: 'var(--case-danger-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : canBusL3.allowed
                    ? undefined
                    : {
                        backgroundColor: 'var(--case-btn-disabled-bg)',
                        color: 'var(--case-btn-disabled-ink)',
                        borderColor: 'var(--case-border-muted)',
                      }
                }
                className={`py-0.25 text-[8px] font-mono font-bold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap ${
                  isBusTargetActive('L', 3)
                    ? 'cursor-pointer'
                    : canBusL3.allowed
                    ? 'case-drawn-btn cursor-pointer'
                    : 'cursor-not-allowed opacity-70'
                }`}
              >
                L → P3
              </button>
            </div>
            <div className="grid grid-cols-2 gap-0.5">
              <button
                type="button"
                disabled={!isBusTargetActive('R', 2) && !canBusR2.allowed}
                title={canBusR2.reason || 'Asignar BUS R → Pista 2'}
                onClick={() => toggleBusR(2)}
                style={
                  isBusTargetActive('R', 2)
                    ? {
                        backgroundColor: 'var(--case-danger)',
                        color: 'var(--case-danger-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : canBusR2.allowed
                    ? undefined
                    : {
                        backgroundColor: 'var(--case-btn-disabled-bg)',
                        color: 'var(--case-btn-disabled-ink)',
                        borderColor: 'var(--case-border-muted)',
                      }
                }
                className={`py-0.25 text-[8px] font-mono font-bold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap ${
                  isBusTargetActive('R', 2)
                    ? 'cursor-pointer'
                    : canBusR2.allowed
                    ? 'case-drawn-btn cursor-pointer'
                    : 'cursor-not-allowed opacity-70'
                }`}
              >
                R → P2
              </button>
              <button
                type="button"
                disabled={!isBusTargetActive('R', 4) && !canBusR4.allowed}
                title={canBusR4.reason || 'Asignar BUS R → Pista 4'}
                onClick={() => toggleBusR(4)}
                style={
                  isBusTargetActive('R', 4)
                    ? {
                        backgroundColor: 'var(--case-danger)',
                        color: 'var(--case-danger-ink)',
                        borderColor: 'var(--case-border)',
                      }
                    : canBusR4.allowed
                    ? undefined
                    : {
                        backgroundColor: 'var(--case-btn-disabled-bg)',
                        color: 'var(--case-btn-disabled-ink)',
                        borderColor: 'var(--case-border-muted)',
                      }
                }
                className={`py-0.25 text-[8px] font-mono font-bold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap ${
                  isBusTargetActive('R', 4)
                    ? 'cursor-pointer'
                    : canBusR4.allowed
                    ? 'case-drawn-btn cursor-pointer'
                    : 'cursor-not-allowed opacity-70'
                }`}
              >
                R → P4
              </button>
            </div>
          </div>
        ) : (
          <div className="case-well w-full py-1 px-1 text-center">
            <span
              style={{ color: isChannelRecArmed ? 'var(--case-danger)' : 'var(--case-well-muted)' }}
              className="text-[9px] font-mono font-bold"
            >
              {isChannelRecArmed
                ? `DIRECTO → P${state.id}`
                : fourChOtherArmedCount >= availablePhysicalInputs
                ? `MÁX ${availablePhysicalInputs} IN ACTIVO`
                : `LISTO → P${state.id}`}
            </span>
          </div>
        )}
      </div>

      {/* INDEPENDENT PER-CHANNEL MONITOR SECTION (All Models) */}
      <div
        style={{
          borderColor: 'var(--case-face-divider)',
          backgroundColor: state.monitorEnabled ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.03)',
        }}
        className="w-full py-[2px] px-1 border-b flex items-center justify-between gap-1"
      >
        <div className="flex-1 min-w-0 flex flex-col gap-0.5">
          <button
            type="button"
            aria-pressed={Boolean(state.monitorEnabled)}
            aria-label={`Activar monitoreo de entrada canal ${state.id}`}
            title="Monitoreo directo de entrada externa (no afecta la reproducción TAPE)"
            onClick={() => {
              const nextEnabled = !state.monitorEnabled;
              const currentLevel = state.monitorLevel ?? 0;
              patch({
                monitorEnabled: nextEnabled,
                monitorSource: state.monitorSource === 'input' ? 'input' : 'channel',
                monitorLevel: nextEnabled && currentLevel <= 0.01 ? 0.75 : currentLevel,
              });
            }}
            style={
              state.monitorEnabled
                ? {
                    backgroundColor: 'var(--case-ok)',
                    color: 'var(--case-ok-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`w-full px-1 py-0 text-[7.5px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap cursor-pointer ${
              state.monitorEnabled ? '' : 'case-drawn-btn'
            }`}
          >
            {state.monitorEnabled ? 'MON ON' : 'MON OFF'}
          </button>

          <div
            style={{
              backgroundColor: 'var(--case-well)',
              borderColor: 'var(--case-border)',
            }}
            className="grid grid-cols-2 gap-[1px] w-full rounded-[3px] p-[1px] border"
          >
            {MONITOR_SOURCE_OPTIONS.map((opt) => {
              const normalizedSource: ChannelMonitorSource =
                state.monitorSource === 'input' ? 'input' : 'channel';
              const active = normalizedSource === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  title={opt.title}
                  onClick={() => patch({ monitorSource: opt.value })}
                  style={
                    active
                      ? {
                          backgroundColor: 'var(--case-accent)',
                          color: 'var(--case-accent-ink)',
                        }
                      : { color: 'var(--case-well-muted)' }
                  }
                  className="py-0 text-[6.5px] font-mono font-bold rounded-[2px] transition-colors whitespace-nowrap cursor-pointer leading-tight"
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <RotaryKnob
          label="MON VOL"
          value={state.monitorLevel ?? 0}
          min={0}
          max={1}
          defaultValue={0}
          step={0.02}
          capColor="ivory"
          size="xs"
          disabled={!state.monitorEnabled}
          formatValue={(v) => `${Math.round(v * 100)}%`}
          onChange={(v) => patch({ monitorLevel: v })}
        />
      </div>

      {/* Compact MUTE / SOLO + Linear Fader + Real-Time INPUT LED Meter */}
      <div className="w-full pt-0.5 flex items-start gap-1">
        <div className="flex flex-col justify-between h-[58px] w-[28px] shrink-0">
          <button
            type="button"
            data-testid={`channel-${state.id}-mute-btn`}
            aria-pressed={Boolean(state.mute)}
            aria-label={`Silenciar canal ${state.id}`}
            title={
              state.mute
                ? `Quitar Mute del Canal ${state.id}`
                : `Silenciar Canal ${state.id} (Mute)`
            }
            onClick={() => patch({ mute: !state.mute })}
            style={
              state.mute
                ? {
                    backgroundColor: 'var(--case-danger)',
                    color: 'var(--case-danger-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`w-full h-[27px] text-[6.5px] font-display font-bold tracking-wider rounded-[3px] border transition-colors cursor-pointer leading-none flex items-center justify-center ${
              state.mute ? '' : 'case-drawn-btn'
            }`}
          >
            MUTE
          </button>

          <button
            type="button"
            data-testid={`channel-${state.id}-solo-btn`}
            aria-pressed={Boolean(state.solo)}
            aria-label={`Solo canal ${state.id}`}
            title={
              state.solo
                ? `Desactivar Solo del Canal ${state.id}`
                : `Aislar Canal ${state.id} (Solo)`
            }
            onClick={() => patch({ solo: !state.solo })}
            style={
              state.solo
                ? {
                    backgroundColor: 'var(--case-accent-2)',
                    color: 'var(--case-accent-2-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`w-full h-[27px] text-[6.5px] font-display font-bold tracking-wider rounded-[3px] border transition-colors cursor-pointer leading-none flex items-center justify-center ${
              state.solo ? '' : 'case-drawn-btn'
            }`}
          >
            SOLO
          </button>
        </div>

        <div className="flex-1 min-w-[66px]">
          <LinearFader
            label={`CH ${state.id}`}
            value={state.fader}
            defaultValue={0}
            compact
            onChange={(v) => patch({ fader: v })}
          />
        </div>
        <ChannelInputLedMeter
          channelNumber={state.id}
          initialMeter={inputMeter ?? createIdleStageMeterTelemetry()}
          subscribeLiveTelemetry={subscribeLiveTelemetry}
          fallbackSignalLevel={
            isExternalChannelInput(state.inputSelect) ||
            (Boolean(state.monitorEnabled) && state.monitorSource === 'input')
              ? inputSignalLevel
              : 0
          }
          sourceLabel={
            state.inputSelect === 'off'
              ? 'OFF'
              : state.inputSelect === 'tape'
                ? 'TAPE'
                : selectedDeviceInfo.isVirtual
                  ? 'SINTE'
                  : `EF ${activeInputChannel}`
          }
        />
      </div>
    </section>
  );
});
