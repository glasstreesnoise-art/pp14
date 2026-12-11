import { SparseTapeMedium, TapeDefect } from '../../cassette/Cassette';
import { metersToSampleIndex } from '../../cassette/TapePosition';
import { MonitoringEngine } from '../../engine/MonitoringEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import {
  ChannelMonitorSource,
  isExternalChannelInput,
  MonitoringMode,
  RecordingMode,
} from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { AuxSystem } from '../../mixer/Aux';
import { StereoBusPair } from '../../mixer/Bus';
import { AccessInsertType, MixerChannel } from '../../mixer/Channel';
import { MasterSection } from '../../mixer/Master';
import { TapeCueMixer } from '../../mixer/TapeCue';
import { UniversalRoutingEngine } from '../../routing/UniversalRoutingEngine';
import { UniversalRoutingGraphConfig } from '../../routing/UniversalRoutingTypes';
import type { ChannelMixerState, TransportSnapshot } from '../../session/Session';
import { StereoSamplePair, UniversalProcessorType } from '../effects/UniversalProcessorCatalog';
import { applyTrackCrosstalk, HEAD_CALIBRATION, PermalloyHeadStage } from '../heads/HeadStage';
import { DefectEvaluation, evaluateTapeDefectsAtPosition } from '../noise/TapeDefectProcessor';
import { DbxTypeIIDecoder, DbxTypeIIEncoder } from '../noise-reduction/DbxTypeII';
import { DolbyBDecoder, DolbyBEncoder } from '../noise-reduction/DolbyB';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import {
  ChannelMeterAccumulator,
  ChannelTripleMeterTelemetry,
  copyStageMeterTelemetry,
  createIdleChannelTripleMeterTelemetry,
  createIdleStageMeterTelemetry,
  METER_CALIBRATION,
  StageMeterTelemetry,
  stageMeterTelemetryEqual,
} from '../metering/ChannelMeter';
import { MagneticTapeStage } from './MagneticTapeStage';
import { TapeFormulationId } from './TapeProfiles';

export interface DspBlockContext {
  inputs: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  outputs: [Float32Array, Float32Array]; // Monitor output L/R (or Line Out when monitor matches)
  lineOut?: [Float32Array, Float32Array]; // Optional dedicated stereo Line Out L/R
  trackOutputs?: [Float32Array, Float32Array, Float32Array, Float32Array]; // Optional 4-ch TAPE OUT
  auxOutputs?: [Float32Array, Float32Array]; // Optional stereo AUX SEND OUT
  blockSize: number;
}

export interface KernelTelemetrySnapshot {
  trackLevels: [number, number, number, number];
  masterInputLevelL: number;
  masterInputLevelR: number;
  masterLevelL: number;
  masterLevelR: number;
  channelOverloadLeds: [boolean, boolean, boolean, boolean];
  busOverloadL: boolean;
  busOverloadR: boolean;
  channelMeters: [
    ChannelTripleMeterTelemetry,
    ChannelTripleMeterTelemetry,
    ChannelTripleMeterTelemetry,
    ChannelTripleMeterTelemetry,
  ];
  masterMeters: [StageMeterTelemetry, StageMeterTelemetry];
}

export function createIdleTelemetrySnapshot(): KernelTelemetrySnapshot {
  return {
    trackLevels: [0, 0, 0, 0],
    masterInputLevelL: 0,
    masterInputLevelR: 0,
    masterLevelL: 0,
    masterLevelR: 0,
    channelOverloadLeds: [false, false, false, false],
    busOverloadL: false,
    busOverloadR: false,
    channelMeters: [
      createIdleChannelTripleMeterTelemetry(),
      createIdleChannelTripleMeterTelemetry(),
      createIdleChannelTripleMeterTelemetry(),
      createIdleChannelTripleMeterTelemetry(),
    ],
    masterMeters: [
      createIdleStageMeterTelemetry(),
      createIdleStageMeterTelemetry(),
    ],
  };
}

export function telemetrySnapshotsEqual(
  a: KernelTelemetrySnapshot,
  b: KernelTelemetrySnapshot
): boolean {
  return (
    a.masterInputLevelL === b.masterInputLevelL &&
    a.masterInputLevelR === b.masterInputLevelR &&
    a.masterLevelL === b.masterLevelL &&
    a.masterLevelR === b.masterLevelR &&
    a.busOverloadL === b.busOverloadL &&
    a.busOverloadR === b.busOverloadR &&
    a.trackLevels[0] === b.trackLevels[0] &&
    a.trackLevels[1] === b.trackLevels[1] &&
    a.trackLevels[2] === b.trackLevels[2] &&
    a.trackLevels[3] === b.trackLevels[3] &&
    a.channelOverloadLeds[0] === b.channelOverloadLeds[0] &&
    a.channelOverloadLeds[1] === b.channelOverloadLeds[1] &&
    a.channelOverloadLeds[2] === b.channelOverloadLeds[2] &&
    a.channelOverloadLeds[3] === b.channelOverloadLeds[3] &&
    stageMeterTelemetryEqual(a.masterMeters[0], b.masterMeters[0]) &&
    stageMeterTelemetryEqual(a.masterMeters[1], b.masterMeters[1]) &&
    stageMeterTelemetryEqual(a.channelMeters[0].input, b.channelMeters[0].input) &&
    stageMeterTelemetryEqual(a.channelMeters[0].record, b.channelMeters[0].record) &&
    stageMeterTelemetryEqual(a.channelMeters[0].tapePlayback, b.channelMeters[0].tapePlayback) &&
    stageMeterTelemetryEqual(a.channelMeters[1].input, b.channelMeters[1].input) &&
    stageMeterTelemetryEqual(a.channelMeters[1].record, b.channelMeters[1].record) &&
    stageMeterTelemetryEqual(a.channelMeters[1].tapePlayback, b.channelMeters[1].tapePlayback) &&
    stageMeterTelemetryEqual(a.channelMeters[2].input, b.channelMeters[2].input) &&
    stageMeterTelemetryEqual(a.channelMeters[2].record, b.channelMeters[2].record) &&
    stageMeterTelemetryEqual(a.channelMeters[2].tapePlayback, b.channelMeters[2].tapePlayback) &&
    stageMeterTelemetryEqual(a.channelMeters[3].input, b.channelMeters[3].input) &&
    stageMeterTelemetryEqual(a.channelMeters[3].record, b.channelMeters[3].record) &&
    stageMeterTelemetryEqual(a.channelMeters[3].tapePlayback, b.channelMeters[3].tapePlayback)
  );
}

export function copyTelemetrySnapshot(
  target: KernelTelemetrySnapshot,
  src: KernelTelemetrySnapshot
): KernelTelemetrySnapshot {
  target.trackLevels[0] = src.trackLevels[0];
  target.trackLevels[1] = src.trackLevels[1];
  target.trackLevels[2] = src.trackLevels[2];
  target.trackLevels[3] = src.trackLevels[3];
  target.masterInputLevelL = src.masterInputLevelL;
  target.masterInputLevelR = src.masterInputLevelR;
  target.masterLevelL = src.masterLevelL;
  target.masterLevelR = src.masterLevelR;
  target.channelOverloadLeds[0] = src.channelOverloadLeds[0];
  target.channelOverloadLeds[1] = src.channelOverloadLeds[1];
  target.channelOverloadLeds[2] = src.channelOverloadLeds[2];
  target.channelOverloadLeds[3] = src.channelOverloadLeds[3];
  target.busOverloadL = src.busOverloadL;
  target.busOverloadR = src.busOverloadR;
  for (let ch = 0; ch < 4; ch++) {
    copyStageMeterTelemetry(target.channelMeters[ch].input, src.channelMeters[ch].input);
    copyStageMeterTelemetry(target.channelMeters[ch].record, src.channelMeters[ch].record);
    copyStageMeterTelemetry(target.channelMeters[ch].tapePlayback, src.channelMeters[ch].tapePlayback);
  }
  copyStageMeterTelemetry(target.masterMeters[0], src.masterMeters[0]);
  copyStageMeterTelemetry(target.masterMeters[1], src.masterMeters[1]);
  return target;
}

const MAX_SCRATCH_SAMPLES = 4096;

function makeDefaultChannelState(
  id: 1 | 2 | 3 | 4,
  lowFreqHz = 250,
  highFreqHz = 3000,
  machineId?: string
): ChannelMixerState {
  return {
    id,
    preampModelId: machineId,
    eqModelId: machineId,
    inputSelect: 'tape',
    monitorEnabled: false,
    monitorSource: 'channel',
    monitorLevel: 0,
    trimDb: 0,
    eqLowMidFreqHz: lowFreqHz,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: highFreqHz,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
  };
}

/**
 * Pure TypeScript DOM-free DSP kernel shared across AudioWorklet (realtime),
 * OfflineRenderer, and headless Vitest acceptance tests.
 * Zero heap allocations inside processBlock(); handles arbitrary blockSize <= 4096.
 */
export class Tascam244DspKernel {
  public readonly sampleRate: number;
  public readonly hardwareConfig: PortastudioHardwareConfig;
  private readonly tape: SparseTapeMedium;
  private readonly transport: TransportEngine;

  public readonly channels: [MixerChannel, MixerChannel, MixerChannel, MixerChannel];
  public readonly buses: StereoBusPair;
  public readonly aux: AuxSystem;
  public readonly tapeCue: TapeCueMixer;
  public readonly master: MasterSection;
  public readonly monitoring: MonitoringEngine;
  public readonly routingEngine: UniversalRoutingEngine;

  private readonly dbxEncoders: [DbxTypeIIEncoder, DbxTypeIIEncoder, DbxTypeIIEncoder, DbxTypeIIEncoder];
  private readonly dbxDecoders: [DbxTypeIIDecoder, DbxTypeIIDecoder, DbxTypeIIDecoder, DbxTypeIIDecoder];
  private readonly dolbyEncoders: [DolbyBEncoder, DolbyBEncoder];
  private readonly dolbyDecoders: [DolbyBDecoder, DolbyBDecoder, DolbyBDecoder, DolbyBDecoder];
  private readonly tapeStages: [MagneticTapeStage, MagneticTapeStage, MagneticTapeStage, MagneticTapeStage];
  private readonly headStages: [PermalloyHeadStage, PermalloyHeadStage, PermalloyHeadStage, PermalloyHeadStage];
  // Isolated pre-allocated preview stages for RECORD metering prior to active tape write
  private readonly previewDbxEncoders: [DbxTypeIIEncoder, DbxTypeIIEncoder, DbxTypeIIEncoder, DbxTypeIIEncoder];
  private readonly previewDolbyEncoders: [DolbyBEncoder, DolbyBEncoder];
  private readonly previewTapeStages: [MagneticTapeStage, MagneticTapeStage, MagneticTapeStage, MagneticTapeStage];

  private readonly channelStates: [ChannelMixerState, ChannelMixerState, ChannelMixerState, ChannelMixerState];
  private recordingMode: RecordingMode;
  private availablePhysicalInputs = 4;
  private dbxEnabled: boolean;
  private defects: readonly TapeDefect[] = [];

  // Pre-allocated scratch arrays (zero GC pressure in audio thread)
  private readonly rawTapeBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly crosstalkBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly reproTrackBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly toRecordBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly isArmedLookup: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly effectiveRecActive: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly dolbyEncoderIndexForTrack: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly armedSourceType: ['none' | 'bus-l' | 'bus-r' | 'direct', 'none' | 'bus-l' | 'bus-r' | 'direct', 'none' | 'bus-l' | 'bus-r' | 'direct', 'none' | 'bus-l' | 'bus-r' | 'direct'] = ['none', 'none', 'none', 'none'];
  private readonly inputMeterSampleBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly inputMeterClipBuf: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly recordMeterSampleBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly recordMeterClipBuf: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly adcConsecutiveRailSamples: [number, number, number, number] = [0, 0, 0, 0];
  private readonly inputMeters: [
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
  ];
  private readonly recordMeters: [
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
  ];
  private readonly tapePlaybackMeters: [
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
  ];
  private readonly masterMeterL: ChannelMeterAccumulator;
  private readonly masterMeterR: ChannelMeterAccumulator;
  private readonly masterInsertScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly mainPdcScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly lastRecordSampleIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastRecordSampleVal: [number, number, number, number] = [0, 0, 0, 0];
  private loopCrossfadeTotalSamples = 128;
  private loopCrossfadeRemaining = 0;
  private loopCrossfadeOutExactSample = 0;
  private readonly stepSnapScratch: TransportSnapshot = {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
  private readonly defectScratch: DefectEvaluation = {
    amplitudeGain: 1,
    spacingLossSeverity: 0,
    azimuthLossDb: 0,
    transientThump: 0,
  };
  private readonly crosstalkLin: number;
  private readonly chMonEnabled: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly chMonSource: [
    ChannelMonitorSource,
    ChannelMonitorSource,
    ChannelMonitorSource,
    ChannelMonitorSource,
  ] = ['channel', 'channel', 'channel', 'channel'];
  private readonly chMonTargetLevel: Float64Array = new Float64Array(4);
  private readonly chMonSmoothedLevel: Float64Array = new Float64Array(4);
  private readonly chMonCachedGain: Float64Array = new Float64Array(4);
  private anyChannelMonitorActive = false;
  private readonly channelMuteFlag: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly channelSoloFlag: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private readonly channelActiveGainTarget: Float64Array = new Float64Array([1, 1, 1, 1]);
  private readonly channelActiveGainSmoothed: Float64Array = new Float64Array([1, 1, 1, 1]);
  private hasCachedTelemetry = false;
  private activeTelemetryCacheSlot = 0;
  private readonly telemetryCacheSlots: [KernelTelemetrySnapshot, KernelTelemetrySnapshot] = [
    createIdleTelemetrySnapshot(),
    createIdleTelemetrySnapshot(),
  ];

  constructor(
    sampleRate: number,
    tape: SparseTapeMedium,
    transport: TransportEngine,
    hardwareConfig: PortastudioHardwareConfig = TASCAM_244_HARDWARE_CONFIG
  ) {
    this.sampleRate = sampleRate;
    this.hardwareConfig = hardwareConfig;
    this.tape = tape;
    this.transport = transport;
    this.recordingMode = hardwareConfig.recording.defaultMode;
    this.dbxEnabled =
      hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      hardwareConfig.noiseReduction.enabledByDefault;
    this.crosstalkLin =
      hardwareConfig.heads.crosstalkFloorDb.value < 70
        ? Math.pow(10, -hardwareConfig.heads.crosstalkFloorDb.value / 20)
        : HEAD_CALIBRATION.adjacentCrosstalkLinear.value;
    this.routingEngine = new UniversalRoutingEngine(sampleRate, hardwareConfig.capabilities);

    const isShelvingEq = hardwareConfig.equalizer.topology === 'two-band-shelving';
    const defaultLowHz = isShelvingEq
      ? hardwareConfig.equalizer.lowShelfCornerHz?.value ?? 100
      : 250;
    const defaultHighHz = isShelvingEq
      ? hardwareConfig.equalizer.highShelfCornerHz?.value ?? 10000
      : 3000;

    const hostMachineId = hardwareConfig.identity.machineId;
    this.channelStates = [
      makeDefaultChannelState(1, defaultLowHz, defaultHighHz, hostMachineId),
      makeDefaultChannelState(2, defaultLowHz, defaultHighHz, hostMachineId),
      makeDefaultChannelState(3, defaultLowHz, defaultHighHz, hostMachineId),
      makeDefaultChannelState(4, defaultLowHz, defaultHighHz, hostMachineId),
    ];

    const channelHardware = {
      machineId: hostMachineId,
      preamp: hardwareConfig.preamp,
      equalizer: hardwareConfig.equalizer,
      auxFormat: hardwareConfig.busesAndInserts.auxFormat,
    };

    this.channels = [
      new MixerChannel(sampleRate, this.channelStates[0], channelHardware),
      new MixerChannel(sampleRate, this.channelStates[1], channelHardware),
      new MixerChannel(sampleRate, this.channelStates[2], channelHardware),
      new MixerChannel(sampleRate, this.channelStates[3], channelHardware),
    ];

    this.buses = new StereoBusPair(hardwareConfig.preamp);
    this.aux = new AuxSystem();
    this.tapeCue = new TapeCueMixer();
    this.master = new MasterSection();
    this.monitoring = new MonitoringEngine();

    this.dbxEncoders = [
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
    ];
    this.dbxDecoders = [
      new DbxTypeIIDecoder(sampleRate),
      new DbxTypeIIDecoder(sampleRate),
      new DbxTypeIIDecoder(sampleRate),
      new DbxTypeIIDecoder(sampleRate),
    ];
    this.dolbyEncoders = [new DolbyBEncoder(sampleRate), new DolbyBEncoder(sampleRate)];
    this.dolbyDecoders = [
      new DolbyBDecoder(sampleRate),
      new DolbyBDecoder(sampleRate),
      new DolbyBDecoder(sampleRate),
      new DolbyBDecoder(sampleRate),
    ];
    this.tapeStages = [
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage),
    ];
    this.previewDbxEncoders = [
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
      new DbxTypeIIEncoder(sampleRate),
    ];
    this.previewDolbyEncoders = [new DolbyBEncoder(sampleRate), new DolbyBEncoder(sampleRate)];
    this.previewTapeStages = [
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage),
      new MagneticTapeStage(sampleRate, hardwareConfig.tapeStage),
    ];
    const headParams = {
      nominalSpeedMetersPerSec: hardwareConfig.transport.nominalSpeedCmPerSec.value / 100,
      effectiveGapMeters: hardwareConfig.heads.effectiveGapMeters.value,
      headBumpFreqHz: hardwareConfig.heads.headBumpFreqHz?.value,
      headBumpGainDb: hardwareConfig.heads.headBumpGainDb?.value,
    };
    this.headStages = [
      new PermalloyHeadStage(sampleRate, headParams),
      new PermalloyHeadStage(sampleRate, headParams),
      new PermalloyHeadStage(sampleRate, headParams),
      new PermalloyHeadStage(sampleRate, headParams),
    ];

    this.inputMeters = [
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
    ];
    this.recordMeters = [
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
    ];
    this.tapePlaybackMeters = [
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
      new ChannelMeterAccumulator(sampleRate),
    ];
    this.masterMeterL = new ChannelMeterAccumulator(sampleRate);
    this.masterMeterR = new ChannelMeterAccumulator(sampleRate);

    this.refreshArmedLookup();
  }

  public setUniversalRoutingConfig(config: UniversalRoutingGraphConfig, immediate = false): void {
    this.routingEngine.applyConfig(config, immediate);
  }

  public getUniversalRoutingConfig(): UniversalRoutingGraphConfig {
    return this.routingEngine.getConfig();
  }

  public setChannelState(index: number, next: ChannelMixerState, immediate = false): void {
    if (index < 0 || index > 3) return;
    this.channelStates[index] = { ...next };
    this.channels[index].applyState(next, immediate);
    this.tapeCue.setTrackCue(index, next.tapeCueGain, next.tapeCuePan, immediate);

    const monEnabled = Boolean(next.monitorEnabled);
    const monSource: ChannelMonitorSource =
      next.monitorSource === 'input' ? 'input' : 'channel';
    const monLevel =
      typeof next.monitorLevel === 'number' && Number.isFinite(next.monitorLevel)
        ? Math.max(0, Math.min(1, next.monitorLevel))
        : 0;
    this.chMonEnabled[index] = monEnabled;
    this.chMonSource[index] = monSource;
    this.chMonTargetLevel[index] = monEnabled ? monLevel : 0;
    if (immediate) {
      this.chMonSmoothedLevel[index] = this.chMonTargetLevel[index];
      this.chMonCachedGain[index] =
        this.chMonSmoothedLevel[index] <= 0.005
          ? 0
          : Math.pow(this.chMonSmoothedLevel[index] / 0.7, 1.5);
    }
    this.anyChannelMonitorActive =
      this.chMonEnabled[0] ||
      this.chMonEnabled[1] ||
      this.chMonEnabled[2] ||
      this.chMonEnabled[3] ||
      this.chMonSmoothedLevel[0] > 0 ||
      this.chMonSmoothedLevel[1] > 0 ||
      this.chMonSmoothedLevel[2] > 0 ||
      this.chMonSmoothedLevel[3] > 0;

    this.channelMuteFlag[index] = Boolean(next.mute);
    this.channelSoloFlag[index] = Boolean(next.solo);
    this.refreshChannelMuteTargets(immediate);

    this.refreshArmedLookup();
  }

  private refreshChannelMuteTargets(immediate = false): void {
    const anySolo =
      this.channelSoloFlag[0] ||
      this.channelSoloFlag[1] ||
      this.channelSoloFlag[2] ||
      this.channelSoloFlag[3];
    for (let ch = 0; ch < 4; ch++) {
      const effectivelyMuted =
        this.channelMuteFlag[ch] || (anySolo && !this.channelSoloFlag[ch]);
      const target = effectivelyMuted ? 0 : 1;
      this.channelActiveGainTarget[ch] = target;
      if (immediate) {
        this.channelActiveGainSmoothed[ch] = target;
      }
    }
  }

  public setChannelAccessInsert(index: number, insert: AccessInsertType | UniversalProcessorType): void {
    if (index < 0 || index > 3) return;
    if (insert === 'bypass' || insert === 'hpf-80hz' || insert === 'soft-limiter' || insert === 'warm-tilt') {
      this.channels[index].setAccessInsert(insert as AccessInsertType);
    }
    this.routingEngine.setChannelAccessInsertProcessor(index + 1, insert);
  }

  public setRecordingMode(mode: RecordingMode): void {
    if (!this.hardwareConfig.recording.supportedModes.includes(mode)) {
      this.recordingMode = this.hardwareConfig.recording.defaultMode;
    } else {
      this.recordingMode = mode;
    }
    this.refreshArmedLookup();
  }

  public getRecordingMode(): RecordingMode {
    return this.recordingMode;
  }

  public setAvailablePhysicalInputs(count: number): void {
    this.availablePhysicalInputs = Math.max(0, Math.floor(count));
    this.refreshArmedLookup();
  }

  public setDbxEnabled(enabled: boolean): void {
    if (this.hardwareConfig.noiseReduction.system !== 'dbx-type-ii') {
      this.dbxEnabled = false;
      return;
    }
    this.dbxEnabled = enabled;
  }

  public isDbxEnabled(): boolean {
    return this.dbxEnabled;
  }

  public isDolbyBEnabled(): boolean {
    return (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    );
  }

  public getDolbyHardwareTopology(): { encoderCount: number; decoderCount: number } {
    return {
      encoderCount: this.dolbyEncoders.length,
      decoderCount: this.dolbyDecoders.length,
    };
  }

  public setMonitoringMode(mode: MonitoringMode): void {
    this.monitoring.setMode(mode);
  }

  public setMasterFader(value: number, immediate = false): void {
    this.master.setMasterFader(value, immediate);
  }

  public setAuxReturnGain(value: number, immediate = false): void {
    this.aux.setAuxReturnGain(value, immediate);
  }

  public setPhonesLevel(value: number, immediate = false): void {
    this.monitoring.setPhonesLevel(value, immediate);
  }

  public setCassetteProfile(
    formulationId: TapeFormulationId,
    machineBias = 0.5,
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = []
  ): void {
    this.defects = defects;
    for (let i = 0; i < 4; i++) {
      this.tapeStages[i].configure(formulationId, machineBias, coercivityRetention);
      this.previewTapeStages[i].configure(formulationId, machineBias, coercivityRetention);
    }
  }

  public resetAllDspStates(): void {
    this.dolbyEncoders[0].reset();
    this.dolbyEncoders[1].reset();
    this.previewDolbyEncoders[0].reset();
    this.previewDolbyEncoders[1].reset();
    for (let i = 0; i < 4; i++) {
      this.channels[i].reset();
      this.dbxEncoders[i].reset();
      this.dbxDecoders[i].reset();
      this.dolbyDecoders[i].reset();
      this.tapeStages[i].reset();
      this.previewDbxEncoders[i].reset();
      this.previewTapeStages[i].reset();
      this.headStages[i].reset();
      this.inputMeters[i].reset();
      this.recordMeters[i].reset();
      this.tapePlaybackMeters[i].reset();
      this.inputMeterSampleBuf[i] = 0;
      this.inputMeterClipBuf[i] = false;
      this.recordMeterSampleBuf[i] = 0;
      this.recordMeterClipBuf[i] = false;
      this.adcConsecutiveRailSamples[i] = 0;
      this.lastRecordSampleIdx[i] = -1;
      this.lastRecordSampleVal[i] = 0;
    }
    this.masterMeterL.reset();
    this.masterMeterR.reset();
    this.routingEngine.resetAllStates();
    this.hasCachedTelemetry = false;
  }

  private refreshArmedLookup(): void {
    this.isArmedLookup.fill(false);
    this.armedSourceType.fill('none');
    const resolved = this.hardwareConfig.recording.resolveRouting(
      this.recordingMode,
      this.channelStates,
      this.availablePhysicalInputs
    );
    if (!resolved.valid) return;
    for (let i = 0; i < resolved.assignments.length; i++) {
      const a = resolved.assignments[i];
      this.isArmedLookup[a.trackIndex] = true;
      this.armedSourceType[a.trackIndex] = a.sourceType;
    }
  }

  private getPrimaryTrackVuLevel(ch: number): number {
    const trState = this.transport.getState();
    const isRecordingFocus =
      trState === 'RECORD' ||
      trState === 'RECORD_READY' ||
      trState === 'RECORD_PAUSE' ||
      this.transport.isHeadingToRecord();
    if (isRecordingFocus && this.effectiveRecActive[ch]) {
      return this.recordMeters[ch].getVuLevel();
    }
    if (isExternalChannelInput(this.channelStates[ch].inputSelect)) {
      return this.inputMeters[ch].getVuLevel();
    }
    return this.tapePlaybackMeters[ch].getVuLevel();
  }

  public fillTelemetrySnapshot(target: KernelTelemetrySnapshot): KernelTelemetrySnapshot {
    const invNominal = 1 / NOMINAL_0VU_INTERNAL;
    for (let ch = 0; ch < 4; ch++) {
      this.inputMeters[ch].fillSnapshot(target.channelMeters[ch].input);
      this.recordMeters[ch].fillSnapshot(target.channelMeters[ch].record);
      this.tapePlaybackMeters[ch].fillSnapshot(target.channelMeters[ch].tapePlayback);
      target.trackLevels[ch] = this.getPrimaryTrackVuLevel(ch);
      target.channelOverloadLeds[ch] = this.channels[ch].preamp.isOverloadLedLit();
    }
    this.masterMeterL.fillSnapshot(target.masterMeters[0]);
    this.masterMeterR.fillSnapshot(target.masterMeters[1]);
    target.masterInputLevelL = this.routingEngine.getMasterInputLevelL() * invNominal;
    target.masterInputLevelR = this.routingEngine.getMasterInputLevelR() * invNominal;
    target.masterLevelL = target.masterMeters[0].vu;
    target.masterLevelR = target.masterMeters[1].vu;
    target.busOverloadL = this.buses.isLeftOverloaded();
    target.busOverloadR = this.buses.isRightOverloaded();
    return target;
  }

  private matchesCachedTelemetry(): boolean {
    const c = this.telemetryCacheSlots[this.activeTelemetryCacheSlot];
    const invNominal = 1 / NOMINAL_0VU_INTERNAL;
    for (let ch = 0; ch < 4; ch++) {
      if (
        c.trackLevels[ch] !== this.getPrimaryTrackVuLevel(ch) ||
        c.channelOverloadLeds[ch] !== this.channels[ch].preamp.isOverloadLedLit() ||
        !this.inputMeters[ch].matchesSnapshot(c.channelMeters[ch].input) ||
        !this.recordMeters[ch].matchesSnapshot(c.channelMeters[ch].record) ||
        !this.tapePlaybackMeters[ch].matchesSnapshot(c.channelMeters[ch].tapePlayback)
      ) {
        return false;
      }
    }
    return (
      this.masterMeterL.matchesSnapshot(c.masterMeters[0]) &&
      this.masterMeterR.matchesSnapshot(c.masterMeters[1]) &&
      c.masterInputLevelL === this.routingEngine.getMasterInputLevelL() * invNominal &&
      c.masterInputLevelR === this.routingEngine.getMasterInputLevelR() * invNominal &&
      c.masterLevelL === c.masterMeters[0].vu &&
      c.masterLevelR === c.masterMeters[1].vu &&
      c.busOverloadL === this.buses.isLeftOverloaded() &&
      c.busOverloadR === this.buses.isRightOverloaded()
    );
  }

  public getTelemetrySnapshot(): KernelTelemetrySnapshot {
    if (this.hasCachedTelemetry && this.matchesCachedTelemetry()) {
      return this.telemetryCacheSlots[this.activeTelemetryCacheSlot];
    }
    const nextIdx = 1 - this.activeTelemetryCacheSlot;
    const next = this.fillTelemetrySnapshot(this.telemetryCacheSlots[nextIdx]);
    this.activeTelemetryCacheSlot = nextIdx;
    this.hasCachedTelemetry = true;
    return next;
  }

  public processBlock(ctx: DspBlockContext): void {
    const count = Math.min(MAX_SCRATCH_SAMPLES, ctx.blockSize);
    const outL = ctx.outputs[0];
    const outR = ctx.outputs[1];

    const nominalSpeed = this.hardwareConfig.transport.nominalSpeedCmPerSec.value / 100;
    const eraseLeadMeters = this.hardwareConfig.heads.eraseToRecGapMeters.value;
    const useDbx =
      this.dbxEnabled && this.hardwareConfig.noiseReduction.system === 'dbx-type-ii';
    const useDolbyB =
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault;
    const dtPerSample = 1 / this.sampleRate;

    // External output scale converts internal 0.1 = 0 VU reference up to comfortable Web Audio output
    const internalToAudioScale = 2.5;
    const snap = this.stepSnapScratch;
    const maxRecTracks = Math.max(
      0,
      Math.min(4, this.hardwareConfig.recording.maxSimultaneousRecordings[this.recordingMode] ?? 2)
    );
    let activeRecCount = 0;
    let dolbyEnc0InUse = false;
    let dolbyEnc1InUse = false;
    this.dolbyEncoderIndexForTrack[0] = -1;
    this.dolbyEncoderIndexForTrack[1] = -1;
    this.dolbyEncoderIndexForTrack[2] = -1;
    this.dolbyEncoderIndexForTrack[3] = -1;

    for (let ch = 0; ch < 4; ch++) {
      const want = this.isArmedLookup[ch] || this.routingEngine.isTrackFedByRecordBus(ch + 1);
      if (want && activeRecCount < maxRecTracks) {
        this.effectiveRecActive[ch] = true;
        activeRecCount++;
        if (useDolbyB) {
          const preferBusR =
            this.armedSourceType[ch] === 'bus-r' ||
            (this.armedSourceType[ch] !== 'bus-l' && ch % 2 === 1);
          if (!preferBusR && !dolbyEnc0InUse) {
            this.dolbyEncoderIndexForTrack[ch] = 0;
            dolbyEnc0InUse = true;
          } else if (preferBusR && !dolbyEnc1InUse) {
            this.dolbyEncoderIndexForTrack[ch] = 1;
            dolbyEnc1InUse = true;
          } else if (!dolbyEnc0InUse) {
            this.dolbyEncoderIndexForTrack[ch] = 0;
            dolbyEnc0InUse = true;
          } else if (!dolbyEnc1InUse) {
            this.dolbyEncoderIndexForTrack[ch] = 1;
            dolbyEnc1InUse = true;
          }
        }
      } else {
        this.effectiveRecActive[ch] = false;
      }
    }

    const isRemixMode = this.monitoring.getMode() === 'remix';
    const skipRemixDedup = !isRemixMode || this.routingEngine.hasActiveMasterInserts();

    for (let i = 0; i < count; i++) {
      // Must reset per-sample: routing accumulators (busAccumL/R, masterExtraL/R, trackBusRecAccum)
      // sum multiple within-sample sources via += and cannot be hoisted to block level without
      // bleeding sample n sums into sample n+1.
      this.routingEngine.beginSampleFrame();

      this.transport.stepMotionSample(dtPerSample, snap);
      const wrapOutMeters = this.transport.consumeLoopWrapOutMeters();
      if (wrapOutMeters !== null) {
        const loopCfg = this.transport.getLoopConfig();
        const spanMeters =
          loopCfg.inMeters !== null && loopCfg.outMeters !== null
            ? Math.max(1e-5, loopCfg.outMeters - loopCfg.inMeters)
            : 1;
        const maxSafeXfade = Math.max(
          8,
          Math.floor(((spanMeters / nominalSpeed) * this.sampleRate) / 3)
        );
        this.loopCrossfadeTotalSamples = Math.min(
          Math.max(32, Math.round(this.sampleRate * 0.0025)),
          maxSafeXfade
        );
        this.loopCrossfadeRemaining = this.loopCrossfadeTotalSamples;
        this.loopCrossfadeOutExactSample = (wrapOutMeters / nominalSpeed) * this.sampleRate;
      }

      const isMovingAudio =
        snap.state === 'PLAY' ||
        snap.state === 'RECORD' ||
        snap.state === 'STARTING' ||
        snap.state === 'SETTLING' ||
        snap.state === 'DECELERATING' ||
        snap.state === 'BRAKING';
      const isRecording = snap.state === 'RECORD';

      const exactSamplePos = (snap.positionMeters / nominalSpeed) * this.sampleRate;
      const idx0 = Math.floor(exactSamplePos);
      const frac = exactSamplePos - idx0;
      const eraseSampleIdx = metersToSampleIndex(
        snap.positionMeters + eraseLeadMeters,
        this.sampleRate,
        nominalSpeed
      );

      // 1. Playback from Magnetic Tape -> Defects -> Crosstalk -> Head -> Tape Stage -> Optional DBX Decoder
      const hasDefects = this.defects.length > 0;
      const headMoving = isMovingAudio && snap.headEngagement > 0.04;
      const xfadeActive = this.loopCrossfadeRemaining > 0 && headMoving && !isRecording;
      const xfadeElapsed = xfadeActive
        ? this.loopCrossfadeTotalSamples - this.loopCrossfadeRemaining
        : 0;
      const xfadeAlpha = xfadeActive
        ? 0.5 * (1 - Math.cos((Math.PI * (xfadeElapsed + 1)) / this.loopCrossfadeTotalSamples))
        : 1;
      let anyRawTape = false;
      for (let ch = 0; ch < 4; ch++) {
        const trackRecActive = isRecording && this.effectiveRecActive[ch];
        // In 2-head deck, armed recording track cannot reproduce off-tape simultaneously
        if (headMoving && !trackRecActive) {
          const s0 = this.tape.readSample(ch, idx0);
          const s1 = this.tape.readSample(ch, idx0 + 1);
          let interp = s0 + (s1 - s0) * frac;
          if (xfadeActive) {
            const outExact = this.loopCrossfadeOutExactSample + xfadeElapsed;
            const oIdx = Math.floor(outExact);
            const oFrac = outExact - oIdx;
            const o0 = this.tape.readSample(ch, oIdx);
            const o1 = this.tape.readSample(ch, oIdx + 1);
            const outTail = o0 + (o1 - o0) * oFrac;
            interp = outTail * (1 - xfadeAlpha) + interp * xfadeAlpha;
          }
          if (hasDefects) {
            const def = evaluateTapeDefectsAtPosition(
              this.defects,
              snap.positionMeters,
              (ch + 1) as 1 | 2 | 3 | 4,
              this.defectScratch
            );
            this.rawTapeBuf[ch] = interp * def.amplitudeGain + def.transientThump;
            this.headStages[ch].updateDynamicHeadGeometry(
              snap.headEngagement,
              snap.linearVelocityMetersPerSec,
              def.spacingLossSeverity,
              false,
              def.azimuthLossDb
            );
          } else {
            this.rawTapeBuf[ch] = interp;
            this.headStages[ch].updateDynamicHeadGeometry(
              snap.headEngagement,
              snap.linearVelocityMetersPerSec,
              0,
              false,
              0
            );
          }
          anyRawTape = true;
        } else {
          this.rawTapeBuf[ch] = 0;
        }
      }
      if (this.loopCrossfadeRemaining > 0) {
        this.loopCrossfadeRemaining =
          headMoving && !isRecording ? this.loopCrossfadeRemaining - 1 : 0;
      }

      if (anyRawTape) {
        applyTrackCrosstalk(
          this.rawTapeBuf[0],
          this.rawTapeBuf[1],
          this.rawTapeBuf[2],
          this.rawTapeBuf[3],
          this.crosstalkBuf,
          this.crosstalkLin
        );
      } else {
        this.crosstalkBuf[0] = 0;
        this.crosstalkBuf[1] = 0;
        this.crosstalkBuf[2] = 0;
        this.crosstalkBuf[3] = 0;
      }

      for (let ch = 0; ch < 4; ch++) {
        const trackRecActive = isRecording && this.effectiveRecActive[ch];
        if (headMoving && !trackRecActive) {
          const headOut = this.headStages[ch].processPlaybackSample(this.crosstalkBuf[ch]);
          const tapeAmpOut = this.tapeStages[ch].processPlaybackSample(headOut, true);
          const decoded = useDbx
            ? this.dbxDecoders[ch].processSample(tapeAmpOut)
            : useDolbyB
            ? this.dolbyDecoders[ch].processSample(tapeAmpOut)
            : tapeAmpOut;
          const tapeInserted = this.routingEngine.processTapePlaybackInsert(ch, decoded);
          this.reproTrackBuf[ch] = tapeInserted;
          this.routingEngine.emitIndexedSourceSignal(ch, tapeInserted, tapeInserted, 'mono');
        } else {
          this.reproTrackBuf[ch] = 0;
        }

        if (ctx.trackOutputs) {
          ctx.trackOutputs[ch][i] = this.reproTrackBuf[ch] * internalToAudioScale;
        }
      }

      // 2. Mixer Channels (inputSelect picks mic-line/line vs reproduced tape track vs off) + Universal Inserts/Sends
      let busLSum = 0;
      let busRSum = 0;
      let auxLSum = 0;
      let auxRSum = 0;
      let chMonL = 0;
      let chMonR = 0;
      let chRemixMonSubL = 0;
      let chRemixMonSubR = 0;
      let directCh0 = 0;
      let directCh1 = 0;
      let directCh2 = 0;
      let directCh3 = 0;

      for (let ch = 0; ch < 4; ch++) {
        const mode = this.channelStates[ch].inputSelect;
        const rawAdc = ctx.inputs[ch][i] ?? 0;
        const absAdc = rawAdc < 0 ? -rawAdc : rawAdc;
        if (absAdc >= 0.9995) {
          this.adcConsecutiveRailSamples[ch]++;
        } else {
          this.adcConsecutiveRailSamples[ch] = 0;
        }
        const adcClipped = absAdc >= 1.0001 || this.adcConsecutiveRailSamples[ch] >= 2;
        const extInput = rawAdc * NOMINAL_0VU_INTERNAL;
        const isExt = isExternalChannelInput(mode);
        const rawIn = isExt
          ? extInput
          : mode === 'tape'
          ? this.reproTrackBuf[ch]
          : 0;

        if (isExt) {
          this.routingEngine.emitIndexedSourceSignal(4 + ch, rawIn, rawIn, 'mono');
        }

        const chOut = this.channels[ch].processSample(rawIn, this.routingEngine, ch + 1);
        if (isExt) {
          // Etapa A (INPUT LEVEL): post-asignación física + post-preamp/Trim, pre-EQ/fader/grabación
          const preampedSample = chOut.preFaderPreInsert;
          this.inputMeterSampleBuf[ch] = preampedSample;
          this.inputMeterClipBuf[ch] =
            adcClipped ||
            this.channels[ch].preamp.isOverloadLedLit() ||
            Math.abs(preampedSample) >= METER_CALIBRATION.digital0DbfsInternal;
        } else if (this.chMonEnabled[ch] && this.chMonSource[ch] === 'input') {
          this.inputMeterSampleBuf[ch] = extInput;
          this.inputMeterClipBuf[ch] = adcClipped;
        } else {
          this.inputMeterSampleBuf[ch] = 0;
          this.inputMeterClipBuf[ch] = false;
        }
        const targetActiveGain = this.channelActiveGainTarget[ch];
        if (this.channelActiveGainSmoothed[ch] !== targetActiveGain) {
          const diff = targetActiveGain - this.channelActiveGainSmoothed[ch];
          if (Math.abs(diff) < 1e-13) {
            this.channelActiveGainSmoothed[ch] = targetActiveGain;
          } else {
            this.channelActiveGainSmoothed[ch] += diff * 0.015;
          }
        }
        const chActiveGain = this.channelActiveGainSmoothed[ch];

        busLSum += chOut.busL * chActiveGain;
        busRSum += chOut.busR * chActiveGain;
        auxLSum += chOut.auxL * chActiveGain;
        auxRSum += chOut.auxR * chActiveGain;

        if (this.anyChannelMonitorActive) {
          const targetLvl = this.chMonEnabled[ch] ? this.chMonTargetLevel[ch] : 0;
          if (this.chMonSmoothedLevel[ch] !== targetLvl) {
            const diff = targetLvl - this.chMonSmoothedLevel[ch];
            if (Math.abs(diff) < 1e-13) {
              this.chMonSmoothedLevel[ch] = targetLvl;
            } else {
              this.chMonSmoothedLevel[ch] += diff * 0.015;
            }
            this.chMonCachedGain[ch] =
              this.chMonSmoothedLevel[ch] <= 0.005
                ? 0
                : Math.pow(this.chMonSmoothedLevel[ch] / 0.7, 1.5);
          }
          const srcKind = this.chMonSource[ch];
          if (
            this.chMonEnabled[ch] &&
            !skipRemixDedup &&
            isExt &&
            !this.routingEngine.hasActiveChannelInserts(ch + 1)
          ) {
            chRemixMonSubL += chOut.busL * chActiveGain;
            chRemixMonSubR += chOut.busR * chActiveGain;
          }
          const monGain = this.chMonCachedGain[ch];
          if (monGain > 0) {
            const monSig =
              srcKind === 'input'
                ? extInput
                : isExt
                ? chOut.postEqSample
                : 0;
            const contrib = monSig * monGain * Math.SQRT1_2 * chActiveGain;
            chMonL += contrib;
            chMonR += contrib;
          }
        }

        if (mode !== 'off') {
          this.routingEngine.emitIndexedSourceSignal(
            8 + ch,
            chOut.postEqFaderSample * chActiveGain,
            chOut.postEqFaderSample * chActiveGain,
            'mono',
            chOut.postEqSample * chActiveGain,
            chOut.preFaderPreInsert * chActiveGain,
            chOut.postFaderPreInsert * chActiveGain,
            chOut.postFx1Sample * chActiveGain
          );
        }

        const directSample = this.channelMuteFlag[ch] ? 0 : chOut.directToTrack;
        if (ch === 0) directCh0 = directSample;
        else if (ch === 1) directCh1 = directSample;
        else if (ch === 2) directCh2 = directSample;
        else directCh3 = directSample;
      }

      // 3. Machine Bus L/R + Machine AUX Send -> Universal Routing Graph (Aux/Subgroup/FX Buses + Returns)
      const limitedBuses = this.buses.sumAndLimit(busLSum, busRSum);
      const busLInserted = this.routingEngine.processMachineBusInsert(false, limitedBuses.left);
      const busRInserted = this.routingEngine.processMachineBusInsert(true, limitedBuses.right);

      this.routingEngine.emitIndexedSourceSignal(12, busLInserted, busLInserted, 'mono');
      this.routingEngine.emitIndexedSourceSignal(13, busRInserted, busRInserted, 'mono');
      this.routingEngine.emitIndexedSourceSignal(14, auxLSum, auxRSum, 'stereo');

      // Machine aux-bus insert point affects AUX SEND stream when patched
      this.routingEngine.processMachineAuxInsert(auxLSum, auxRSum, this.masterInsertScratch);
      const auxBusPostL = this.masterInsertScratch.left;
      const auxBusPostR = this.masterInsertScratch.right;

      const univBusOut = this.routingEngine.processUniversalBusesAndReturnsSample();

      // Phase-align direct main bus pair with parallel compensated Subgroup & FX Return branches
      this.routingEngine.compensateMainBusPair(busLInserted, busRInserted, this.mainPdcScratch);

      // Sum Subgroups + FX Returns into Main Stereo Path pre-Master Fader & Master Insert
      const preMasterL =
        this.mainPdcScratch.left + univBusOut.subgroupMasterL + univBusOut.auxReturnL;
      const preMasterR =
        this.mainPdcScratch.right + univBusOut.subgroupMasterR + univBusOut.auxReturnR;
      const masterOut = this.master.processSample(preMasterL, preMasterR);

      // Master Insert Chain (EQ, Limiter, Compressor, Reverb, Saturator, etc.) with Input & Output telemetry
      this.routingEngine.processMasterChainSample(
        masterOut.masterL,
        masterOut.masterR,
        this.masterInsertScratch
      );

      const auxRes = this.aux.processSample(auxBusPostL, auxBusPostR);

      const remixL = this.masterInsertScratch.left + auxRes.auxReturnL;
      const remixR = this.masterInsertScratch.right + auxRes.auxReturnR;

      const lineScale = this.routingEngine.getLineOutputScale();

      if (ctx.lineOut) {
        ctx.lineOut[0][i] = remixL * lineScale * internalToAudioScale;
        ctx.lineOut[1][i] = remixR * lineScale * internalToAudioScale;
      }
      if (ctx.auxOutputs) {
        ctx.auxOutputs[0][i] = auxRes.auxOutL * internalToAudioScale;
        ctx.auxOutputs[1][i] = auxRes.auxOutR * internalToAudioScale;
      }

      // 4. Independent TAPE CUE + Monitor Selection (REMIX / CUE / AUX)
      const cueOut = this.tapeCue.processTracks(
        this.reproTrackBuf[0],
        this.reproTrackBuf[1],
        this.reproTrackBuf[2],
        this.reproTrackBuf[3]
      );

      const mon = this.monitoring.selectMonitorOutputValues(
        remixL * lineScale,
        remixR * lineScale,
        cueOut.cueL,
        cueOut.cueR,
        auxRes.auxOutL + auxRes.auxReturnL + univBusOut.auxReturnL,
        auxRes.auxOutR + auxRes.auxReturnR + univBusOut.auxReturnR
      );

      if (this.anyChannelMonitorActive) {
        const monPhonesGain = this.monitoring.getLastPhonesGain();
        const remixDedupScale = masterOut.masterGain * lineScale * monPhonesGain;
        const baseMonL =
          chRemixMonSubL !== 0 ? mon.outL - chRemixMonSubL * remixDedupScale : mon.outL;
        const baseMonR =
          chRemixMonSubR !== 0 ? mon.outR - chRemixMonSubR * remixDedupScale : mon.outR;
        outL[i] = (baseMonL + chMonL) * internalToAudioScale;
        outR[i] = (baseMonR + chMonR) * internalToAudioScale;
      } else {
        outL[i] = mon.outL * internalToAudioScale;
        outR[i] = mon.outR * internalToAudioScale;
      }

      // 5. Magnetic Recording (Ferrite Erase + Optional DBX/Dolby B Encoder -> Record Amp/Tape Stage -> Permalloy Write)
      // Also meters live armed RECORD level (via isolated preview NR/tape stages) in STOP, RECORD_READY, RECORD_PAUSE, and spin-up into RECORD
      const isRecordPreviewState =
        !isRecording &&
        (snap.state === 'STOP' ||
          snap.state === 'RECORD_READY' ||
          snap.state === 'RECORD_PAUSE' ||
          this.transport.isHeadingToRecord());

      if (isRecording || isRecordPreviewState) {
        const directArr0 = directCh0;
        const directArr1 = directCh1;
        const directArr2 = directCh2;
        const directArr3 = directCh3;

        for (let ch = 0; ch < 4; ch++) {
          if (!this.effectiveRecActive[ch]) {
            this.lastRecordSampleIdx[ch] = -1;
            this.toRecordBuf[ch] = 0;
            this.recordMeterSampleBuf[ch] = 0;
            this.recordMeterClipBuf[ch] = false;
            continue;
          }
          const trackRecFeed = this.routingEngine.getTrackRecordBusContribution(ch + 1);

          let recFeed = trackRecFeed;
          const srcType = this.armedSourceType[ch];
          if (srcType === 'bus-l') recFeed += busLInserted * masterOut.masterGain;
          else if (srcType === 'bus-r') recFeed += busRInserted * masterOut.masterGain;
          else if (srcType === 'direct') {
            recFeed +=
              ch === 0 ? directArr0 : ch === 1 ? directArr1 : ch === 2 ? directArr2 : directArr3;
          }

          let encoded = recFeed;
          const dbxEnc = isRecording ? this.dbxEncoders[ch] : this.previewDbxEncoders[ch];
          const dolbyArr = isRecording ? this.dolbyEncoders : this.previewDolbyEncoders;
          const tapeStg = isRecording ? this.tapeStages[ch] : this.previewTapeStages[ch];

          if (useDbx) {
            encoded = dbxEnc.processSample(recFeed);
          } else if (useDolbyB) {
            const dolbyIdx = this.dolbyEncoderIndexForTrack[ch];
            if (dolbyIdx === 0 || dolbyIdx === 1) {
              encoded = dolbyArr[dolbyIdx].processSample(recFeed);
            }
          }
          const magnetized = tapeStg.processRecordSample(encoded);

          // Etapa B (RECORD LEVEL): señal efectiva inmediatamente antes de escritura en cinta (`magnetized`),
          // reflejando preamp, inserts, EQ, fader, routing, bus L/R + master (en SYNC), codificación NR (DBX/Dolby B) y MagneticTapeStage.
          this.recordMeterSampleBuf[ch] = magnetized;
          const molCeil = tapeStg.getMolCeiling();
          this.recordMeterClipBuf[ch] =
            Math.abs(magnetized) >= molCeil ||
            Math.abs(encoded) >= METER_CALIBRATION.digital0DbfsInternal ||
            Math.abs(recFeed) >= METER_CALIBRATION.digital0DbfsInternal;

          if (isRecording) {
            this.tape.eraseRange(ch, eraseSampleIdx, eraseSampleIdx + 2);
            this.toRecordBuf[ch] = recFeed;

            const prevIdx = this.lastRecordSampleIdx[ch];
            if (prevIdx >= 0 && idx0 > prevIdx + 1 && idx0 - prevIdx <= 8) {
              const span = idx0 - prevIdx;
              const prevVal = this.lastRecordSampleVal[ch];
              for (let k = 1; k < span; k++) {
                const t = k / span;
                this.tape.writeSample(ch, prevIdx + k, prevVal + (magnetized - prevVal) * t);
              }
            }
            this.tape.writeSample(ch, idx0, magnetized);
            this.lastRecordSampleIdx[ch] = idx0;
            this.lastRecordSampleVal[ch] = magnetized;
          } else {
            this.toRecordBuf[ch] = 0;
            this.lastRecordSampleIdx[ch] = -1;
          }
        }
      } else {
        for (let ch = 0; ch < 4; ch++) {
          this.lastRecordSampleIdx[ch] = -1;
          this.toRecordBuf[ch] = 0;
          this.recordMeterSampleBuf[ch] = 0;
          this.recordMeterClipBuf[ch] = false;
        }
      }

      // 6. Real-time Independent Three-Stage + Master Ballistic Meter Tracking
      const reproClipThresh = NOMINAL_0VU_INTERNAL * 2.0; // +6 VU analog repro overload
      for (let ch = 0; ch < 4; ch++) {
        this.inputMeters[ch].processSample(this.inputMeterSampleBuf[ch], this.inputMeterClipBuf[ch]);
        this.recordMeters[ch].processSample(this.recordMeterSampleBuf[ch], this.recordMeterClipBuf[ch]);
        // Etapa C (TAPE PLAYBACK LEVEL): señal leída de pista tras cabezal, etapa de cinta, decodificación NR y insert de reproducción
        const reproSig = this.reproTrackBuf[ch];
        const reproClip =
          Math.abs(reproSig) >= reproClipThresh ||
          Math.abs(reproSig) >= METER_CALIBRATION.digital0DbfsInternal;
        this.tapePlaybackMeters[ch].processSample(reproSig, reproClip);
      }

      this.masterMeterL.processSample(
        remixL,
        this.buses.isLeftOverloaded() || Math.abs(remixL) >= METER_CALIBRATION.digital0DbfsInternal
      );
      this.masterMeterR.processSample(
        remixR,
        this.buses.isRightOverloaded() || Math.abs(remixR) >= METER_CALIBRATION.digital0DbfsInternal
      );
    }
  }
}
