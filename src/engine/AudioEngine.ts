import {
  decodeAudioFileBuffer,
  type AudioBufferDecodeCapable,
  type DecodedAudioFile,
} from '../audio/AudioFileDecoder';
import {
  ImmutableSourceAsset,
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resampleFloat32Sinc,
  StreamingCubicResampler,
} from '../audio/AudioStandard';
import { generateDemoFourTrackSession } from '../audio/demoStems';
import { PortastudioCase } from '../case/PortastudioCase';
import { encodePcmWav } from '../audio/wavEncoder';
import {
  CassetteState,
  createCassetteState,
  SparseTapeMedium,
  TAPE_CHUNK_SAMPLES,
  TapeDefect,
} from '../cassette/Cassette';
import { addPhysicalTapeDefect, applyStorageAging, applyTransportStress } from '../cassette/CassetteAging';
import { CassetteLengthCode, CassetteFormatSpec, isCassetteCompatibleWithMachine } from '../cassette/CassetteFormat';
import {
  base64ToFloat32,
  exportPortableCassettePackage,
  restoreTapeMediumFromChunks,
  SerializedSparseChunk,
  serializeTapeMediumToChunks,
  StoredCassetteBundle,
} from '../cassette/CassetteLibrary';
import {
  analyzeTapeSignalActivity,
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  TrackSignalActivityTuple,
} from '../cassette/TapeActivity';
import { fillReelGeometry, metersToNominalSeconds, nominalSecondsToMeters, ReelGeometry } from '../cassette/TapePosition';
import { DbxTypeIIEncoder } from '../dsp/noise-reduction/DbxTypeII';
import { DolbyBEncoder } from '../dsp/noise-reduction/DolbyB';
import { NOMINAL_0VU_INTERNAL } from '../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../dsp/tape/MagneticTapeStage';
import {
  copyTelemetrySnapshot,
  createIdleTelemetrySnapshot,
  KernelTelemetrySnapshot,
  Tascam244DspKernel,
  telemetrySnapshotsEqual,
} from '../dsp/tape/TapeCoreKernel';
import { TapeFormulationId } from '../dsp/tape/TapeProfiles';
import { UniversalProcessorType, getDefaultParamsForProcessor } from '../dsp/effects/UniversalProcessorCatalog';
import { Machine, MachineCapabilityProfile, MachineId, MonitoringMode, RecordingMode } from '../machines/Machine';
import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import { AccessInsertType } from '../mixer/Channel';
import { sanitizeRoutingGraph, validateRoutingConnection } from '../routing/RoutingGraphValidator';
import {
  createDefaultUniversalRoutingConfig,
  ensureThreeChannelInsertSlots,
} from '../routing/UniversalRoutingEngine';
import {
  cloneUniversalRoutingConfig,
  SendInsertTap,
  UniversalRoutingGraphConfig,
} from '../routing/UniversalRoutingTypes';
import { createExternalStereoSupport, ExternalStereoSupport, StereoTrackPair } from '../session/ExternalMixdown';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
  isExternalChannelInput,
  LoopRangeState,
  normalizeLoadedSession,
  Tascam244Session,
  TransportSnapshot,
} from '../session/Session';
import { renderKernelOffline } from './OfflineRenderer';
import { RecordingEngine } from './RecordingEngine';
import { TransportEngine, transportSnapshotsEqual } from './TransportEngine';
import { WorkletInboundMessage, WorkletOutboundMessage, WorkletTapeChunk } from './WorkletProcessorCore';
import defaultWorkletModuleUrl from './worklets/tascam244Worklet.ts?worker&url';

export type AudioRealtimeBackend = 'uninitialized' | 'audioworklet' | 'scriptprocessor-fallback';

export interface PhysicalInputDescriptor {
  inputChannel: 1 | 2 | 3 | 4;
  webAudioChannelIndex: 0 | 1 | 2 | 3;
  label: string;
  shortLabel: string;
}

export interface AudioInputDeviceInfo {
  deviceId: string;
  label: string;
  channelCount: number;
  connected: boolean;
  isVirtual?: boolean;
  physicalInputs?: PhysicalInputDescriptor[];
}

/**
 * Removes numeric endpoint prefixes injected by Windows WASAPI / Chromium
 * (e.g. "2- PreSonus AudioBox GO", "Predeterminada - 2- PreSonus AudioBox GO",
 * "Línea (2- PreSonus AudioBox GO)") without altering model specs such as "(2-In / 2-Out)".
 */
export function sanitizeAudioDeviceLabel(rawLabel: string): string {
  let cleaned = (rawLabel ?? '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';

  cleaned = cleaned.replace(/^\d+\s*[-–.:]\s+(?=\S)/, '');
  cleaned = cleaned.replace(
    /^((?:predeterminad[ao]|default|comunicaciones|communications)\s*[-–:]\s*)\d+\s*[-–.:]\s+(?=\S)/i,
    '$1'
  );
  cleaned = cleaned.replace(/(\(\s*)\d+\s*[-–.:]\s+(?=\S)/g, '$1');

  return cleaned.replace(/\s+/g, ' ').trim();
}

export function buildPhysicalInputDescriptors(
  channelCount: number,
  isVirtual = false
): PhysicalInputDescriptor[] {
  if (isVirtual) {
    return [
      {
        inputChannel: 1,
        webAudioChannelIndex: 0,
        label: 'Sinte interno',
        shortLabel: 'SINTE',
      },
    ];
  }
  const count = Math.max(1, Math.min(4, Math.floor(channelCount || 2)));
  const descriptors: PhysicalInputDescriptor[] = [];
  for (let i = 1; i <= count; i++) {
    const ch = i as 1 | 2 | 3 | 4;
    descriptors.push({
      inputChannel: ch,
      webAudioChannelIndex: (ch - 1) as 0 | 1 | 2 | 3,
      label: `Entrada física ${ch}`,
      shortLabel: `EF ${ch}`,
    });
  }
  return descriptors;
}

export interface MediaDevicesLike {
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  addEventListener?: (type: 'devicechange', listener: () => void) => void;
  removeEventListener?: (type: 'devicechange', listener: () => void) => void;
}

export interface AudioEngineOptions {
  machineId?: MachineId;
  createAudioContext?: (options?: AudioContextOptions) => AudioContext;
  createWorkletNode?: (ctx: AudioContext, name: string, options?: AudioWorkletNodeOptions) => AudioWorkletNode;
  workletModuleUrl?: string;
  mediaDevices?: MediaDevicesLike;
}

export interface EngineUiSnapshot {
  session: Tascam244Session;
  cassette: CassetteState;
  reelGeometry: ReelGeometry;
  trackSignalActivity: TrackSignalActivityTuple;
  telemetry: KernelTelemetrySnapshot;
  availablePhysicalInputs: number;
  externalSourceMode: 'microphone' | 'test-synth';
  micConnected: boolean;
  micPermissionState: 'granted' | 'prompt' | 'denied' | 'unknown';
  audioInputDevices: AudioInputDeviceInfo[];
  hasEnumeratedAudioDevices: boolean;
  pedalArmed: boolean;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  accessInserts: [
    UniversalProcessorType,
    UniversalProcessorType,
    UniversalProcessorType,
    UniversalProcessorType,
  ];
  universalRouting: UniversalRoutingGraphConfig;
  machineProfile: MachineCapabilityProfile;
  hardwareConfig: PortastudioHardwareConfig;
  audioBackend: AudioRealtimeBackend;
  deviceSampleRate: number;
  projectSampleRate: number;
  pcmBitDepth: 24;
  workletError: string | null;
  audioInputError: string | null;
  loop: LoopRangeState;
  loopError: string | null;
  availableMaterialMeters: number;
}

export type DiagnosticSeverity = 'green' | 'yellow' | 'red';

export type AudioDiagnosticCategory =
  | 'none'
  | 'no-device'
  | 'permission-denied'
  | 'input-silent'
  | 'device-busy'
  | 'device-disconnected'
  | 'audio-engine-error';

export interface AudioOutputDeviceInfo {
  deviceId: string;
  label: string;
}

export interface ChannelConnectionDiagnostic {
  channelIndex: number;
  channelNumber: 1 | 2 | 3 | 4;
  inputSelect: ChannelMixerState['inputSelect'];
  assignedDeviceId: string;
  assignedDeviceLabel: string;
  assignedInputChannel: 1 | 2 | 3 | 4;
  streamConnected: boolean;
  availableDeviceChannels: number;
  liveSignalPeak: number;
  signalVerified: boolean;
  recArmed: boolean;
  armedTracks: Array<1 | 2 | 3 | 4>;
  monitorEnabled: boolean;
  monitorSource: 'channel' | 'input';
  monitorLevel: number;
  status: DiagnosticSeverity;
  statusText: string;
}

export interface ConnectionDiagnosticsSnapshot {
  machineId: MachineId;
  machineName: string;
  overallStatus: DiagnosticSeverity;
  category: AudioDiagnosticCategory;
  summaryText: string;
  actionHint: string;
  environment: {
    secureContext: boolean;
    permissionsPolicyAllowed: boolean;
    mediaDevicesAvailable: boolean;
    permissionState: 'granted' | 'prompt' | 'denied' | 'unknown';
  };
  audioEngine: {
    backend: AudioRealtimeBackend;
    contextState: AudioContextState | 'uninitialized';
    deviceSampleRate: number;
    projectSampleRate: number;
    pcmBitDepth: 24;
    error: string | null;
    status: DiagnosticSeverity;
  };
  detectedInputs: AudioInputDeviceInfo[];
  detectedOutputs: AudioOutputDeviceInfo[];
  hasEnumeratedDevices: boolean;
  micConnected: boolean;
  availablePhysicalInputs: number;
  lastError: string | null;
  channels: [
    ChannelConnectionDiagnostic,
    ChannelConnectionDiagnostic,
    ChannelConnectionDiagnostic,
    ChannelConnectionDiagnostic,
  ];
  outputs: {
    masterFader: number;
    phonesLevel: number;
    auxReturnGain: number;
    monitoringMode: MonitoringMode;
    lineOutStatus: DiagnosticSeverity;
    lineOutNote: string;
    phonesStatus: DiagnosticSeverity;
    phonesNote: string;
    mixdownWavStatus: DiagnosticSeverity;
    mixdownWavNote: string;
  };
}

export interface EngineLiveTelemetry {
  telemetry: KernelTelemetrySnapshot;
  transport: ReturnType<TransportEngine['getSnapshot']>;
  reelGeometry: ReelGeometry;
}

function createInitialTransportSnapshot(): TransportSnapshot {
  return {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
}

function createInitialReelGeometry(): ReelGeometry {
  return {
    supplyRadiusMeters: 0,
    takeUpRadiusMeters: 0,
    supplyAngularVelocityRadPerSec: 0,
    takeUpAngularVelocityRadPerSec: 0,
  };
}

/**
 * Coordinates real-time Web Audio execution (AudioWorklet primary engine running
 * Tascam244DspKernel at 48 kHz, with isolated ScriptProcessorNode fallback only when
 * AudioWorklet is unavailable or fails), physical TransportEngine, RecordingEngine,
 * immutable source assets, Cassette lifecycle, and Offline 24-bit rendering.
 */
export class AudioEngine {
  private readonly caseHost: PortastudioCase;
  private hardwareConfig: PortastudioHardwareConfig;
  private _machine: Machine;
  public readonly recordingEngine: RecordingEngine;

  public get machine(): Machine {
    return this._machine;
  }

  public getHardwareConfig(): PortastudioHardwareConfig {
    return this.hardwareConfig;
  }

  public getCaseContainer(): PortastudioCase {
    return this.caseHost;
  }

  private ctx: AudioContext | null = null;
  private initPromise: Promise<AudioContext> | null = null;
  private workletNode: AudioWorkletNode | null = null;
  // Compatibility fallback node ONLY (never allocated or used when AudioWorklet succeeds)
  private fallbackProcessorNode: ScriptProcessorNode | null = null;
  private fallbackInResamplers: [
    StreamingCubicResampler,
    StreamingCubicResampler,
    StreamingCubicResampler,
    StreamingCubicResampler,
  ] | null = null;
  private fallbackOutResamplerL: StreamingCubicResampler | null = null;
  private fallbackOutResamplerR: StreamingCubicResampler | null = null;
  private fallbackInQueue: [Float32Array, Float32Array, Float32Array, Float32Array] | null = null;
  private fallbackInRingReadIdx: [number, number, number, number] | null = null;
  private fallbackInRingCount: [number, number, number, number] | null = null;
  private fallbackResampIn: [Float32Array, Float32Array, Float32Array, Float32Array] | null = null;
  private fallbackOutL: Float32Array | null = null;
  private fallbackOutR: Float32Array | null = null;
  private fallbackLineOutL: Float32Array | null = null;
  private fallbackLineOutR: Float32Array | null = null;
  private fallbackIdentityInputs: [Float32Array, Float32Array, Float32Array, Float32Array] | null = null;
  private fallbackSilentInput: Float32Array | null = null;

  private inputMerger: ChannelMergerNode | null = null;
  private slotInputGains: [GainNode, GainNode, GainNode, GainNode] | null = null;
  private slotAnalysers: [AnalyserNode, AnalyserNode, AnalyserNode, AnalyserNode] | null = null;
  private analyserScratch: Float32Array<ArrayBuffer> | null = null;
  private deviceStreams = new Map<
    string,
    {
      deviceId: string;
      stream: MediaStream;
      source: MediaStreamAudioSourceNode;
      splitter: ChannelSplitterNode | null;
      channelCount: number;
      listedAtConnect: boolean;
    }
  >();
  private deviceStreamTrackCleanups = new Map<string, () => void>();
  private enumeratedAudioDevices: Array<{ deviceId: string; label: string }> = [];
  private enumeratedOutputDevices: Array<{ deviceId: string; label: string }> = [];
  private hasEnumeratedDeviceLabels = false;
  private hasCompletedEnumeration = false;
  private hasEnumeratedZeroInputs = false;
  private micPermissionState: 'granted' | 'prompt' | 'denied' | 'unknown' = 'unknown';
  private deviceChangeHandler: (() => void) | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micSplitter: ChannelSplitterNode | null = null;
  private micInputGain: GainNode | null = null;
  private testSynthGain: GainNode | null = null;

  private audioBackend: AudioRealtimeBackend = 'uninitialized';
  private deviceSampleRate: number = PROJECT_SAMPLE_RATE;
  private hasWorkletTelemetry = false;
  private readonly idleTelemetry: KernelTelemetrySnapshot = createIdleTelemetrySnapshot();
  // Pre-allocated double-buffered live telemetry slots (zero 30 Hz GC, preserves Object.is transitions for React)
  private readonly telemetrySlots: [KernelTelemetrySnapshot, KernelTelemetrySnapshot] = [
    createIdleTelemetrySnapshot(),
    createIdleTelemetrySnapshot(),
  ];
  private activeTelemetrySlot = 0;
  private fallbackTelemetryScratch: KernelTelemetrySnapshot | null = null;
  private readonly transportSlots: [TransportSnapshot, TransportSnapshot] = [
    createInitialTransportSnapshot(),
    createInitialTransportSnapshot(),
  ];
  private activeTransportSlot = 0;
  private readonly reelGeometrySlots: [ReelGeometry, ReelGeometry] = [
    createInitialReelGeometry(),
    createInitialReelGeometry(),
  ];
  private activeReelGeometrySlot = 0;
  private lastReelPositionMeters = Number.NaN;
  private lastReelTotalLengthMeters = Number.NaN;
  private lastReelVelocityMetersPerSec = Number.NaN;
  private lastReelFormatRef: CassetteFormatSpec | null = null;
  private readonly liveTelemetrySlots: [EngineLiveTelemetry, EngineLiveTelemetry];
  private activeLiveTelemetrySlot = 0;
  private workletError: string | null = null;
  private workletErrorCount = 0;
  private audioInputError: string | null = null;
  private audioEngineError: string | null = null;
  private loopError: string | null = null;
  private lastAudioErrorCategory: AudioDiagnosticCategory = 'none';
  private signalObservedPerChannel: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  private lastSignalPeakPerChannel: [number, number, number, number] = [0, 0, 0, 0];
  private pendingTapeSyncResolvers = new Map<string, () => void>();
  private readonly options: AudioEngineOptions;
  private readonly immutableSources = new Map<string, ImmutableSourceAsset>();

  private session: Tascam244Session;
  private cassette: CassetteState;
  private tape: SparseTapeMedium;
  private transport: TransportEngine;
  // Lazily created ONLY when ScriptProcessorNode fallback is activated (never duplicated under AudioWorklet)
  private kernel: Tascam244DspKernel | null = null;

  private availablePhysicalInputs = 2;
  private externalSourceMode: 'microphone' | 'test-synth' = 'microphone';
  private activeRecordStartMeters: number | null = null;
  private activeRecordTracks: Array<0 | 1 | 2 | 3> = [];
  private activeRecordGen = 1;
  private lastShuttleMeters = 0;
  private auxReturnGainState = 0;
  private auxLoopbackState = false;
  private phonesLevelState = 0;
  private accessInsertsState: [
    UniversalProcessorType,
    UniversalProcessorType,
    UniversalProcessorType,
    UniversalProcessorType,
  ] = ['bypass', 'bypass', 'bypass', 'bypass'];
  private trackSignalActivity: TrackSignalActivityTuple = EMPTY_TRACK_SIGNAL_ACTIVITY;
  private lastLiveTapeSyncMs = 0;

  private onUpdate?: () => void;
  private readonly liveTelemetryListeners = new Set<(live: EngineLiveTelemetry) => void>();

  constructor(onUpdate?: () => void, options: AudioEngineOptions = {}) {
    this.onUpdate = onUpdate;
    this.options = options;
    const sampleRate = PROJECT_SAMPLE_RATE;

    this.caseHost = new PortastudioCase(options.machineId);
    const resolved = this.caseHost.resolveMachine(options.machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine = new RecordingEngine(this.hardwareConfig);

    this.cassette = createCassetteState({
      id: 'cas-demo-1982',
      label: 'SESIÓN 1982 · TDK SA',
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });

    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      sampleRate
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.session = createInitialSessionForMachine({
      id: 'sess-initial-244',
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate,
      title: 'Sesión Demo 1982',
    });

    this.transport.fillSnapshot(this.transportSlots[0]);
    this.transport.fillSnapshot(this.transportSlots[1]);
    fillReelGeometry(
      this.reelGeometrySlots[0],
      this.transportSlots[0].positionMeters,
      this.cassette.totalLengthMeters,
      this.transportSlots[0].linearVelocityMetersPerSec,
      this.hardwareConfig.cassette.defaultFormatSpec
    );
    fillReelGeometry(
      this.reelGeometrySlots[1],
      this.transportSlots[0].positionMeters,
      this.cassette.totalLengthMeters,
      this.transportSlots[0].linearVelocityMetersPerSec,
      this.hardwareConfig.cassette.defaultFormatSpec
    );
    this.lastReelPositionMeters = this.transportSlots[0].positionMeters;
    this.lastReelTotalLengthMeters = this.cassette.totalLengthMeters;
    this.lastReelVelocityMetersPerSec = this.transportSlots[0].linearVelocityMetersPerSec;
    this.lastReelFormatRef = this.hardwareConfig.cassette.defaultFormatSpec;
    this.liveTelemetrySlots = [
      {
        telemetry: this.idleTelemetry,
        transport: this.transportSlots[0],
        reelGeometry: this.reelGeometrySlots[0],
      },
      {
        telemetry: this.idleTelemetry,
        transport: this.transportSlots[0],
        reelGeometry: this.reelGeometrySlots[0],
      },
    ];

    this.seedDemoCassetteContent();
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase();

    const md = this.getMediaDevicesApi();
    if (md?.enumerateDevices) {
      void this.refreshAudioInputDevices();
    }
    if (md?.addEventListener) {
      this.deviceChangeHandler = () => {
        void this.refreshAudioInputDevices();
      };
      md.addEventListener('devicechange', this.deviceChangeHandler);
    }
  }

  private persistCurrentWorkspaceToCase(): void {
    this.session.transport = this.transport.getSnapshot();
    this.session.auxReturnGain = this.auxReturnGainState;
    this.session.auxLoopback = this.auxLoopbackState;
    this.session.phonesLevel = this.phonesLevelState;
    this.caseHost.saveWorkspace({
      machineId: this.hardwareConfig.identity.machineId,
      hardwareConfig: this.hardwareConfig,
      machine: this._machine,
      cassette: this.cassette,
      tape: this.tape,
      session: this.session,
      transportSnapshot: this.session.transport,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      availablePhysicalInputs: this.availablePhysicalInputs,
      externalSourceMode: this.externalSourceMode,
      immutableSources: this.immutableSources,
    });
  }

  private createActiveRecordNrEncoder(): { processSample: (x: number) => number } | null {
    if (
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled
    ) {
      return new DbxTypeIIEncoder(this.session.sampleRate);
    }
    if (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    ) {
      return new DolbyBEncoder(this.session.sampleRate);
    }
    return null;
  }

  private seedDemoCassetteContent(): void {
    const stems = generateDemoFourTrackSession(this.session.sampleRate);

    const endMeters = nominalSecondsToMeters(
      stems[0].length / this.session.sampleRate,
      this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec
    );
    const useDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled;
    const useDolby =
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault;

    let trackWriteBuf = new Float32Array(stems[0].length);
    for (let ch = 0; ch < 4; ch++) {
      const encoder = this.createActiveRecordNrEncoder();
      const tapeStage = new MagneticTapeStage(this.session.sampleRate, this.hardwareConfig.tapeStage);
      tapeStage.configure(this.cassette.formulationId, 0.5, 1.0);

      const src = stems[ch];
      if (trackWriteBuf.length < src.length) {
        trackWriteBuf = new Float32Array(src.length);
      }
      for (let i = 0; i < src.length; i++) {
        // Scale demo stems into 0 VU nominal (0.1) -> optional NR encode -> print onto TDK SA tape
        const nominalSample = src[i] * NOMINAL_0VU_INTERNAL;
        const encoded = encoder ? encoder.processSample(nominalSample) : nominalSample;
        trackWriteBuf[i] = tapeStage.processRecordSample(encoded);
      }
      this.tape.writeBlock(ch, 0, trackWriteBuf, src.length);

      this.recordingEngine.commitRecordedRegion({
        session: this.session,
        cassette: this.cassette,
        trackIndex: ch as 0 | 1 | 2 | 3,
        startMeters: 0,
        endMeters,
        generation: 1,
        recordingLevel: 0,
        dbxEnabled: useDbx,
        eraseState: 'clean',
        operationType: 'record',
      });

      this.session.mixer.channels[ch] = {
        ...this.session.mixer.channels[ch],
        inputSelect: 'tape',
        trimDb: 0,
        eqLowMidGainDb: 0,
        eqMidHighGainDb: 0,
        auxMode: 'off',
        auxGain: 0,
        auxPan: 0,
        fader: 0,
        pan: 0,
        tapeCueGain: 0,
        tapeCuePan: 0,
      };
    }

    // Clear seed history clutter so session starts clean
    this.session.history = [
      {
        id: 'op-init-demo',
        timestampIso: new Date().toISOString(),
        type: 'insert-cassette',
        detail: useDbx
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con DBX) insertado.'
          : useDolby
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby B) insertado.'
          : 'Cassette TDK SA C-60 (4 pistas grabadas sin NR) insertado.',
      },
    ];
    this.recomputeTrackSignalActivity();
  }

  private recomputeTrackSignalActivity(): void {
    this.trackSignalActivity = analyzeTapeSignalActivity({
      tape: this.tape,
      nominalSpeedMetersPerSec:
        this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      sampleRate: this.session.sampleRate,
      tracks: this.session.tracks,
    });
  }

  private ensureUniversalRouting(): UniversalRoutingGraphConfig {
    if (!this.session.universalRouting) {
      this.session.universalRouting = createDefaultUniversalRoutingConfig(
        this.machine.capabilities
      );
    } else {
      ensureThreeChannelInsertSlots(this.session.universalRouting, this.machine.capabilities);
    }
    return this.session.universalRouting;
  }

  private syncAccessStateFromRouting(): void {
    const routing = this.ensureUniversalRouting();
    for (let i = 0; i < 4; i++) {
      const chNum = i + 1;
      const conn = routing.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-preamp`
      );
      let activeType: UniversalProcessorType = 'bypass';
      if (conn && conn.enabled && !conn.chainBypassed && conn.processorSlotIds?.length) {
        for (const sid of conn.processorSlotIds) {
          const slot = routing.processorSlots.find((s) => s.id === sid);
          if (slot && !slot.bypassed && slot.processorType !== 'bypass') {
            activeType = slot.processorType;
            break;
          }
        }
      } else {
        const legacySlot = routing.processorSlots.find((s) => s.id === `slot-ch${chNum}-access`);
        if (legacySlot && !legacySlot.bypassed) {
          activeType = legacySlot.processorType;
        }
      }
      this.accessInsertsState[i] = activeType;
    }
  }

  public subscribeLiveTelemetry(cb: (live: EngineLiveTelemetry) => void): () => void {
    this.liveTelemetryListeners.add(cb);
    return () => {
      this.liveTelemetryListeners.delete(cb);
    };
  }

  private resetCachedLiveTelemetry(): void {
    this.hasWorkletTelemetry = false;
    this.lastReelFormatRef = null;
  }

  private commitTelemetrySnapshot(src: KernelTelemetrySnapshot): KernelTelemetrySnapshot {
    const cur = this.telemetrySlots[this.activeTelemetrySlot];
    if (telemetrySnapshotsEqual(cur, src)) {
      return cur;
    }
    const nextIdx = 1 - this.activeTelemetrySlot;
    const next = this.telemetrySlots[nextIdx];
    copyTelemetrySnapshot(next, src);
    this.activeTelemetrySlot = nextIdx;
    return next;
  }

  private syncTransportSlot(): TransportSnapshot {
    const cur = this.transportSlots[this.activeTransportSlot];
    if (this.transport.equalsSnapshot(cur)) {
      return cur;
    }
    const nextIdx = 1 - this.activeTransportSlot;
    const next = this.transportSlots[nextIdx];
    this.transport.fillSnapshot(next);
    this.activeTransportSlot = nextIdx;
    return next;
  }

  private syncReelGeometrySlot(tSnap: TransportSnapshot): ReelGeometry {
    const cur = this.reelGeometrySlots[this.activeReelGeometrySlot];
    const totalLen = this.cassette.totalLengthMeters;
    const fmt = this.hardwareConfig.cassette.defaultFormatSpec;
    if (
      this.lastReelFormatRef === fmt &&
      this.lastReelTotalLengthMeters === totalLen &&
      this.lastReelPositionMeters === tSnap.positionMeters &&
      this.lastReelVelocityMetersPerSec === tSnap.linearVelocityMetersPerSec
    ) {
      return cur;
    }
    const nextIdx = 1 - this.activeReelGeometrySlot;
    const next = this.reelGeometrySlots[nextIdx];
    fillReelGeometry(
      next,
      tSnap.positionMeters,
      totalLen,
      tSnap.linearVelocityMetersPerSec,
      fmt
    );
    this.lastReelFormatRef = fmt;
    this.lastReelTotalLengthMeters = totalLen;
    this.lastReelPositionMeters = tSnap.positionMeters;
    this.lastReelVelocityMetersPerSec = tSnap.linearVelocityMetersPerSec;
    if (
      cur.supplyRadiusMeters === next.supplyRadiusMeters &&
      cur.takeUpRadiusMeters === next.takeUpRadiusMeters &&
      cur.supplyAngularVelocityRadPerSec === next.supplyAngularVelocityRadPerSec &&
      cur.takeUpAngularVelocityRadPerSec === next.takeUpAngularVelocityRadPerSec
    ) {
      return cur;
    }
    this.activeReelGeometrySlot = nextIdx;
    return next;
  }

  private getActiveTelemetrySnapshot(): KernelTelemetrySnapshot {
    if (this.audioBackend === 'audioworklet' && this.hasWorkletTelemetry) {
      return this.telemetrySlots[this.activeTelemetrySlot];
    }
    if (this.kernel) {
      if (!this.fallbackTelemetryScratch) {
        this.fallbackTelemetryScratch = createIdleTelemetrySnapshot();
      }
      this.kernel.fillTelemetrySnapshot(this.fallbackTelemetryScratch);
      return this.commitTelemetrySnapshot(this.fallbackTelemetryScratch);
    }
    return this.idleTelemetry;
  }

  public getLiveTelemetry(): EngineLiveTelemetry {
    const transport = this.syncTransportSlot();
    const telemetry = this.getActiveTelemetrySnapshot();
    const reelGeometry = this.syncReelGeometrySlot(transport);
    const curLive = this.liveTelemetrySlots[this.activeLiveTelemetrySlot];
    if (
      curLive.telemetry === telemetry &&
      curLive.transport === transport &&
      curLive.reelGeometry === reelGeometry
    ) {
      return curLive;
    }
    const nextIdx = 1 - this.activeLiveTelemetrySlot;
    const nextLive = this.liveTelemetrySlots[nextIdx];
    nextLive.telemetry = telemetry;
    nextLive.transport = transport;
    nextLive.reelGeometry = reelGeometry;
    this.activeLiveTelemetrySlot = nextIdx;
    return nextLive;
  }

  private emitLiveTelemetry(): void {
    if (this.liveTelemetryListeners.size === 0) return;
    const payload = this.getLiveTelemetry();
    for (const cb of this.liveTelemetryListeners) {
      cb(payload);
    }
  }

  private notifyAllListeners(): void {
    this.onUpdate?.();
    this.emitLiveTelemetry();
  }

  private postWorkletMessage(msg: WorkletInboundMessage): void {
    if (this.workletNode && this.audioBackend === 'audioworklet') {
      try {
        if (
          (msg.type === 'initState' || msg.type === 'loadTapeChunks') &&
          msg.binaryChunks &&
          msg.binaryChunks.length > 0
        ) {
          const transfers: ArrayBuffer[] = [];
          for (let i = 0; i < msg.binaryChunks.length; i++) {
            transfers.push(msg.binaryChunks[i].data.buffer as ArrayBuffer);
          }
          this.workletNode.port.postMessage(msg, transfers);
        } else {
          this.workletNode.port.postMessage(msg);
        }
      } catch {
        // Ignore postMessage on detached port during teardown
      }
    }
  }

  private extractBinaryChunksForWorklet(trackIndices?: readonly number[]): WorkletTapeChunk[] {
    const out: WorkletTapeChunk[] = [];
    const tracks = trackIndices ?? [0, 1, 2, 3];
    for (let k = 0; k < tracks.length; k++) {
      const t = tracks[k];
      if (t < 0 || t > 3) continue;
      for (const chunkId of this.tape.getAllocatedChunkIds(t)) {
        const start = chunkId * TAPE_CHUNK_SAMPLES;
        const len = Math.min(TAPE_CHUNK_SAMPLES, this.tape.totalSamplesPerTrack - start);
        if (len <= 0) continue;
        const data = new Float32Array(len);
        this.tape.readBlock(t, start, data, len);
        out.push({ trackIndex: t, chunkId, data });
      }
    }
    return out;
  }

  private buildInitStateMessage(
    includeTapeChunks = true,
    preserveTape = false
  ): Extract<WorkletInboundMessage, { type: 'initState' }> {
    return {
      type: 'initState',
      machineId: this.hardwareConfig.identity.machineId,
      totalLengthMeters: this.cassette.totalLengthMeters,
      channels: this.session.mixer.channels.map((c) => ({ ...c })),
      recordingMode: this.session.recordingMode,
      monitoringMode: this.session.monitoringMode,
      dbxEnabled: this.session.mixer.dbxGlobalEnabled,
      masterFader: this.session.mixer.masterFader,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      availablePhysicalInputs: this.availablePhysicalInputs,
      cassetteProfile: {
        formulationId: this.cassette.formulationId,
        biasOffset: 0.5,
        coercivityRetention: this.cassette.magneticState.coercivityRetention,
        defects: [...this.cassette.defects],
      },
      transportSnapshot: this.transport.getSnapshot(),
      loop: this.getNormalizedSessionLoop(),
      universalRouting: this.ensureUniversalRouting(),
      preserveTape,
      binaryChunks: includeTapeChunks ? this.extractBinaryChunksForWorklet() : undefined,
    };
  }

  private applySerializedChunksToTape(
    chunks?: readonly SerializedSparseChunk[],
    binaryChunks?: readonly WorkletTapeChunk[]
  ): void {
    if (binaryChunks && binaryChunks.length > 0) {
      for (let i = 0; i < binaryChunks.length; i++) {
        const c = binaryChunks[i];
        this.tape.writeOwnedChunk(c.trackIndex, c.chunkId, c.data);
      }
    }
    if (chunks && chunks.length > 0) {
      for (let i = 0; i < chunks.length; i++) {
        const c = chunks[i];
        const data = base64ToFloat32(c.base64Float32);
        this.tape.writeOwnedChunk(c.trackIndex, c.chunkId, data);
      }
    }
  }

  private handleWorkletOutboundMessage(msg: WorkletOutboundMessage): void {
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'ready':
        this.deviceSampleRate = msg.deviceSampleRate;
        return;

      case 'telemetry': {
        const prevPos = this.transport.getPositionMeters();
        this.commitTelemetrySnapshot(msg.telemetry);
        this.hasWorkletTelemetry = true;
        this.transport.restoreSnapshot(msg.transport);
        const syncedTransport = this.syncTransportSlot();
        this.session.transport = syncedTransport;
        this.cassette.currentPositionMeters = syncedTransport.positionMeters;

        const deltaMeters = Math.abs(syncedTransport.positionMeters - prevPos);
        if (
          syncedTransport.state === 'FAST_FORWARD' ||
          syncedTransport.state === 'REWIND' ||
          syncedTransport.state === 'ZERO_RETURN'
        ) {
          this.lastShuttleMeters += deltaMeters;
          if (this.lastShuttleMeters > 1.0) {
            applyTransportStress(this.cassette, this.lastShuttleMeters, false);
            this.lastShuttleMeters = 0;
          }
        }

        const isEngagingOrRecording =
          syncedTransport.state === 'RECORD' ||
          syncedTransport.state === 'STARTING' ||
          syncedTransport.state === 'SETTLING';
        if (this.activeRecordStartMeters !== null && !isEngagingOrRecording) {
          this.finalizeActiveRecordingRegion(syncedTransport.positionMeters);
        } else if (
          this.activeRecordStartMeters !== null &&
          syncedTransport.state === 'RECORD'
        ) {
          const now = Date.now();
          if (now - this.lastLiveTapeSyncMs >= 450) {
            this.lastLiveTapeSyncMs = now;
            this.postWorkletMessage({ type: 'requestTapeSync', full: false });
          }
        }
        this.emitLiveTelemetry();
        return;
      }

      case 'tapeSync':
        this.applySerializedChunksToTape(msg.chunks, msg.binaryChunks);
        this.transport.restoreSnapshot(msg.transport);
        this.session.transport = msg.transport;
        this.recomputeTrackSignalActivity();
        this.onUpdate?.();
        if (msg.requestId) {
          const resolver = this.pendingTapeSyncResolvers.get(msg.requestId);
          if (resolver) {
            this.pendingTapeSyncResolvers.delete(msg.requestId);
            resolver();
          }
        }
        return;

      case 'error':
        this.workletErrorCount = msg.errorCount;
        this.workletError = msg.message;
        this.onUpdate?.();
        return;
    }
  }

  public async syncWorkletTapeToMain(full = false, timeoutMs = 400): Promise<void> {
    if (!this.workletNode || this.audioBackend !== 'audioworklet') return;
    const requestId = `sync-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingTapeSyncResolvers.delete(requestId);
        resolve();
      }, timeoutMs);
      this.pendingTapeSyncResolvers.set(requestId, () => {
        clearTimeout(timer);
        resolve();
      });
      this.postWorkletMessage({ type: 'requestTapeSync', requestId, full });
    });
  }

  private ensureLocalKernelSynced(immediate = true): Tascam244DspKernel {
    if (!this.kernel) {
      this.kernel = new Tascam244DspKernel(
        this.session.sampleRate || PROJECT_SAMPLE_RATE,
        this.tape,
        this.transport,
        this.hardwareConfig
      );
      this.applySessionStateToLocalKernel(immediate);
    }
    return this.kernel;
  }

  private applySessionStateToLocalKernel(immediate = false): void {
    if (!this.kernel) return;
    this.kernel.setRecordingMode(this.session.recordingMode);
    this.kernel.setMonitoringMode(this.session.monitoringMode);
    this.kernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
    this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
    this.kernel.setAvailablePhysicalInputs(this.availablePhysicalInputs);
    this.kernel.setCassetteProfile(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    this.kernel.setAuxReturnGain(this.auxReturnGainState, immediate);
    this.kernel.aux.setLoopbackEnabled(this.auxLoopbackState);
    this.kernel.setPhonesLevel(this.phonesLevelState, immediate);
    const routing = this.ensureUniversalRouting();
    this.kernel.setUniversalRoutingConfig(routing, immediate);
    for (let i = 0; i < 4; i++) {
      this.kernel.setChannelState(i, this.session.mixer.channels[i], immediate);
    }
  }

  private syncSessionToKernel(
    immediate = false,
    tapeSyncMode: 'full' | 'tracks' | 'none' = 'full',
    modifiedTracks?: readonly number[]
  ): void {
    const routing = this.ensureUniversalRouting();
    this.session.universalRouting = sanitizeRoutingGraph(
      this.machine.capabilities,
      cloneUniversalRoutingConfig(routing)
    ).config;
    this.syncAccessStateFromRouting();
    const curLoop = this.getNormalizedSessionLoop();
    this.transport.setLoopConfig(curLoop.enabled, curLoop.inMeters, curLoop.outMeters);

    if (this.kernel) {
      this.applySessionStateToLocalKernel(immediate);
    }

    if (this.workletNode && this.audioBackend === 'audioworklet') {
      if (tapeSyncMode === 'full') {
        this.postWorkletMessage(this.buildInitStateMessage(true, false));
      } else if (tapeSyncMode === 'none') {
        this.postWorkletMessage(this.buildInitStateMessage(false, true));
      } else {
        this.postWorkletMessage(this.buildInitStateMessage(false, true));
        if (modifiedTracks && modifiedTracks.length > 0) {
          for (let i = 0; i < modifiedTracks.length; i++) {
            this.postWorkletMessage({
              type: 'eraseTrackRange',
              trackIndex: modifiedTracks[i],
              startSample: 0,
              endSample: this.tape.totalSamplesPerTrack,
              residualAttenuation: 0,
            });
          }
          const trackChunks = this.extractBinaryChunksForWorklet(modifiedTracks);
          if (trackChunks.length > 0) {
            this.postWorkletMessage({
              type: 'loadTapeChunks',
              totalLengthMeters: this.cassette.totalLengthMeters,
              binaryChunks: trackChunks,
              replaceExisting: false,
            });
          }
        }
      }
    }
  }

  private createWebAudioContext(): AudioContext {
    if (this.options.createAudioContext) {
      try {
        return this.options.createAudioContext({ sampleRate: PROJECT_SAMPLE_RATE });
      } catch {
        return this.options.createAudioContext();
      }
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    try {
      return new AudioCtx({ sampleRate: PROJECT_SAMPLE_RATE });
    } catch {
      return new AudioCtx();
    }
  }

  /**
   * Primary real-time path: initializes AudioWorkletProcessor module & node
   * executing Tascam244DspKernel at 48,000 Hz without duplicating DSP.
   */
  private async attachAudioWorkletProcessor(ctx: AudioContext): Promise<void> {
    if (!ctx.audioWorklet) {
      throw new Error('AudioWorklet API no disponible en este AudioContext.');
    }
    const workletUrl = this.options.workletModuleUrl ?? defaultWorkletModuleUrl;
    await ctx.audioWorklet.addModule(workletUrl);

    const nodeOptions: AudioWorkletNodeOptions = {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 4,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
    };
    const node = this.options.createWorkletNode
      ? this.options.createWorkletNode(ctx, 'tascam-244-processor', nodeOptions)
      : new AudioWorkletNode(ctx, 'tascam-244-processor', nodeOptions);

    this.workletNode = node;
    this.audioBackend = 'audioworklet';
    this.workletError = null;

    node.port.onmessage = (ev: MessageEvent<WorkletOutboundMessage>) => {
      this.handleWorkletOutboundMessage(ev.data);
    };

    node.onprocessorerror = () => {
      this.workletErrorCount += 1;
      this.workletError = 'Fallo en el hilo de AudioWorklet; cambiando a compatibilidad ScriptProcessor.';
      if (this.workletNode) {
        try {
          this.workletNode.disconnect();
        } catch {
          // ignore
        }
        this.workletNode = null;
      }
      if (this.ctx && !this.fallbackProcessorNode) {
        this.attachScriptProcessorFallback(this.ctx);
      }
      this.onUpdate?.();
    };

    if (this.inputMerger) {
      this.inputMerger.connect(node);
    }
    node.connect(ctx.destination);
    this.postWorkletMessage(this.buildInitStateMessage(true));
  }

  /**
   * Compatibility fallback ONLY (separated from the primary AudioWorklet path).
   * Invoked exclusively when AudioWorklet is unsupported or fails to initialize.
   * Uses StreamingCubicResampler when device sample rate differs from 48,000 Hz so pitch/speed remain locked.
   */
  private attachScriptProcessorFallback(ctx: AudioContext): void {
    const blockLen = 1024;
    const FALLBACK_IN_RING_CAP = 8192;
    const FALLBACK_IN_RING_MASK = FALLBACK_IN_RING_CAP - 1;
    const processor = ctx.createScriptProcessor(blockLen, 4, 2);
    this.fallbackProcessorNode = processor;
    this.audioBackend = 'scriptprocessor-fallback';
    const localKernel = this.ensureLocalKernelSynced(true);

    const deviceRate = ctx.sampleRate || PROJECT_SAMPLE_RATE;
    const isIdentityRate = Math.abs(deviceRate - PROJECT_SAMPLE_RATE) < 0.5;
    if (isIdentityRate) {
      const zeroBuf = new Float32Array(blockLen);
      this.fallbackSilentInput = zeroBuf;
      this.fallbackIdentityInputs = [zeroBuf, zeroBuf, zeroBuf, zeroBuf];
      this.fallbackInResamplers = null;
      this.fallbackOutResamplerL = null;
      this.fallbackOutResamplerR = null;
      this.fallbackInQueue = null;
      this.fallbackInRingReadIdx = null;
      this.fallbackInRingCount = null;
      this.fallbackResampIn = null;
      this.fallbackOutL = null;
      this.fallbackOutR = null;
      this.fallbackLineOutL = new Float32Array(blockLen);
      this.fallbackLineOutR = new Float32Array(blockLen);
    } else {
      this.fallbackIdentityInputs = null;
      this.fallbackSilentInput = null;
      this.fallbackInResamplers = [
        new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE),
        new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE),
        new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE),
        new StreamingCubicResampler(deviceRate, PROJECT_SAMPLE_RATE),
      ];
      this.fallbackOutResamplerL = new StreamingCubicResampler(PROJECT_SAMPLE_RATE, deviceRate);
      this.fallbackOutResamplerR = new StreamingCubicResampler(PROJECT_SAMPLE_RATE, deviceRate);
      this.fallbackInQueue = [
        new Float32Array(FALLBACK_IN_RING_CAP),
        new Float32Array(FALLBACK_IN_RING_CAP),
        new Float32Array(FALLBACK_IN_RING_CAP),
        new Float32Array(FALLBACK_IN_RING_CAP),
      ];
      this.fallbackInRingReadIdx = [0, 0, 0, 0];
      this.fallbackInRingCount = [2, 2, 2, 2];
      this.fallbackResampIn = [
        new Float32Array(4096),
        new Float32Array(4096),
        new Float32Array(4096),
        new Float32Array(4096),
      ];
      this.fallbackOutL = new Float32Array(4096);
      this.fallbackOutR = new Float32Array(4096);
      this.fallbackLineOutL = new Float32Array(4096);
      this.fallbackLineOutR = new Float32Array(4096);
    }

    if (this.inputMerger) {
      this.inputMerger.connect(processor);
    }
    processor.connect(ctx.destination);

    let fallbackSamplesSinceTelemetry = 0;
    let fallbackSamplesSinceActivity = 0;
    const fallbackTelemetryIntervalSamples = Math.max(512, Math.floor(deviceRate / 30));
    const fallbackActivityIntervalSamples = Math.max(4096, Math.floor(deviceRate * 0.45));
    let lastFallbackEmittedLive: EngineLiveTelemetry | null = null;
    let lastFallbackTransportState = this.transport.getState();

    processor.onaudioprocess = (ev) => {
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.getChannelData(1);
      const blockSize = outL.length;
      const inCount = ev.inputBuffer.numberOfChannels;

      const activeKernel = this.kernel ?? localKernel;
      const prevPos = this.transport.getPositionMeters();
      if (
        isIdentityRate ||
        !this.fallbackOutResamplerL ||
        !this.fallbackOutResamplerR ||
        !this.fallbackInResamplers ||
        !this.fallbackInQueue ||
        !this.fallbackInRingReadIdx ||
        !this.fallbackInRingCount ||
        !this.fallbackResampIn ||
        !this.fallbackOutL ||
        !this.fallbackOutR
      ) {
        let silent = this.fallbackSilentInput;
        if (!silent || silent.length < blockSize) {
          silent = new Float32Array(blockSize);
          this.fallbackSilentInput = silent;
        }
        let identityInputs = this.fallbackIdentityInputs;
        if (!identityInputs) {
          identityInputs = [silent, silent, silent, silent];
          this.fallbackIdentityInputs = identityInputs;
        }
        for (let ch = 0; ch < 4; ch++) {
          if (ch < inCount) {
            const chData = ev.inputBuffer.getChannelData(ch);
            identityInputs[ch] = chData.length >= blockSize ? chData : silent;
          } else {
            identityInputs[ch] = silent;
          }
        }
        if (!this.fallbackLineOutL || this.fallbackLineOutL.length < blockSize) {
          this.fallbackLineOutL = new Float32Array(Math.max(blockSize, 1024));
          this.fallbackLineOutR = new Float32Array(Math.max(blockSize, 1024));
        }
        const fbLineL = this.fallbackLineOutL;
        const fbLineR = this.fallbackLineOutR!;
        activeKernel.processBlock({
          inputs: identityInputs,
          outputs: [outL, outR],
          lineOut: [fbLineL, fbLineR],
          blockSize,
        });
        if (
          activeKernel.monitoring.getMode() === 'remix' &&
          activeKernel.monitoring.getTargetPhonesLevel() <= 0.005 &&
          activeKernel.monitoring.getLastPhonesGain() <= 1e-4
        ) {
          for (let i = 0; i < blockSize; i++) {
            outL[i] += fbLineL[i];
            outR[i] += fbLineR[i];
          }
        }
      } else {
        const neededInternal = this.fallbackOutResamplerL.computeRequiredInputAdvance(blockSize);
        void this.fallbackOutResamplerR.computeRequiredInputAdvance(blockSize);
        if (this.fallbackOutL.length < neededInternal) {
          const grownCap = Math.max(neededInternal * 2, this.fallbackOutL.length * 2);
          this.fallbackOutL = new Float32Array(grownCap);
          this.fallbackOutR = new Float32Array(grownCap);
          this.fallbackLineOutL = new Float32Array(grownCap);
          this.fallbackLineOutR = new Float32Array(grownCap);
          this.fallbackResampIn = [
            new Float32Array(grownCap),
            new Float32Array(grownCap),
            new Float32Array(grownCap),
            new Float32Array(grownCap),
          ];
        }

        for (let ch = 0; ch < 4; ch++) {
          const q = this.fallbackInQueue[ch];
          const ringCap = q.length;
          const ringMask = ringCap - 1;
          let readIdx = this.fallbackInRingReadIdx[ch];
          let qCount = this.fallbackInRingCount[ch];
          const srcCh = ch < inCount ? ev.inputBuffer.getChannelData(ch) : null;

          if (qCount + blockSize <= ringCap) {
            const writeIdx = (readIdx + qCount) & ringMask;
            const firstLen = Math.min(blockSize, ringCap - writeIdx);
            if (srcCh && srcCh.length >= blockSize) {
              q.set(srcCh.subarray(0, firstLen), writeIdx);
              if (firstLen < blockSize) {
                q.set(srcCh.subarray(firstLen, blockSize), 0);
              }
            } else {
              const avail = srcCh ? Math.min(blockSize, srcCh.length) : 0;
              if (avail > 0 && srcCh) {
                const copyFirst = Math.min(avail, firstLen);
                q.set(srcCh.subarray(0, copyFirst), writeIdx);
                if (copyFirst < avail) {
                  q.set(srcCh.subarray(copyFirst, avail), 0);
                }
              }
              if (avail < blockSize) {
                const zeroStart = (writeIdx + avail) & ringMask;
                const zeroCount = blockSize - avail;
                const zeroFirst = Math.min(zeroCount, ringCap - zeroStart);
                q.fill(0, zeroStart, zeroStart + zeroFirst);
                if (zeroFirst < zeroCount) {
                  q.fill(0, 0, zeroCount - zeroFirst);
                }
              }
            }
            qCount += blockSize;
          }

          const reqIn = this.fallbackInResamplers[ch].computeRequiredInputAdvance(neededInternal);
          const pullCount = Math.min(reqIn, qCount);
          this.fallbackInResamplers[ch].processBlock(
            q,
            pullCount,
            this.fallbackResampIn[ch],
            neededInternal,
            readIdx,
            ringMask
          );
          readIdx = (readIdx + pullCount) & ringMask;
          this.fallbackInRingReadIdx[ch] = readIdx;
          this.fallbackInRingCount[ch] = qCount - pullCount;
        }
        if (neededInternal > 0) {
          if (!this.fallbackLineOutL || this.fallbackLineOutL.length < neededInternal) {
            this.fallbackLineOutL = new Float32Array(Math.max(neededInternal, 4096));
            this.fallbackLineOutR = new Float32Array(Math.max(neededInternal, 4096));
          }
          const fbLineL = this.fallbackLineOutL;
          const fbLineR = this.fallbackLineOutR!;
          activeKernel.processBlock({
            inputs: this.fallbackResampIn,
            outputs: [this.fallbackOutL, this.fallbackOutR],
            lineOut: [fbLineL, fbLineR],
            blockSize: neededInternal,
          });
          if (
            activeKernel.monitoring.getMode() === 'remix' &&
            activeKernel.monitoring.getTargetPhonesLevel() <= 0.005 &&
            activeKernel.monitoring.getLastPhonesGain() <= 1e-4
          ) {
            for (let i = 0; i < neededInternal; i++) {
              this.fallbackOutL[i] += fbLineL[i];
              this.fallbackOutR[i] += fbLineR[i];
            }
          }
        }
        this.fallbackOutResamplerL.processBlock(this.fallbackOutL, neededInternal, outL, blockSize);
        this.fallbackOutResamplerR.processBlock(this.fallbackOutR, neededInternal, outR, blockSize);
      }

      const nextSnap = this.syncTransportSlot();
      this.session.transport = nextSnap;
      this.cassette.currentPositionMeters = nextSnap.positionMeters;

      const deltaMeters = Math.abs(nextSnap.positionMeters - prevPos);
      if (nextSnap.state === 'FAST_FORWARD' || nextSnap.state === 'REWIND' || nextSnap.state === 'ZERO_RETURN') {
        this.lastShuttleMeters += deltaMeters;
        if (this.lastShuttleMeters > 1.0) {
          applyTransportStress(this.cassette, this.lastShuttleMeters, false);
          this.lastShuttleMeters = 0;
        }
      }

      const isEngagingOrRecording =
        nextSnap.state === 'RECORD' ||
        nextSnap.state === 'STARTING' ||
        nextSnap.state === 'SETTLING';
      if (this.activeRecordStartMeters !== null && !isEngagingOrRecording) {
        this.finalizeActiveRecordingRegion(nextSnap.positionMeters);
        fallbackSamplesSinceActivity = 0;
        this.onUpdate?.();
      } else if (nextSnap.state === 'RECORD' && this.activeRecordStartMeters !== null) {
        fallbackSamplesSinceActivity += blockSize;
        if (fallbackSamplesSinceActivity >= fallbackActivityIntervalSamples) {
          fallbackSamplesSinceActivity = 0;
          this.recomputeTrackSignalActivity();
          this.onUpdate?.();
        }
      }

      fallbackSamplesSinceTelemetry += blockSize;
      const stateChanged = nextSnap.state !== lastFallbackTransportState;
      if (stateChanged || fallbackSamplesSinceTelemetry >= fallbackTelemetryIntervalSamples) {
        fallbackSamplesSinceTelemetry = 0;
        lastFallbackTransportState = nextSnap.state;
        if (this.liveTelemetryListeners.size > 0) {
          const live = this.getLiveTelemetry();
          if (stateChanged || live !== lastFallbackEmittedLive) {
            lastFallbackEmittedLive = live;
            for (const cb of this.liveTelemetryListeners) {
              cb(live);
            }
          }
        }
      }
    };
  }

  private getMediaDevicesApi(): MediaDevicesLike | undefined {
    if (this.options.mediaDevices) return this.options.mediaDevices;
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      return navigator.mediaDevices as unknown as MediaDevicesLike;
    }
    return undefined;
  }

  private async refreshMicPermissionState(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
    try {
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        const status = await navigator.permissions.query({
          name: 'microphone' as PermissionName,
        });
        if (status?.state === 'granted' || status?.state === 'prompt' || status?.state === 'denied') {
          this.micPermissionState = status.state;
          return status.state;
        }
      }
    } catch {
      // Headless / Firefox / mocks may not support querying 'microphone'
    }
    return this.micPermissionState;
  }

  private handleUnexpectedDeviceDisconnect(deviceId: string, labelHint?: string): void {
    const entry = this.deviceStreams.get(deviceId);
    if (!entry) return;
    const label =
      labelHint ||
      this.enumeratedAudioDevices.find((d) => d.deviceId === deviceId)?.label ||
      `Interfaz (${deviceId})`;
    this.disconnectDeviceStreamEntry(deviceId, entry);
    this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
    this.rebuildInputRoutingMatrix();
    this.lastAudioErrorCategory = 'device-disconnected';
    this.audioInputError = `Dispositivo de audio desconectado (${label}). Reconectá la interfaz USB y volvé a pulsar "Conectar / Detectar Placa".`;
    this.onUpdate?.();
  }

  public async refreshAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
    await this.refreshMicPermissionState();
    const md = this.getMediaDevicesApi();
    if (!md?.enumerateDevices) {
      return this.listAudioInputDevices();
    }
    try {
      const all = await md.enumerateDevices();
      const audioInputs = all.filter((d) => d.kind === 'audioinput');
      const audioOutputs = all.filter((d) => d.kind === 'audiooutput');
      this.hasCompletedEnumeration = true;
      this.hasEnumeratedZeroInputs = audioInputs.length === 0;
      this.enumeratedAudioDevices = audioInputs.map((d) => ({
        deviceId: d.deviceId,
        label: sanitizeAudioDeviceLabel(d.label ?? ''),
      }));
      this.enumeratedOutputDevices = audioOutputs.map((d) => ({
        deviceId: d.deviceId,
        label: sanitizeAudioDeviceLabel(d.label ?? '') || `Salida (${d.deviceId.slice(0, 8)})`,
      }));
      this.hasEnumeratedDeviceLabels = this.enumeratedAudioDevices.some((d) => d.label.length > 0);

      // Detect active USB interfaces that ended or disappeared on devicechange
      for (const [devId, entry] of Array.from(this.deviceStreams.entries())) {
        const tracks = entry.stream.getAudioTracks?.() ?? [];
        const endedTrack = tracks.length > 0 && tracks.every((t) => t.readyState === 'ended');
        const vanishedFromList =
          entry.listedAtConnect &&
          devId !== 'default' &&
          !audioInputs.some((d) => d.deviceId === devId);
        if (endedTrack || vanishedFromList || this.hasEnumeratedZeroInputs) {
          this.handleUnexpectedDeviceDisconnect(devId);
        }
      }

      this.onUpdate?.();
    } catch {
      // Ignore enumeration rejection in headless/sandbox environments
    }
    return this.listAudioInputDevices();
  }

  public listAudioInputDevices(): AudioInputDeviceInfo[] {
    const devices: AudioInputDeviceInfo[] = [];
    const seen = new Set<string>();

    const defaultEntry = this.enumeratedAudioDevices.find((d) => d.deviceId === 'default');
    const defaultStream = this.deviceStreams.get('default');
    const firstConnectedStream = this.deviceStreams.values().next().value as
      | { channelCount: number }
      | undefined;
    const defaultChannels = defaultStream?.channelCount ?? firstConnectedStream?.channelCount ?? 2;

    const defaultLabel = defaultEntry?.label
      ? sanitizeAudioDeviceLabel(defaultEntry.label)
      : 'Placa predeterminada del sistema';

    devices.push({
      deviceId: 'default',
      label: defaultLabel,
      channelCount: defaultChannels,
      connected: Boolean(defaultStream) || this.deviceStreams.size > 0,
      physicalInputs: buildPhysicalInputDescriptors(defaultChannels, false),
    });
    seen.add('default');

    for (const d of this.enumeratedAudioDevices) {
      if (!d.deviceId || seen.has(d.deviceId)) continue;
      seen.add(d.deviceId);
      const activeStream = this.deviceStreams.get(d.deviceId);
      const channels = activeStream?.channelCount ?? 2;
      const sanitizedLabel =
        sanitizeAudioDeviceLabel(d.label) || `Interfaz de audio (${d.deviceId.slice(0, 8)})`;
      devices.push({
        deviceId: d.deviceId,
        label: sanitizedLabel,
        channelCount: channels,
        connected: Boolean(activeStream),
        physicalInputs: buildPhysicalInputDescriptors(channels, false),
      });
    }

    // Preserve any active non-default stream even if enumerateDevices hasn't listed it yet
    for (const [devId, entry] of this.deviceStreams.entries()) {
      if (!seen.has(devId)) {
        seen.add(devId);
        devices.push({
          deviceId: devId,
          label: `Interfaz (${devId.slice(0, 8)})`,
          channelCount: entry.channelCount,
          connected: true,
          physicalInputs: buildPhysicalInputDescriptors(entry.channelCount, false),
        });
      }
    }

    devices.push({
      deviceId: 'test-synth',
      label: 'Sinte de prueba interno',
      channelCount: 1,
      connected: true,
      isVirtual: true,
      physicalInputs: buildPhysicalInputDescriptors(1, true),
    });

    return devices;
  }

  public rebuildInputRoutingMatrix(): void {
    if (!this.ctx || !this.inputMerger || !this.slotInputGains) return;

    const safeDisconnect = (node: AudioNode | null | undefined) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    };

    safeDisconnect(this.testSynthGain);
    for (const entry of this.deviceStreams.values()) {
      if (entry.splitter) {
        safeDisconnect(entry.splitter);
      } else {
        safeDisconnect(entry.source);
      }
    }

    for (let slotIdx = 0; slotIdx < 4; slotIdx++) {
      const ch = this.session.mixer.channels[slotIdx];
      const targetGain = this.slotInputGains[slotIdx];
      const devId = ch?.audioInputDeviceId ?? 'default';
      const inCh = Math.max(1, Math.min(4, ch?.audioInputChannel ?? 1));

      if (devId === 'test-synth' || (devId === 'default' && this.externalSourceMode === 'test-synth')) {
        this.testSynthGain?.connect(targetGain);
        continue;
      }

      const streamEntry =
        this.deviceStreams.get(devId) ??
        (devId === 'default' ? this.deviceStreams.values().next().value : undefined);

      if (!streamEntry) continue;

      if (streamEntry.splitter) {
        if (inCh <= streamEntry.channelCount) {
          const outIdx = Math.min(streamEntry.splitter.numberOfOutputs - 1, inCh - 1);
          streamEntry.splitter.connect(targetGain, outIdx, 0);
        }
      } else if (inCh === 1) {
        streamEntry.source.connect(targetGain);
      }
    }
  }

  public getChannelInputSignalLevels(): [number, number, number, number] {
    const out: [number, number, number, number] = [0, 0, 0, 0];
    const hasDspTelemetry = this.hasWorkletTelemetry || this.kernel !== null;
    const activeTel = hasDspTelemetry ? this.getActiveTelemetrySnapshot() : null;

    if (this.slotAnalysers && this.ctx && this.ctx.state === 'running') {
      if (!this.analyserScratch) {
        this.analyserScratch = new Float32Array(new ArrayBuffer(256 * 4));
      }
      const buf = this.analyserScratch;
      const hasRealStream =
        this.micStream !== null ||
        this.deviceStreams.size > 0;
      for (let i = 0; i < 4; i++) {
        const analyser = this.slotAnalysers[i];
        let peak = 0;
        if (analyser && typeof analyser.getFloatTimeDomainData === 'function') {
          analyser.getFloatTimeDomainData(buf);
          for (let s = 0; s < buf.length; s++) {
            const a = Math.abs(buf[s]);
            if (a > peak) peak = a;
          }
        }
        const dspPeak = activeTel
          ? activeTel.channelMeters[i].input.instant * NOMINAL_0VU_INTERNAL
          : 0;
        const resolvedPeak = Math.max(peak, dspPeak);
        out[i] = resolvedPeak;
        this.lastSignalPeakPerChannel[i] = resolvedPeak;
        const devId = this.session.mixer.channels[i]?.audioInputDeviceId ?? 'default';
        if (resolvedPeak > 0.002 && (hasRealStream || devId === 'test-synth')) {
          this.signalObservedPerChannel[i] = true;
        }
      }
      return out;
    }

    if (activeTel) {
      for (let i = 0; i < 4; i++) {
        out[i] = activeTel.channelMeters[i].input.instant * NOMINAL_0VU_INTERNAL;
        this.lastSignalPeakPerChannel[i] = out[i];
      }
    }
    return out;
  }

  public async ensureAudioContext(): Promise<AudioContext> {
    if (this.ctx) {
      if (this.initPromise) {
        await this.initPromise;
      }
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      return this.ctx;
    }

    if (this.initPromise) {
      const ctx = await this.initPromise;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      return ctx;
    }

    this.initPromise = (async () => {
      const ctx = this.createWebAudioContext();
      this.ctx = ctx;
      this.deviceSampleRate = ctx.sampleRate || PROJECT_SAMPLE_RATE;

      this.inputMerger = ctx.createChannelMerger(4);
      try {
        this.inputMerger.channelInterpretation = 'discrete';
      } catch {
        // Ignore on minimal Web Audio mocks
      }
      const gains: [GainNode, GainNode, GainNode, GainNode] = [
        ctx.createGain(),
        ctx.createGain(),
        ctx.createGain(),
        ctx.createGain(),
      ];
      this.slotInputGains = gains;
      this.micInputGain = gains[0];
      this.testSynthGain = ctx.createGain();

      const hasAnalyser = typeof ctx.createAnalyser === 'function';
      const analysers: [AnalyserNode, AnalyserNode, AnalyserNode, AnalyserNode] | null = hasAnalyser
        ? [ctx.createAnalyser(), ctx.createAnalyser(), ctx.createAnalyser(), ctx.createAnalyser()]
        : null;
      this.slotAnalysers = analysers;

      for (let i = 0; i < 4; i++) {
        try {
          gains[i].channelCount = 1;
          gains[i].channelCountMode = 'explicit';
          gains[i].channelInterpretation = 'discrete';
        } catch {
          // Ignore on minimal Web Audio mocks
        }
        gains[i].connect(this.inputMerger, 0, i);
        if (analysers) {
          analysers[i].fftSize = 256;
          gains[i].connect(analysers[i]);
        }
      }
      this.rebuildInputRoutingMatrix();

      try {
        await this.attachAudioWorkletProcessor(ctx);
      } catch {
        // Explicit fallback ONLY when AudioWorklet cannot be loaded or is unsupported
        this.attachScriptProcessorFallback(ctx);
      }
      return ctx;
    })();

    try {
      const ctx = await this.initPromise;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      this.audioEngineError = null;
      if (this.lastAudioErrorCategory === 'audio-engine-error') {
        this.lastAudioErrorCategory = 'none';
      }
      return ctx;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? 'Error desconocido de Web Audio');
      this.audioEngineError = `Error al inicializar el motor de audio: ${msg}`;
      this.lastAudioErrorCategory = 'audio-engine-error';
      this.onUpdate?.();
      throw err;
    } finally {
      this.initPromise = null;
    }
  }

  private canCreateAudioContextInEnv(): boolean {
    if (this.options.createAudioContext) return true;
    if (typeof window === 'undefined') return false;
    const w = window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
    return Boolean(w.AudioContext || w.webkitAudioContext);
  }

  private disconnectDeviceStreamEntry(
    deviceId: string,
    entry: {
      deviceId: string;
      stream: MediaStream;
      source: MediaStreamAudioSourceNode;
      splitter: ChannelSplitterNode | null;
      channelCount: number;
    }
  ): void {
    const trackCleanup = this.deviceStreamTrackCleanups.get(deviceId);
    if (trackCleanup) {
      try {
        trackCleanup();
      } catch {
        // ignore
      }
      this.deviceStreamTrackCleanups.delete(deviceId);
    }
    try {
      entry.splitter?.disconnect();
    } catch {
      // ignore
    }
    try {
      entry.source.disconnect();
    } catch {
      // ignore
    }
    entry.stream.getTracks?.().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    if (this.micStream === entry.stream) {
      this.micStream = null;
      this.micSource = null;
      this.micSplitter = null;
    }
    for (let i = 0; i < 4; i++) {
      const slotDev = this.session.mixer.channels[i]?.audioInputDeviceId ?? 'default';
      if (slotDev === deviceId || this.deviceStreams.size <= 1) {
        this.signalObservedPerChannel[i] = false;
        this.lastSignalPeakPerChannel[i] = 0;
      }
    }
    this.deviceStreams.delete(deviceId);
  }

  private recomputeAvailablePhysicalInputs(): number {
    if (this.deviceStreams.size === 0) {
      return 2;
    }
    let highestCh = 0;
    let liveCount = 0;
    for (const [devId, entry] of Array.from(this.deviceStreams.entries())) {
      const tracks = entry.stream.getAudioTracks?.() ?? [];
      const hasLive =
        tracks.length === 0 ||
        tracks.some((t) => !t.readyState || t.readyState === 'live');
      if (!hasLive) {
        this.disconnectDeviceStreamEntry(devId, entry);
        continue;
      }
      liveCount += 1;
      if (entry.channelCount > highestCh) {
        highestCh = entry.channelCount;
      }
    }
    if (liveCount === 0) {
      return 2;
    }
    return Math.max(1, Math.min(4, Math.max(highestCh, liveCount)));
  }

  private applyAvailablePhysicalInputsCount(nextCount: number): void {
    const clamped = Math.max(1, Math.min(4, Math.floor(nextCount)));
    this.availablePhysicalInputs = clamped;
    this.kernel?.setAvailablePhysicalInputs(clamped);
    this.postWorkletMessage({
      type: 'availablePhysicalInputs',
      value: clamped,
    });
  }

  private checkAudioCaptureEnvironment(): string | null {
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      return 'Contexto no seguro (HTTP): el navegador exige HTTPS o localhost para acceder a la placa de audio.';
    }
    if (typeof document !== 'undefined') {
      const docPolicy = document as unknown as {
        permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
        featurePolicy?: { allowsFeature?: (name: string) => boolean };
      };
      const allowedByPolicy =
        docPolicy.permissionsPolicy?.allowsFeature?.('microphone') ??
        docPolicy.featurePolicy?.allowsFeature?.('microphone');
      if (allowedByPolicy === false) {
        return 'Acceso bloqueado por Permissions-Policy del contenedor/iframe (microphone deshabilitado). Abrí la aplicación fuera del iframe restringido o habilitá allow="microphone".';
      }
    }
    return null;
  }

  private isFatalDeviceAccessError(err: unknown): boolean {
    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (
      name === 'NotAllowedError' ||
      name === 'PermissionDeniedError' ||
      name === 'SecurityError' ||
      name === 'NotFoundError' ||
      name === 'DevicesNotFoundError' ||
      name === 'NotReadableError' ||
      name === 'TrackStartError' ||
      name === 'AbortError'
    ) {
      return true;
    }
    return /permission denied|notallowed|dismissed|security|requested device not found/i.test(msg);
  }

  private isPermissionOrSecurityError(err: unknown): boolean {
    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return (
      name === 'NotAllowedError' ||
      name === 'PermissionDeniedError' ||
      name === 'SecurityError' ||
      /permission denied|notallowed|dismissed|security/i.test(msg)
    );
  }

  private async diagnoseAudioPermissionError(
    err: unknown
  ): Promise<{ message: string; category: AudioDiagnosticCategory }> {
    const envBlock = this.checkAudioCaptureEnvironment();
    if (envBlock) return { message: envBlock, category: 'permission-denied' };

    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');

    if (/permission denied by system/i.test(msg)) {
      this.micPermissionState = 'denied';
      return {
        category: 'permission-denied',
        message:
          'Permiso denegado por el sistema ("Permission denied by system"). Windows/macOS o el contenedor está bloqueando el micrófono para el navegador. En Windows: Configuración → Privacidad y seguridad → Micrófono → activá "Acceso al micrófono" y "Permitir que las aplicaciones de escritorio accedan al micrófono" (en macOS: Ajustes del Sistema → Privacidad y seguridad → Micrófono). Luego recargá la página y volvé a pulsar "Conectar / Detectar Placa".',
      };
    }

    if (this.isPermissionOrSecurityError(err)) {
      const permState = await this.refreshMicPermissionState();

      if (/dismissed/i.test(msg)) {
        return {
          category: 'permission-denied',
          message:
            'Ventana de permiso cerrada sin autorizar el micrófono. Volvé a pulsar "Conectar / Detectar Placa" y elegí "Permitir".',
        };
      }
      if (permState === 'denied' || /permission denied/i.test(msg)) {
        this.micPermissionState = 'denied';
        return {
          category: 'permission-denied',
          message:
            'Permiso de micrófono denegado en el navegador para este sitio. Hacé clic en el icono de candado/permisos junto a la URL, habilitá "Micrófono: Permitir", recargá y volvé a pulsar "Conectar / Detectar Placa".',
        };
      }
      return {
        category: 'permission-denied',
        message: `Acceso al micrófono bloqueado por permisos del navegador o del iframe (${msg || name || 'NotAllowedError'}).`,
      };
    }

    if (
      name === 'NotFoundError' ||
      name === 'DevicesNotFoundError' ||
      /notfound|requested device not found/i.test(msg)
    ) {
      return {
        category: 'no-device',
        message:
          'No se detectó ninguna placa de audio ni micrófono conectado en el sistema operativo. Verificá la conexión USB de la placa.',
      };
    }

    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
      return {
        category: 'device-busy',
        message: `La placa de audio está ocupada en modo exclusivo por otra aplicación (DAW/ASIO/llamada) o falló al abrir el driver (${msg || name}). Cerrá los demás programas de audio y reintentá.`,
      };
    }

    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return {
        category: 'audio-engine-error',
        message: `La placa de audio no aceptó el formato o cantidad de canales solicitados (${msg || name}).`,
      };
    }

    return {
      category: 'audio-engine-error',
      message: msg || 'No se pudo conectar la entrada de micrófono/línea.',
    };
  }

  public clearAudioInputError(): void {
    if (this.audioInputError !== null || this.lastAudioErrorCategory !== 'none') {
      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      this.onUpdate?.();
    }
  }

  public async connectAudioInputDevice(
    deviceId = 'default',
    forceReconnect = false
  ): Promise<{ ok: boolean; deviceId: string; channels: number; error?: string }> {
    const targetId = deviceId && deviceId.trim().length > 0 ? deviceId.trim() : 'default';
    if (targetId === 'test-synth') {
      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      await this.ensureAudioContext();
      this.rebuildInputRoutingMatrix();
      this.onUpdate?.();
      return { ok: true, deviceId: 'test-synth', channels: 1 };
    }

    const envErr = this.checkAudioCaptureEnvironment();
    if (envErr) {
      this.audioInputError = envErr;
      this.lastAudioErrorCategory = 'permission-denied';
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: envErr,
      };
    }

    const md = this.getMediaDevicesApi();
    if (!md?.getUserMedia) {
      const msg =
        'Este navegador o entorno no expone captura de dispositivos de audio (navigator.mediaDevices.getUserMedia no disponible).';
      this.audioInputError = msg;
      this.lastAudioErrorCategory = 'audio-engine-error';
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: msg,
      };
    }

    try {
      const ctx = await this.ensureAudioContext();
      let entry = this.deviceStreams.get(targetId);

      if (entry) {
        const tracks = entry.stream.getAudioTracks?.() ?? [];
        const hasLive =
          tracks.length === 0 ||
          tracks.some((t) => !t.readyState || t.readyState === 'live');
        if (!hasLive || (forceReconnect && entry.channelCount < 2)) {
          this.disconnectDeviceStreamEntry(targetId, entry);
          entry = undefined;
        }
      }

      if (!entry) {
        const baseAudio: MediaTrackConstraints = {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        };

        const attempts: MediaTrackConstraints[] =
          targetId !== 'default'
            ? [
                { ...baseAudio, deviceId: { exact: targetId }, channelCount: { min: 2, ideal: 4 } },
                { ...baseAudio, deviceId: { exact: targetId }, channelCount: { ideal: 2 } },
                { ...baseAudio, deviceId: { ideal: targetId }, channelCount: { ideal: 2 } },
                { ...baseAudio, deviceId: { ideal: targetId } },
                baseAudio,
              ]
            : [
                { ...baseAudio, channelCount: { min: 2, ideal: 4 } },
                { ...baseAudio, channelCount: { ideal: 2 } },
                baseAudio,
              ];

        let stream: MediaStream | null = null;
        let lastErr: unknown = null;
        for (const audioConstraint of attempts) {
          try {
            stream = await md.getUserMedia({ audio: audioConstraint });
            break;
          } catch (err) {
            lastErr = err;
            if (this.isFatalDeviceAccessError(err)) {
              break;
            }
          }
        }
        if (!stream) {
          throw lastErr ?? new Error('No se pudo abrir el stream de audio.');
        }

        const track = stream.getAudioTracks?.()?.[0];
        let settings = track?.getSettings?.();
        const caps = track?.getCapabilities?.() as
          | (MediaTrackCapabilities & { channelCount?: { min?: number; max?: number } })
          | undefined;

        if (
          track &&
          typeof track.applyConstraints === 'function' &&
          (typeof settings?.channelCount !== 'number' || settings.channelCount < 2) &&
          typeof caps?.channelCount?.max === 'number' &&
          caps.channelCount.max >= 2
        ) {
          try {
            await track.applyConstraints({
              ...baseAudio,
              channelCount: Math.min(4, caps.channelCount.max),
            });
            settings = track.getSettings?.() ?? settings;
          } catch {
            // Ignore if browser rejects post-acquire channelCount update
          }
        }

        const source = ctx.createMediaStreamSource(stream);
        try {
          source.channelCountMode = 'max';
          source.channelInterpretation = 'discrete';
        } catch {
          // Ignore on minimal Web Audio mocks
        }

        const settingsCh =
          typeof settings?.channelCount === 'number' && settings.channelCount > 0
            ? settings.channelCount
            : 0;
        const capsMaxCh =
          typeof caps?.channelCount?.max === 'number' && caps.channelCount.max > 0
            ? caps.channelCount.max
            : 0;
        const sourceCh =
          typeof source.channelCount === 'number' && source.channelCount > 0
            ? source.channelCount
            : 0;

        const rawChannelCount =
          settingsCh > 0
            ? settingsCh
            : capsMaxCh > 0
              ? Math.min(4, capsMaxCh)
              : sourceCh > 0
                ? sourceCh
                : 2;
        const channelCount = Math.max(1, Math.min(4, Math.floor(rawChannelCount)));

        const splitter =
          typeof ctx.createChannelSplitter === 'function'
            ? ctx.createChannelSplitter(Math.max(2, channelCount))
            : null;
        if (splitter) {
          try {
            splitter.channelInterpretation = 'discrete';
          } catch {
            // Ignore on minimal Web Audio mocks
          }
          source.connect(splitter);
        }

        const listedAtConnect = this.enumeratedAudioDevices.some((d) => d.deviceId === targetId);
        entry = {
          deviceId: targetId,
          stream,
          source,
          splitter,
          channelCount,
          listedAtConnect,
        };
        this.deviceStreams.set(targetId, entry);

        if (track && typeof track.addEventListener === 'function') {
          const devLabelHint =
            this.enumeratedAudioDevices.find((d) => d.deviceId === targetId)?.label ||
            sanitizeAudioDeviceLabel(track.label || '') ||
            targetId;
          const onEnded = () => {
            this.handleUnexpectedDeviceDisconnect(targetId, devLabelHint);
          };
          track.addEventListener('ended', onEnded);
          this.deviceStreamTrackCleanups.set(targetId, () => {
            try {
              track.removeEventListener?.('ended', onEnded);
            } catch {
              // ignore
            }
          });
        }

        if (!this.micStream) {
          this.micStream = stream;
          this.micSource = source;
          this.micSplitter = splitter;
        }
        this.micPermissionState = 'granted';

        await this.refreshAudioInputDevices();

        // If Windows/macOS 'default' endpoint opened mono (1 ch) while the real named device exposes >= 2 ch,
        // probe the matching real hardware deviceId automatically so Entrada física 1 & 2 work cleanly.
        if (targetId === 'default' && entry.channelCount === 1) {
          const defaultLabel =
            this.enumeratedAudioDevices.find((d) => d.deviceId === 'default')?.label ?? '';
          const strippedDefault = sanitizeAudioDeviceLabel(defaultLabel)
            .replace(/^(predeterminad[ao]|default)\s*[-–:]\s*/i, '')
            .trim()
            .toLowerCase();
          const candidate =
            this.enumeratedAudioDevices.find(
              (d) =>
                d.deviceId !== 'default' &&
                d.deviceId !== 'communications' &&
                strippedDefault.length > 0 &&
                sanitizeAudioDeviceLabel(d.label).toLowerCase().includes(strippedDefault)
            ) ??
            this.enumeratedAudioDevices.find(
              (d) =>
                d.deviceId !== 'default' &&
                d.deviceId !== 'communications' &&
                typeof settings?.deviceId === 'string' &&
                d.deviceId === settings.deviceId
            );

          if (candidate && !this.deviceStreams.has(candidate.deviceId)) {
            const realRes = await this.connectAudioInputDevice(candidate.deviceId, true);
            if (realRes.ok && realRes.channels >= 2) {
              const realEntry = this.deviceStreams.get(candidate.deviceId);
              if (realEntry) {
                for (let chIdx = 0; chIdx < 4; chIdx++) {
                  const ch = this.session.mixer.channels[chIdx];
                  if ((ch.audioInputDeviceId ?? 'default') === 'default') {
                    this.session.mixer.channels[chIdx] = {
                      ...ch,
                      audioInputDeviceId: candidate.deviceId,
                    };
                    this.kernel?.setChannelState(chIdx, this.session.mixer.channels[chIdx]);
                    this.postWorkletMessage({
                      type: 'channel',
                      index: chIdx,
                      params: { ...this.session.mixer.channels[chIdx] },
                    });
                  }
                }
                entry = realEntry;
              }
            }
          }
        }

        this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
      }

      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      this.externalSourceMode = 'microphone';
      this.rebuildInputRoutingMatrix();
      this.onUpdate?.();
      return { ok: true, deviceId: entry.deviceId, channels: entry.channelCount };
    } catch (err) {
      if (this.audioEngineError && this.lastAudioErrorCategory === 'audio-engine-error') {
        this.audioInputError = this.audioEngineError;
        this.onUpdate?.();
        return {
          ok: false,
          deviceId: targetId,
          channels: this.availablePhysicalInputs,
          error: this.audioEngineError,
        };
      }
      const diag = await this.diagnoseAudioPermissionError(err);
      this.audioInputError = diag.message;
      this.lastAudioErrorCategory = diag.category;
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: diag.message,
      };
    }
  }

  public async connectMicrophone(): Promise<{ ok: boolean; channels: number; error?: string }> {
    this.audioInputError = null;
    const activeNonDefault = Array.from(
      new Set(
        this.session.mixer.channels
          .map((c) => c.audioInputDeviceId ?? 'default')
          .filter((id) => id !== 'default' && id !== 'test-synth')
      )
    );
    const res = await this.connectAudioInputDevice('default', true);
    if (!res.ok) {
      return {
        ok: false,
        channels: this.availablePhysicalInputs,
        error: res.error,
      };
    }
    for (const devId of activeNonDefault) {
      await this.connectAudioInputDevice(devId, true);
    }
    return {
      ok: res.ok,
      channels: Math.max(res.channels, this.availablePhysicalInputs),
      error: res.error,
    };
  }

  public async setChannelAudioInput(
    channelIndex: number,
    deviceId: string,
    inputChannel: 1 | 2 | 3 | 4
  ): Promise<{ ok: boolean; error?: string }> {
    if (channelIndex < 0 || channelIndex > 3) {
      return { ok: false, error: 'Índice de canal inválido.' };
    }
    const clampedInput = Math.max(1, Math.min(4, Math.floor(inputChannel))) as 1 | 2 | 3 | 4;
    const normalizedDevice = deviceId && deviceId.trim().length > 0 ? deviceId.trim() : 'default';

    const prev = this.session.mixer.channels[channelIndex];
    const next: ChannelMixerState = {
      ...prev,
      audioInputDeviceId: normalizedDevice,
      audioInputChannel: clampedInput,
    };
    this.session.mixer.channels[channelIndex] = next;
    this.kernel?.setChannelState(channelIndex, next);
    this.postWorkletMessage({ type: 'channel', index: channelIndex, params: { ...next } });

    if (normalizedDevice !== 'test-synth') {
      if (!this.deviceStreams.size && clampedInput > this.availablePhysicalInputs) {
        this.setAvailablePhysicalInputs(clampedInput);
      }
      const md = this.getMediaDevicesApi();
      if (md?.getUserMedia && !this.deviceStreams.has(normalizedDevice)) {
        const res = await this.connectAudioInputDevice(normalizedDevice);
        if (!res.ok) {
          this.rebuildInputRoutingMatrix();
          this.onUpdate?.();
          return { ok: false, error: res.error };
        }
      } else {
        this.externalSourceMode = 'microphone';
      }
    } else if (this.canCreateAudioContextInEnv()) {
      this.audioInputError = null;
      await this.ensureAudioContext();
    }

    this.rebuildInputRoutingMatrix();
    this.onUpdate?.();
    return { ok: true };
  }

  public async setExternalSourceMode(mode: 'microphone' | 'test-synth'): Promise<void> {
    this.externalSourceMode = mode;
    if (mode === 'test-synth') {
      await this.ensureAudioContext();
      this.applyAvailablePhysicalInputsCount(1);
    } else {
      this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
    }
    this.rebuildInputRoutingMatrix();
    this.onUpdate?.();
  }

  public async triggerTestSynthNote(freqHz: number, durationSec = 0.4): Promise<void> {
    const ctx = await this.ensureAudioContext();
    if (!this.testSynthGain) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freqHz, now);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freqHz * 1.003, now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(480, now + durationSec);

    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.55, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(env);
    env.connect(this.testSynthGain);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + durationSec + 0.02);
    osc2.stop(now + durationSec + 0.02);
  }

  public getSnapshot(): EngineUiSnapshot {
    const tSnap = this.syncTransportSlot();
    const activeTelemetry = this.getActiveTelemetrySnapshot();
    return {
      session: this.session,
      cassette: this.cassette,
      reelGeometry: this.syncReelGeometrySlot(tSnap),
      trackSignalActivity: this.trackSignalActivity,
      telemetry: activeTelemetry,
      availablePhysicalInputs: this.availablePhysicalInputs,
      externalSourceMode: this.externalSourceMode,
      micConnected: this.micStream !== null || this.deviceStreams.size > 0,
      micPermissionState: this.micPermissionState,
      audioInputDevices: this.listAudioInputDevices(),
      hasEnumeratedAudioDevices: this.hasEnumeratedDeviceLabels,
      pedalArmed: true,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      accessInserts: [...this.accessInsertsState] as [
        UniversalProcessorType,
        UniversalProcessorType,
        UniversalProcessorType,
        UniversalProcessorType,
      ],
      universalRouting: this.ensureUniversalRouting(),
      machineProfile: this.hardwareConfig.capabilities,
      hardwareConfig: this.hardwareConfig,
      audioBackend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: PROJECT_SAMPLE_RATE,
      pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
      workletError: this.workletError,
      audioInputError: this.audioInputError,
      loop: this.getNormalizedSessionLoop(),
      loopError: this.loopError,
      availableMaterialMeters: this.getAvailableMaterialMeters(),
    };
  }

  public getAudioBackendStatus(): {
    backend: AudioRealtimeBackend;
    deviceSampleRate: number;
    projectSampleRate: number;
    pcmBitDepth: 24;
    workletErrorCount: number;
    workletError: string | null;
  } {
    return {
      backend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: PROJECT_SAMPLE_RATE,
      pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
      workletErrorCount: this.workletErrorCount,
      workletError: this.workletError,
    };
  }

  public getImmutableSourceAsset(id: string): ImmutableSourceAsset | undefined {
    return this.immutableSources.get(id);
  }

  public listSourceAssets(): ImmutableSourceAsset[] {
    return Array.from(this.immutableSources.values());
  }

  public injectWorkletTestError(message?: string): void {
    this.postWorkletMessage({ type: 'injectTestError', message });
  }

  public setAvailablePhysicalInputs(count: number): void {
    this.availablePhysicalInputs = Math.max(1, Math.min(4, Math.floor(count)));
    this.kernel?.setAvailablePhysicalInputs(this.availablePhysicalInputs);
    this.postWorkletMessage({ type: 'availablePhysicalInputs', value: this.availablePhysicalInputs });
    this.onUpdate?.();
  }

  public getConnectionDiagnostics(): ConnectionDiagnosticsSnapshot {
    const liveLevels = this.getChannelInputSignalLevels();
    const detectedInputs = this.listAudioInputDevices();
    const detectedOutputs: AudioOutputDeviceInfo[] = this.enumeratedOutputDevices.map((d) => ({ ...d }));
    const secureContext = typeof window === 'undefined' ? true : window.isSecureContext !== false;
    let permissionsPolicyAllowed = true;
    if (typeof document !== 'undefined') {
      const docPolicy = document as unknown as {
        permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
        featurePolicy?: { allowsFeature?: (name: string) => boolean };
      };
      const allowed =
        docPolicy.permissionsPolicy?.allowsFeature?.('microphone') ??
        docPolicy.featurePolicy?.allowsFeature?.('microphone');
      if (allowed === false) permissionsPolicyAllowed = false;
    }
    const md = this.getMediaDevicesApi();
    const mediaDevicesAvailable = Boolean(md?.getUserMedia);
    const micConnected = this.micStream !== null || this.deviceStreams.size > 0;

    const resolvedRouting = this.hardwareConfig.recording.resolveRouting(
      this.session.recordingMode,
      this.session.mixer.channels,
      this.availablePhysicalInputs
    );

    const hasFatalError =
      Boolean(this.audioEngineError) ||
      Boolean(this.workletError) ||
      !secureContext ||
      !permissionsPolicyAllowed ||
      this.lastAudioErrorCategory === 'permission-denied' ||
      this.lastAudioErrorCategory === 'no-device' ||
      this.lastAudioErrorCategory === 'device-busy' ||
      this.lastAudioErrorCategory === 'device-disconnected' ||
      this.lastAudioErrorCategory === 'audio-engine-error' ||
      this.micPermissionState === 'denied' ||
      (this.hasCompletedEnumeration && this.hasEnumeratedZeroInputs && !micConnected);

    let category: AudioDiagnosticCategory = 'none';
    if (this.audioEngineError || this.workletError || this.lastAudioErrorCategory === 'audio-engine-error') {
      category = 'audio-engine-error';
    } else if (
      !secureContext ||
      !permissionsPolicyAllowed ||
      this.lastAudioErrorCategory === 'permission-denied' ||
      this.micPermissionState === 'denied'
    ) {
      category = 'permission-denied';
    } else if (this.lastAudioErrorCategory === 'device-disconnected') {
      category = 'device-disconnected';
    } else if (this.lastAudioErrorCategory === 'device-busy') {
      category = 'device-busy';
    } else if (
      this.lastAudioErrorCategory === 'no-device' ||
      (this.hasCompletedEnumeration && this.hasEnumeratedZeroInputs && !micConnected)
    ) {
      category = 'no-device';
    }

    const channels = [0, 1, 2, 3].map((idx): ChannelConnectionDiagnostic => {
      const ch = this.session.mixer.channels[idx];
      const devId = ch.audioInputDeviceId ?? 'default';
      const inCh = (ch.audioInputChannel ?? 1) as 1 | 2 | 3 | 4;
      const devInfo = detectedInputs.find((d) => d.deviceId === devId);
      const streamEntry =
        this.deviceStreams.get(devId) ??
        (devId === 'default' ? this.deviceStreams.values().next().value : undefined);
      const isSynth = devId === 'test-synth';
      const streamConnected = isSynth ? Boolean(this.ctx) : Boolean(streamEntry);
      const availDevCh = isSynth
        ? 1
        : (streamEntry?.channelCount ?? devInfo?.channelCount ?? 0);
      const peak = Math.max(liveLevels[idx], this.lastSignalPeakPerChannel[idx] ?? 0);
      const signalVerified = this.signalObservedPerChannel[idx];
      const isExternal = isExternalChannelInput(ch.inputSelect);

      const armedTracks: Array<1 | 2 | 3 | 4> = [];
      for (const assign of resolvedRouting.assignments) {
        if (assign.contributingChannels.includes(idx)) {
          armedTracks.push((assign.trackIndex + 1) as 1 | 2 | 3 | 4);
        }
      }

      let status: DiagnosticSeverity = 'yellow';
      let statusText = 'Pendiente de verificación de señal';

      if (this.audioEngineError) {
        status = 'red';
        statusText = 'Motor de audio con error';
      } else if (!isExternal) {
        if (ch.inputSelect === 'tape') {
          const hasTapeAudio = this.tape.getAllocatedChunkIds(idx).length > 0;
          status = 'yellow';
          statusText = hasTapeAudio
            ? 'Fuente CINTA lista (comprobar audio en salida física)'
            : 'Fuente CINTA sin audio grabado en pista';
        } else {
          status = 'yellow';
          statusText = 'Canal en OFF (sin entrada asignada)';
        }
      } else if (hasFatalError && !isSynth) {
        status = 'red';
        if (category === 'permission-denied') statusText = 'Permiso de micrófono denegado o bloqueado';
        else if (category === 'device-disconnected') statusText = 'Dispositivo USB desconectado';
        else if (category === 'device-busy') statusText = 'Placa ocupada por otra aplicación';
        else if (category === 'no-device') statusText = 'Sin placa física detectada';
        else statusText = 'Error al abrir entrada de audio';
      } else if (streamConnected && availDevCh > 0 && inCh > availDevCh) {
        status = 'red';
        statusText = `Entrada física ${inCh} excede los ${availDevCh} canales abiertos del dispositivo`;
      } else if (streamConnected && signalVerified) {
        status = 'green';
        statusText = isSynth
          ? 'Flujo verificado (Sinte interno)'
          : 'Conexión y flujo de señal real comprobados';
      } else if (streamConnected) {
        status = 'yellow';
        statusText = 'Conectado pero sin señal entrante aún (verificá ganancia/instrumento)';
      } else {
        status = 'yellow';
        statusText = 'Pendiente de conectar / autorizar placa y enviar señal';
      }

      return {
        channelIndex: idx,
        channelNumber: (idx + 1) as 1 | 2 | 3 | 4,
        inputSelect: ch.inputSelect,
        assignedDeviceId: devId,
        assignedDeviceLabel: devInfo?.label ?? (isSynth ? 'Sinte de prueba interno' : devId),
        assignedInputChannel: inCh,
        streamConnected,
        availableDeviceChannels: availDevCh,
        liveSignalPeak: peak,
        signalVerified,
        recArmed: ch.recArmed !== false && isExternal && armedTracks.length > 0,
        armedTracks,
        monitorEnabled: Boolean(ch.monitorEnabled),
        monitorSource: ch.monitorSource === 'input' ? 'input' : 'channel',
        monitorLevel: ch.monitorLevel ?? 0,
        status,
        statusText,
      };
    }) as [
      ChannelConnectionDiagnostic,
      ChannelConnectionDiagnostic,
      ChannelConnectionDiagnostic,
      ChannelConnectionDiagnostic,
    ];

    const anyExternalVerified = channels.some(
      (c) => isExternalChannelInput(c.inputSelect) && c.status === 'green'
    );
    const anyChannelRed = channels.some((c) => c.status === 'red');

    let overallStatus: DiagnosticSeverity;
    let summaryText: string;
    let actionHint: string;

    if (category !== 'none' || anyChannelRed) {
      overallStatus = 'red';
      if (category === 'none') category = 'audio-engine-error';
      switch (category) {
        case 'no-device':
          summaryText = 'No se detectó ninguna placa o entrada de audio activa.';
          actionHint =
            'Conectá tu PreSonus AudioBox GO por USB en Windows, verificá en Configuración de sonido de Windows que aparezca como entrada/salida activa y pulsá "Conectar / Detectar Placa".';
          break;
        case 'permission-denied':
          summaryText = 'Permiso denegado o bloqueado por navegador/sistema operativo.';
          actionHint =
            this.audioInputError ??
            'Habilitá el permiso de micrófono en Windows y en el candado del navegador junto a la URL, recargá y volvé a autorizar.';
          break;
        case 'device-busy':
          summaryText = 'Interfaz ocupada en modo exclusivo por otro programa.';
          actionHint =
            'Cerrá DAWs, ASIO exclusivo, OBS o videollamadas que estén bloqueando la placa en Windows y reintentá.';
          break;
        case 'device-disconnected':
          summaryText = 'La interfaz de audio conectada se desconectó durante la sesión.';
          actionHint =
            'Volvé a conectar el cable USB de la placa, esperá 2 segundos a que Windows la reconozca y pulsá "Conectar / Detectar Placa".';
          break;
        case 'audio-engine-error':
        default:
          summaryText =
            this.audioEngineError ??
            this.workletError ??
            this.audioInputError ??
            'Error en el motor de audio Web Audio.';
          actionHint =
            'Verificá que la tasa de muestreo de Windows no esté bloqueada y pulsá "Conectar / Detectar Placa" para reiniciar el flujo.';
          break;
      }
    } else if (anyExternalVerified) {
      overallStatus = 'green';
      category = 'none';
      summaryText = 'Señal física real verificada en tiempo real en la consola.';
      actionHint =
        'Confirmá el audio saliente de auriculares/monitores escuchando tus pistas antes de declarar el sistema listo en campo.';
    } else {
      overallStatus = 'yellow';
      category = 'input-silent';
      summaryText = micConnected
        ? 'Placa conectada, pero aún no se recibió señal de audio entrante.'
        : 'Detección pendiente de autorización y comprobación física de señal.';
      actionHint = micConnected
        ? 'Enviá audio real por IN 1 (Mic/Line) o IN 2 (Line/Inst) y verificá que el pico supere 0.002 para validar en VERDE.'
        : 'Pulsá "Conectar / Detectar Placa", autorizá el navegador y tocá o hablá por la entrada asignada.';
    }

    const audioEngineStatus: DiagnosticSeverity =
      this.audioEngineError || this.workletError
        ? 'red'
        : this.ctx && this.ctx.state === 'running'
        ? 'green'
        : 'yellow';

    const masterOutActive = this.ctx?.state === 'running' && this.session.mixer.masterFader > 0.01;
    const phonesActive = this.ctx?.state === 'running' && this.phonesLevelState > 0.01;

    return {
      machineId: this.hardwareConfig.identity.machineId,
      machineName: this.hardwareConfig.identity.displayName,
      overallStatus,
      category,
      summaryText,
      actionHint,
      environment: {
        secureContext,
        permissionsPolicyAllowed,
        mediaDevicesAvailable,
        permissionState: this.micPermissionState,
      },
      audioEngine: {
        backend: this.audioBackend,
        contextState: this.ctx ? this.ctx.state : 'uninitialized',
        deviceSampleRate: this.deviceSampleRate,
        projectSampleRate: PROJECT_SAMPLE_RATE,
        pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
        error: this.audioEngineError ?? this.workletError,
        status: audioEngineStatus,
      },
      detectedInputs,
      detectedOutputs,
      hasEnumeratedDevices: this.hasEnumeratedDeviceLabels || this.hasCompletedEnumeration,
      micConnected,
      availablePhysicalInputs: this.availablePhysicalInputs,
      lastError: this.audioEngineError ?? this.audioInputError ?? this.workletError,
      channels,
      outputs: {
        masterFader: this.session.mixer.masterFader,
        phonesLevel: this.phonesLevelState,
        auxReturnGain: this.auxReturnGainState,
        monitoringMode: this.session.monitoringMode,
        lineOutStatus: this.audioEngineError
          ? 'red'
          : masterOutActive
          ? 'yellow'
          : 'yellow',
        lineOutNote:
          this.session.mixer.masterFader <= 0.01
            ? 'MASTER en 0.00 — subí Master Fader y comprobá escucha física en Main Out L/R'
            : 'Motor encaminado a destino L/R; requiere verificación auditiva física en monitores',
        phonesStatus: this.audioEngineError ? 'red' : phonesActive ? 'yellow' : 'yellow',
        phonesNote:
          this.phonesLevelState <= 0.01
            ? 'PHONES LEVEL en 0.00 — subí PHONES si monitoreás por auriculares sin sangrado al Master'
            : 'Ruta de auriculares activa por software; requiere comprobación física en salida Phones',
        mixdownWavStatus: 'green',
        mixdownWavNote: 'Render offline PCM 24-bit / 48 kHz verificado automáticamente en DSP',
      },
    };
  }

  public isDolbyBEnabled(): boolean {
    return (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    );
  }

  public selectMachine(
    machineId: MachineId,
    options: { seedDemo?: boolean; preserveWorkspace?: boolean } = {}
  ): {
    ok: boolean;
    resolvedMachineId: MachineId;
    usedFallback: boolean;
    reason?: string;
  } {
    this.stop();
    this.persistCurrentWorkspaceToCase();

    this.resetCachedLiveTelemetry();
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
    this.lastShuttleMeters = 0;
    this.loopError = null;

    const shouldPreserve = options.preserveWorkspace !== false && options.seedDemo !== false;
    const activated = this.caseHost.activateMachine(machineId, {
      preserveExisting: shouldPreserve,
      sampleRate: PROJECT_SAMPLE_RATE,
    });
    const resolved = activated.resolved;
    const ws = activated.workspace;

    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine.setHardwareConfig(this.hardwareConfig);

    this.cassette = ws.cassette;
    this.tape = ws.tape;
    this.session = ws.session;
    this.auxReturnGainState = ws.auxReturnGain;
    this.auxLoopbackState = ws.auxLoopback;
    this.phonesLevelState = ws.phonesLevel;
    this.availablePhysicalInputs = ws.availablePhysicalInputs;
    this.externalSourceMode = ws.externalSourceMode;
    this.immutableSources.clear();
    for (const [k, v] of ws.immutableSources.entries()) {
      this.immutableSources.set(k, v);
    }

    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.transport.restoreSnapshot(ws.transportSnapshot);

    this.kernel = null;
    if (this.deviceStreams.size > 0) {
      this.availablePhysicalInputs = Math.max(
        this.availablePhysicalInputs,
        this.recomputeAvailablePhysicalInputs()
      );
    }
    if (!activated.restoredExisting && options.seedDemo !== false) {
      this.seedDemoCassetteContent();
    } else {
      this.recomputeTrackSignalActivity();
    }
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();

    return {
      ok: !resolved.usedFallback,
      resolvedMachineId: resolved.resolvedMachineId,
      usedFallback: resolved.usedFallback,
      reason: resolved.reason,
    };
  }

  public resetToDemoCassette(): void {
    this.stop();
    this.cassette = createCassetteState({
      id: `cas-demo-1982-${Date.now()}`,
      label: 'SESIÓN 1982 · TDK SA',
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = null;
    this.auxReturnGainState = 0;
    this.auxLoopbackState = false;
    this.phonesLevelState = 0;
    this.session = createInitialSessionForMachine({
      id: `sess-demo-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: PROJECT_SAMPLE_RATE,
      title: 'Sesión Demo 1982',
    });
    this.seedDemoCassetteContent();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public getTapeMedium(): SparseTapeMedium {
    return this.tape;
  }

  public getCassetteBundle(): StoredCassetteBundle {
    return {
      state: this.cassette,
      sampleRate: this.session.sampleRate,
      chunks: serializeTapeMediumToChunks(this.tape, this.cassette.durationMinutes * 60, this.session.sampleRate),
      updatedAtMs: Date.now(),
    };
  }

  public exportPortableCassetteJson(): string {
    return exportPortableCassettePackage(this.cassette, this.tape, this.session.sampleRate);
  }

  public insertCassetteBundle(bundle: StoredCassetteBundle): { ok: boolean; error?: string } {
    const compat = isCassetteCompatibleWithMachine(bundle.state.format, this.hardwareConfig.capabilities);
    if (!compat.compatible) {
      return { ok: false, error: compat.reason };
    }
    this.stop();
    this.cassette = JSON.parse(JSON.stringify(bundle.state)) as CassetteState;
    this.tape = restoreTapeMediumFromChunks(
      this.cassette,
      bundle.chunks,
      this.session.sampleRate,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = null;
    this.session.cassetteId = this.cassette.id;
    this.session.loop = { enabled: false, inMeters: null, outMeters: null };
    this.loopError = null;
    this.session.transport = this.transport.getSnapshot();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.recomputeTrackSignalActivity();
    this.notifyAllListeners();
    return { ok: true };
  }

  public insertNewBlankCassette(params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }): void {
    this.stop();
    const form: 'tdk-sa' | 'maxell-udxl-ii' =
      params.formulationId === 'maxell-udxl-ii' ? 'maxell-udxl-ii' : 'tdk-sa';
    this.cassette = createCassetteState({
      id: `cas-${Date.now()}`,
      label: params.label,
      formulationId: form,
      lengthCode: params.lengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      this.session.sampleRate
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.kernel = null;
    this.auxReturnGainState = 0;
    this.auxLoopbackState = false;
    this.phonesLevelState = 0;
    this.session = createInitialSessionForMachine({
      id: `sess-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: this.session.sampleRate,
      title: params.label,
    });
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.recomputeTrackSignalActivity();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public loadFullSession(
    session: Omit<Tascam244Session, 'machineId'> & { machineId?: MachineId | null },
    bundle?: StoredCassetteBundle
  ): void {
    this.stop();
    this.resetCachedLiveTelemetry();
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
    this.lastShuttleMeters = 0;
    this.loopError = null;

    const normalized = normalizeLoadedSession(session);
    const resolved = this.caseHost.resolveMachine(normalized.machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine.setHardwareConfig(this.hardwareConfig);

    const targetRate = normalized.sampleRate || PROJECT_SAMPLE_RATE;
    let tapeReplaced = false;
    if (bundle) {
      this.cassette = JSON.parse(JSON.stringify(bundle.state)) as CassetteState;
      this.tape = restoreTapeMediumFromChunks(
        this.cassette,
        bundle.chunks,
        targetRate,
        this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec
      );
      tapeReplaced = true;
    } else if (this.cassette.format !== this.hardwareConfig.cassette.defaultFormatSpec.formatId) {
      this.cassette = createCassetteState({
        id: normalized.cassetteId || `cas-${Date.now()}`,
        label: normalized.productionMetadata?.title || `SESIÓN · ${this.hardwareConfig.identity.shortName}`,
        formulationId: this.hardwareConfig.cassette.recommendedFormulations[0] ?? 'tdk-sa',
        lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
        hardwareConfig: this.hardwareConfig,
      });
      this.tape = new SparseTapeMedium(
        this.cassette.totalLengthMeters,
        this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
        targetRate
      );
      tapeReplaced = true;
    }

    this.auxReturnGainState = normalized.auxReturnGain ?? 0;
    this.auxLoopbackState = Boolean(normalized.auxLoopback);
    this.phonesLevelState = normalized.phonesLevel ?? 0;

    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    this.transport.restoreSnapshot(normalized.transport);
    this.kernel = null;
    this.session = normalized;
    this.session.sampleRate = targetRate;
    this.ensureUniversalRouting();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, tapeReplaced ? 'full' : 'none');
    this.recomputeTrackSignalActivity();
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public updateChannel(index: number, next: ChannelMixerState): void {
    const prev = this.session.mixer.channels[index];
    this.session.mixer.channels[index] = { ...next };
    this.kernel?.setChannelState(index, next);
    this.postWorkletMessage({ type: 'channel', index, params: { ...next } });
    if (
      prev &&
      (prev.audioInputDeviceId !== next.audioInputDeviceId ||
        prev.audioInputChannel !== next.audioInputChannel)
    ) {
      this.rebuildInputRoutingMatrix();
    }

    const wantsLiveAudio =
      isExternalChannelInput(next.inputSelect) ||
      Boolean(next.monitorEnabled);
    if (wantsLiveAudio && this.canCreateAudioContextInEnv()) {
      void this.ensureAudioContext();
      const needsExtInput =
        isExternalChannelInput(next.inputSelect) ||
        (Boolean(next.monitorEnabled) && next.monitorSource === 'input');
      const devId = next.audioInputDeviceId ?? 'default';
      const md = this.getMediaDevicesApi();
      const alreadyAuthorized =
        this.deviceStreams.size > 0 ||
        this.micStream !== null ||
        this.hasEnumeratedDeviceLabels;
      if (
        needsExtInput &&
        alreadyAuthorized &&
        devId !== 'test-synth' &&
        this.externalSourceMode === 'microphone' &&
        !this.deviceStreams.has(devId) &&
        md?.getUserMedia
      ) {
        void this.connectAudioInputDevice(devId);
      }
    }

    this.onUpdate?.();
  }

  public restoreFactoryPreampAndEq(channelIndex?: number): void {
    const factoryId = this.hardwareConfig.identity.machineId;
    const factoryTrimMax = this.hardwareConfig.preamp.trimRangeDb.value;
    const factoryEq = this.hardwareConfig.equalizer;
    const factoryEqGainLimit = factoryEq.gainRangeDb.value;
    const isShelving = factoryEq.topology === 'two-band-shelving';

    const indices =
      typeof channelIndex === 'number' && channelIndex >= 0 && channelIndex <= 3
        ? [channelIndex]
        : [0, 1, 2, 3];

    for (const idx of indices) {
      const ch = this.session.mixer.channels[idx];
      if (!ch) continue;
      const next: ChannelMixerState = {
        ...ch,
        preampModelId: factoryId,
        eqModelId: factoryId,
        trimDb: Math.max(0, Math.min(factoryTrimMax, ch.trimDb)),
        eqLowMidGainDb: Math.max(-factoryEqGainLimit, Math.min(factoryEqGainLimit, ch.eqLowMidGainDb)),
        eqMidHighGainDb: Math.max(-factoryEqGainLimit, Math.min(factoryEqGainLimit, ch.eqMidHighGainDb)),
        eqLowMidFreqHz: isShelving
          ? factoryEq.lowShelfCornerHz?.value ?? 100
          : Math.max(factoryEq.lowMidMinHz.value, Math.min(factoryEq.lowMidMaxHz.value, ch.eqLowMidFreqHz)),
        eqMidHighFreqHz: isShelving
          ? factoryEq.highShelfCornerHz?.value ?? 10000
          : Math.max(factoryEq.midHighMinHz.value, Math.min(factoryEq.midHighMaxHz.value, ch.eqMidHighFreqHz)),
      };
      this.session.mixer.channels[idx] = next;
      this.kernel?.setChannelState(idx, next);
      this.postWorkletMessage({ type: 'channel', index: idx, params: { ...next } });
    }
    this.onUpdate?.();
  }

  public setChannelAccessInsert(index: number, insert: AccessInsertType | UniversalProcessorType): void {
    if (index < 0 || index > 3) return;
    this.accessInsertsState[index] = insert;
    const routing = this.ensureUniversalRouting();
    const channelNumber = index + 1;
    const slotId = `slot-ch${channelNumber}-access`;
    let slot = routing.processorSlots.find((s) => s.id === slotId);
    if (!slot) {
      slot = {
        id: slotId,
        label: `CH ${channelNumber} · Inserción Access`,
        processorType: insert,
        bypassed: false,
        params: getDefaultParamsForProcessor(insert),
      };
      routing.processorSlots.push(slot);
    } else if (slot.processorType !== insert) {
      slot.processorType = insert;
      slot.bypassed = false;
      slot.params = getDefaultParamsForProcessor(insert);
    }

    const pointId = `ch-${channelNumber}:post-preamp`;
    let conn = routing.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
    if (!conn) {
      routing.connections.push({
        id: `conn-insert-ch${channelNumber}-post-preamp`,
        type: 'insert',
        sourceNodeId: pointId,
        destinationNodeId: pointId,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [slotId],
      });
    } else {
      if (!conn.processorSlotIds) conn.processorSlotIds = [];
      if (!conn.processorSlotIds.includes(slotId)) {
        conn.processorSlotIds.unshift(slotId);
      }
      conn.enabled = true;
    }

    if (this.kernel) {
      this.kernel.setChannelAccessInsert(index, insert);
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    }
    this.postWorkletMessage({ type: 'accessInsert', index, insert });
    this.onUpdate?.();
  }

  public updateUniversalSlotParams(
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ): void {
    const routing = this.ensureUniversalRouting();
    const slot = routing.processorSlots.find((s) => s.id === slotId);
    if (!slot) return;
    slot.params = { ...slot.params, ...params };
    if (bypassed !== undefined) slot.bypassed = bypassed;

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateSlotParameters(slotId, params, bypassed, false);
      if (!ok) return;
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    }
    this.postWorkletMessage({ type: 'routingSlotParams', slotId, params: { ...params }, bypassed });
    this.syncAccessStateFromRouting();
    this.onUpdate?.();
  }

  public updateUniversalConnectionParams(
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: SendInsertTap;
      chainBypassed?: boolean;
    }
  ): void {
    const routing = this.ensureUniversalRouting();
    const conn = routing.connections.find((c) => c.id === connId);
    if (!conn) return;

    if (patch.enabled === true && !conn.enabled && conn.type !== 'insert') {
      const check = validateRoutingConnection(this.machine.capabilities, routing, {
        ...conn,
        enabled: true,
      });
      if (!check.valid) return;
    }

    if (patch.enabled !== undefined) conn.enabled = patch.enabled;
    if (patch.chainBypassed !== undefined) conn.chainBypassed = patch.chainBypassed;
    if (patch.gain !== undefined) conn.params.gain = patch.gain;
    if (patch.pan !== undefined) conn.params.pan = patch.pan;
    if (patch.preFader !== undefined) conn.params.preFader = patch.preFader;
    if (patch.insertTap !== undefined) conn.params.insertTap = patch.insertTap;

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateConnectionParams(connId, patch);
      if (!ok) return;
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    }
    this.postWorkletMessage({ type: 'routingConnParams', connId, patch: { ...patch } });
    this.onUpdate?.();
  }

  public updateUniversalReturnState(
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ): void {
    const routing = this.ensureUniversalRouting();
    const ret = routing.returns.find((r) => r.id === retId);
    if (!ret) return;

    if (patch.volume !== undefined) ret.volume = patch.volume;
    if (patch.pan !== undefined) ret.pan = patch.pan;
    if (patch.mute !== undefined) ret.mute = patch.mute;
    if (patch.solo !== undefined) ret.solo = patch.solo;
    if (patch.chainBypassed !== undefined) ret.chainBypassed = patch.chainBypassed;

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateReturnState(retId, patch);
      if (!ok) return;
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    }
    this.postWorkletMessage({ type: 'routingReturnState', retId, patch: { ...patch } });
    this.onUpdate?.();
  }

  public updateUniversalRouting(next: UniversalRoutingGraphConfig): void {
    const sanitized = sanitizeRoutingGraph(
      this.machine.capabilities,
      cloneUniversalRoutingConfig(next)
    ).config;
    this.session.universalRouting = sanitized;
    if (this.kernel) {
      this.kernel.setUniversalRoutingConfig(this.session.universalRouting, false);
      this.session.universalRouting = cloneUniversalRoutingConfig(
        this.kernel.getUniversalRoutingConfig()
      );
    }
    this.postWorkletMessage({ type: 'universalRouting', config: this.session.universalRouting });
    this.syncAccessStateFromRouting();
    this.onUpdate?.();
  }

  public resetUniversalRouting(): void {
    const def = createDefaultUniversalRoutingConfig(this.machine.capabilities);
    this.updateUniversalRouting(def);
  }

  public setRecordingMode(mode: RecordingMode): void {
    const effectiveMode = this.hardwareConfig.recording.supportedModes.includes(mode)
      ? mode
      : this.hardwareConfig.recording.defaultMode;
    this.session.recordingMode = effectiveMode;
    this.kernel?.setRecordingMode(effectiveMode);
    this.postWorkletMessage({ type: 'recordingMode', value: effectiveMode });
    this.onUpdate?.();
  }

  public setMonitoringMode(mode: MonitoringMode): void {
    this.session.monitoringMode = mode;
    this.kernel?.setMonitoringMode(mode);
    this.postWorkletMessage({ type: 'monitoring', value: mode });
    this.onUpdate?.();
  }

  public setDbxEnabled(enabled: boolean): void {
    const effective =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      (this.hardwareConfig.noiseReduction.switchable
        ? enabled
        : this.hardwareConfig.noiseReduction.enabledByDefault);
    this.session.mixer.dbxGlobalEnabled = effective;
    this.kernel?.setDbxEnabled(effective);
    this.postWorkletMessage({ type: 'dbx', value: effective });
    this.onUpdate?.();
  }

  public setMasterFader(value: number): void {
    this.session.mixer.masterFader = value;
    this.kernel?.setMasterFader(value);
    this.postWorkletMessage({ type: 'masterFader', value });
    this.onUpdate?.();
  }

  public setAuxReturnGain(value: number): void {
    this.auxReturnGainState = value;
    this.session.auxReturnGain = value;
    this.kernel?.setAuxReturnGain(value);
    this.postWorkletMessage({ type: 'auxReturn', value });
    this.onUpdate?.();
  }

  public setAuxLoopback(enabled: boolean): void {
    this.auxLoopbackState = enabled;
    this.session.auxLoopback = enabled;
    this.kernel?.aux.setLoopbackEnabled(enabled);
    this.postWorkletMessage({ type: 'auxLoopback', value: enabled });
    this.onUpdate?.();
  }

  public setPhonesLevel(value: number): void {
    this.phonesLevelState = value;
    this.session.phonesLevel = value;
    this.kernel?.setPhonesLevel(value);
    this.postWorkletMessage({ type: 'phonesLevel', value });
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    this.onUpdate?.();
  }

  public setPitch(pitchFraction: number): void {
    this.transport.setPitch(pitchFraction);
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'pitch', value: pitchFraction });
    this.notifyAllListeners();
  }

  public getAvailableMaterialMeters(): number {
    let maxEnd = 0;
    for (const segs of this.trackSignalActivity) {
      for (const seg of segs) {
        if (seg.endMeters > maxEnd) maxEnd = seg.endMeters;
      }
    }
    for (const tr of this.session.tracks) {
      for (const reg of tr.recordings) {
        if (reg.endPosition > maxEnd) maxEnd = reg.endPosition;
      }
    }
    return Math.min(this.cassette.totalLengthMeters, maxEnd);
  }

  private getNormalizedSessionLoop(): LoopRangeState {
    if (!this.session.loop) {
      this.session.loop = { enabled: false, inMeters: null, outMeters: null };
    }
    return this.session.loop;
  }

  private validateLoopBounds(
    inMeters: number | null,
    outMeters: number | null,
    forActivation: boolean
  ): { ok: boolean; error?: string; inMeters: number | null; outMeters: number | null } {
    const available = this.getAvailableMaterialMeters();
    if (available <= 0) {
      return {
        ok: false,
        error: 'No hay audio grabado disponible para definir o activar LOOP.',
        inMeters,
        outMeters,
      };
    }

    if (forActivation && (inMeters === null || outMeters === null)) {
      return {
        ok: false,
        error: 'Definí puntos IN y OUT válidos dentro del material grabado antes de activar LOOP.',
        inMeters,
        outMeters,
      };
    }

    let cleanIn: number | null = inMeters;
    if (cleanIn !== null) {
      if (!Number.isFinite(cleanIn) || cleanIn < -1e-4 || cleanIn > available + 1e-4) {
        return {
          ok: false,
          error: 'El punto IN debe ubicarse dentro de la duración del material grabado.',
          inMeters,
          outMeters,
        };
      }
      cleanIn = Math.max(0, Math.min(available, cleanIn));
    }

    let cleanOut: number | null = outMeters;
    if (cleanOut !== null) {
      if (!Number.isFinite(cleanOut) || cleanOut < -1e-4 || cleanOut > available + 1e-4) {
        return {
          ok: false,
          error: 'El punto OUT debe ubicarse dentro de la duración del material grabado.',
          inMeters,
          outMeters,
        };
      }
      cleanOut = Math.max(0, Math.min(available, cleanOut));
    }

    if (cleanIn !== null && cleanOut !== null) {
      if (cleanIn >= cleanOut - 1e-4) {
        return {
          ok: false,
          error: 'El punto IN debe ser anterior al punto OUT.',
          inMeters: cleanIn,
          outMeters: cleanOut,
        };
      }
      if (cleanOut - cleanIn < 0.002) {
        return {
          ok: false,
          error: 'El intervalo entre IN y OUT es demasiado corto para el bucle.',
          inMeters: cleanIn,
          outMeters: cleanOut,
        };
      }
    }

    return { ok: true, inMeters: cleanIn, outMeters: cleanOut };
  }

  private disarmLoopForRecordingIfActive(): void {
    const loop = this.getNormalizedSessionLoop();
    if (loop.enabled) {
      loop.enabled = false;
      this.transport.setLoopConfig(false, loop.inMeters, loop.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: loop.inMeters,
        outMeters: loop.outMeters,
      });
    }
  }

  public setLoopPoints(
    inMeters: number | null,
    outMeters: number | null
  ): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    if (inMeters === null && outMeters === null) {
      this.session.loop = { enabled: false, inMeters: null, outMeters: null };
      this.loopError = null;
      this.transport.setLoopConfig(false, null, null);
      this.postWorkletMessage({ type: 'loop', enabled: false, inMeters: null, outMeters: null });
      this.notifyAllListeners();
      return { ok: true };
    }

    const check = this.validateLoopBounds(inMeters, outMeters, cur.enabled);
    if (!check.ok) {
      this.loopError = check.error ?? 'Selección de LOOP inválida.';
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    const canStayEnabled =
      cur.enabled &&
      check.inMeters !== null &&
      check.outMeters !== null &&
      check.outMeters > check.inMeters;
    this.session.loop = {
      enabled: canStayEnabled,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    };
    this.loopError = null;
    this.transport.setLoopConfig(canStayEnabled, check.inMeters, check.outMeters);
    this.postWorkletMessage({
      type: 'loop',
      enabled: canStayEnabled,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    });
    this.notifyAllListeners();
    return { ok: true };
  }

  public setLoopInMeters(meters: number | null): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopPoints(meters, cur.outMeters);
  }

  public setLoopOutMeters(meters: number | null): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopPoints(cur.inMeters, meters);
  }

  public setLoopInAtCurrentPosition(): { ok: boolean; error?: string } {
    return this.setLoopInMeters(this.transport.getPositionMeters());
  }

  public setLoopOutAtCurrentPosition(): { ok: boolean; error?: string } {
    return this.setLoopOutMeters(this.transport.getPositionMeters());
  }

  public setLoopEnabled(enabled: boolean): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    if (!enabled) {
      this.session.loop = { ...cur, enabled: false };
      this.loopError = null;
      this.transport.setLoopConfig(false, cur.inMeters, cur.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: cur.inMeters,
        outMeters: cur.outMeters,
      });
      this.notifyAllListeners();
      return { ok: true };
    }

    const st = this.transport.getState();
    if (st === 'RECORD' || st === 'RECORD_READY' || st === 'RECORD_PAUSE') {
      this.loopError = 'LOOP es solo de reproducción y no puede activarse durante grabación.';
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    const check = this.validateLoopBounds(cur.inMeters, cur.outMeters, true);
    if (!check.ok) {
      this.session.loop = { ...cur, enabled: false };
      this.loopError = check.error ?? 'Selección de LOOP inválida.';
      this.transport.setLoopConfig(false, cur.inMeters, cur.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: cur.inMeters,
        outMeters: cur.outMeters,
      });
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    this.session.loop = {
      enabled: true,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    };
    this.loopError = null;
    this.transport.setLoopConfig(true, check.inMeters, check.outMeters);
    this.postWorkletMessage({
      type: 'loop',
      enabled: true,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    });
    this.notifyAllListeners();
    return { ok: true };
  }

  public toggleLoop(): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopEnabled(!cur.enabled);
  }

  public clearLoopError(): void {
    this.loopError = null;
    this.notifyAllListeners();
  }

  public setCassetteFormulation(formulationId: 'tdk-sa' | 'maxell-udxl-ii'): void {
    this.cassette.formulationId = formulationId;
    this.kernel?.setCassetteProfile(
      formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId,
      biasOffset: 0.5,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
    });
    this.onUpdate?.();
  }

  public async play(): Promise<void> {
    await this.ensureAudioContext();
    const curState = this.transport.getSnapshot().state;
    if (curState === 'RECORD') {
      // Punch-out seamlessly to playback!
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
      this.transport.punchOutToPlay();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
    } else if (curState === 'RECORD_READY' || curState === 'RECORD_PAUSE') {
      const check = this.recordingEngine.validateStartRecording(
        this.session,
        this.availablePhysicalInputs,
        true
      );
      if (check.allowed && check.routing) {
        if (curState === 'RECORD_READY' && this.session.recordingMode === 'four-channel') {
          this.recordingEngine.executeFourChannelPreErase(this.session, this.cassette, this.tape);
          this.recomputeTrackSignalActivity();
          for (let tr = 0; tr < 4; tr++) {
            this.postWorkletMessage({
              type: 'eraseTrackRange',
              trackIndex: tr,
              startSample: 0,
              endSample: this.tape.totalSamplesPerTrack,
              residualAttenuation: 0,
            });
          }
        }
        this.activeRecordStartMeters = this.transport.getSnapshot().positionMeters;
        this.activeRecordTracks = [...check.routing.armedTrackIndices];
        this.activeRecordGen = 1;
      }
      this.transport.pressPlay();
      this.postWorkletMessage({ type: 'play' });
    } else {
      this.transport.pressPlay();
      this.postWorkletMessage({ type: 'play' });
    }
    this.session.transport = this.transport.getSnapshot();
    this.notifyAllListeners();
  }

  public pressRecordReady(destructiveEraseConfirmed = false): {
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  } {
    const check = this.recordingEngine.validateStartRecording(
      this.session,
      this.availablePhysicalInputs,
      destructiveEraseConfirmed
    );
    if (!check.allowed) {
      return {
        ok: false,
        requiresDestructiveConfirmation: check.requiresDestructiveConfirmation,
        warningMessage: check.warningMessage,
        errorMessage: check.errorMessage,
      };
    }
    this.disarmLoopForRecordingIfActive();
    this.transport.pressRecordReady();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'recordReady' });
    this.notifyAllListeners();
    return { ok: true };
  }

  public async startOrPunchInRecord(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    try {
      await this.ensureAudioContext();
    } catch (err) {
      const msg =
        this.audioEngineError ??
        (err instanceof Error ? err.message : 'No se pudo inicializar el motor de audio.');
      return {
        ok: false,
        errorMessage: msg,
      };
    }

    if (this.externalSourceMode === 'microphone') {
      const md = this.getMediaDevicesApi();
      const neededDevices = new Set<string>();
      for (const ch of this.session.mixer.channels) {
        if (isExternalChannelInput(ch.inputSelect) && ch.recArmed !== false) {
          const devId = ch.audioInputDeviceId ?? 'default';
          if (devId !== 'test-synth' && !this.deviceStreams.has(devId)) {
            neededDevices.add(devId);
          }
        }
      }
      if (neededDevices.size > 0 && md?.getUserMedia) {
        let lastConnectErr: string | undefined;
        for (const devId of neededDevices) {
          const res = await this.connectAudioInputDevice(devId);
          if (!res.ok && res.error) {
            lastConnectErr = res.error;
            if (!this.micStream && this.deviceStreams.size === 0) break;
          }
        }
        if (lastConnectErr && !this.micStream && this.deviceStreams.size === 0) {
          return {
            ok: false,
            errorMessage: lastConnectErr,
          };
        }
      } else if (!this.micStream && this.deviceStreams.size === 0 && md?.getUserMedia) {
        const res = await this.connectMicrophone();
        if (!res.ok && res.error) {
          return {
            ok: false,
            errorMessage: res.error,
          };
        }
      }
    }

    const check = this.recordingEngine.validateStartRecording(
      this.session,
      this.availablePhysicalInputs,
      destructiveEraseConfirmed
    );

    if (!check.allowed || !check.routing) {
      return {
        ok: false,
        requiresDestructiveConfirmation: check.requiresDestructiveConfirmation,
        warningMessage: check.warningMessage,
        errorMessage: check.errorMessage,
      };
    }

    if (this.session.recordingMode === 'four-channel') {
      this.recordingEngine.executeFourChannelPreErase(this.session, this.cassette, this.tape);
      this.recomputeTrackSignalActivity();
      for (let tr = 0; tr < 4; tr++) {
        this.postWorkletMessage({
          type: 'eraseTrackRange',
          trackIndex: tr,
          startSample: 0,
          endSample: this.tape.totalSamplesPerTrack,
          residualAttenuation: 0,
        });
      }
    }

    this.disarmLoopForRecordingIfActive();
    this.activeRecordStartMeters = this.transport.getSnapshot().positionMeters;
    this.activeRecordTracks = [...check.routing.armedTrackIndices];
    this.activeRecordGen = 1;
    this.transport.pressRecord();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'record' });
    this.notifyAllListeners();
    return { ok: true };
  }

  public togglePunchInOut(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    const state = this.transport.getSnapshot().state;
    if (state === 'RECORD') {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
      this.transport.punchOutToPlay();
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
      this.notifyAllListeners();
      return Promise.resolve({ ok: true });
    }
    return this.startOrPunchInRecord(destructiveEraseConfirmed);
  }

  private finalizeActiveRecordingRegion(endMeters: number): void {
    if (this.activeRecordStartMeters === null || this.activeRecordTracks.length === 0) return;
    const start = this.activeRecordStartMeters;
    if (endMeters > start + 0.002) {
      for (const idx of this.activeRecordTracks) {
        this.recordingEngine.commitRecordedRegion({
          session: this.session,
          cassette: this.cassette,
          trackIndex: idx,
          startMeters: start,
          endMeters,
          generation: this.activeRecordGen,
          recordingLevel: 0,
          dbxEnabled:
            this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
            this.session.mixer.dbxGlobalEnabled,
          operationType: this.session.recordingMode === 'four-channel' ? 'four-ch-rec' : 'punch-in',
        });
      }
    }
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
    this.recomputeTrackSignalActivity();
  }

  public stop(): void {
    const pos = this.transport.getSnapshot().positionMeters;
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressStop();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'stop' });
    this.notifyAllListeners();
  }

  public pause(): void {
    const pos = this.transport.getSnapshot().positionMeters;
    if (this.activeRecordStartMeters !== null && this.transport.getSnapshot().state === 'RECORD') {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressPause();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'pause' });
    this.notifyAllListeners();
  }

  public rewind(): void {
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressRewind();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'rewind' });
    this.notifyAllListeners();
  }

  public fastForward(): void {
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressFastForward();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'fastForward' });
    this.notifyAllListeners();
  }

  public zeroReturn(): void {
    if (!this.hardwareConfig.controls.hasZeroReturn) {
      return;
    }
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(this.transport.getSnapshot().positionMeters);
    }
    this.transport.pressZeroReturn();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'zeroReturn' });
    this.notifyAllListeners();
  }

  public resetZeroCounter(): void {
    this.transport.resetZeroCounter();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'resetZeroCounter' });
    this.notifyAllListeners();
  }

  public seekToMeters(targetMeters: number): void {
    const curSnap = this.transport.getSnapshot();
    if (curSnap.state === 'RECORD') {
      if (this.activeRecordStartMeters !== null) {
        this.finalizeActiveRecordingRegion(curSnap.positionMeters);
      }
      this.transport.punchOutToPlay();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
    }
    this.transport.seekToMeters(targetMeters);
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.cassette.currentPositionMeters = nextSnap.positionMeters;
    this.postWorkletMessage({ type: 'restoreTransport', snapshot: nextSnap });
    this.notifyAllListeners();
  }

  /**
   * Executes authentic magnetic bounce (Spec 14.1–14.2) through the complete
   * Playback -> DBX Decoder -> Mixer -> DBX Encoder -> Record Amp/Tape chain.
   */
  public bounceTracks(
    sourceTrackIndices: number[],
    targetTrackIndex: 0 | 1 | 2 | 3
  ): { ok: boolean; error?: string } {
    this.stop();
    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const durationSec = Math.max(
      4,
      metersToNominalSeconds(maxEndMeters, this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec)
    );

    const res = this.recordingEngine.executeMagneticBounce({
      session: this.session,
      cassette: this.cassette,
      tape: this.tape,
      sourceTrackIndices,
      targetTrackIndex,
      durationSeconds: durationSec,
      processBounceAudio: (durationSamples) => {
        // Use isolated offline Transport + Kernel starting at 0 in PLAY mode over source tracks
        const bounceTransport = new TransportEngine(
          this.cassette.totalLengthMeters,
          this.hardwareConfig.transport,
          this.hardwareConfig.cassette.defaultFormatSpec,
          { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
        );
        const bounceKernel = new Tascam244DspKernel(
          this.session.sampleRate,
          this.tape,
          bounceTransport,
          this.hardwareConfig
        );
        bounceKernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
        bounceKernel.setMasterFader(this.session.mixer.masterFader, true);
        bounceKernel.setUniversalRoutingConfig(this.ensureUniversalRouting(), true);
        bounceKernel.setCassetteProfile(
          this.cassette.formulationId,
          0.5,
          this.cassette.magneticState.coercivityRetention,
          this.cassette.defects
        );
        for (let i = 0; i < 4; i++) {
          const isSource = sourceTrackIndices.includes(i);
          bounceKernel.setChannelState(
            i,
            {
              ...this.session.mixer.channels[i],
              inputSelect: isSource ? 'tape' : 'off',
              monitorEnabled: false,
              monitorLevel: 0,
              busLAssign: 'off',
              busRAssign: 'off',
            },
            true
          );
        }

        bounceTransport.pressPlay();

        const rendered = renderKernelOffline({
          kernel: bounceKernel,
          totalSamples: durationSamples,
          blockSize: 256,
        });

        // Pass summed L+R through target active NR Encoder (DBX / Dolby B) + MagneticTapeStage!
        const encoder = this.createActiveRecordNrEncoder();
        const tapeStage = new MagneticTapeStage(this.session.sampleRate, this.hardwareConfig.tapeStage);
        tapeStage.configure(
          this.cassette.formulationId,
          0.5,
          this.cassette.magneticState.coercivityRetention
        );
        const mono = new Float32Array(durationSamples);
        for (let i = 0; i < durationSamples; i++) {
          const sumInternal = ((rendered.left[i] + rendered.right[i]) * 0.5) / 2.5;
          const enc = encoder ? encoder.processSample(sumInternal) : sumInternal;
          mono[i] = tapeStage.processRecordSample(enc);
        }
        return mono;
      },
    });

    if (res.ok) {
      this.syncSessionToKernel(true, 'tracks', [targetTrackIndex]);
      this.recomputeTrackSignalActivity();
      this.onUpdate?.();
    }
    return { ok: res.ok, error: res.error };
  }

  /**
   * Renders stereo master mixdown offline via the exact same DSP kernel
   * and returns both downloadable 24-bit PCM 48kHz WAV Blob and ExternalStereoSupport metadata (Spec 14.3).
   */
  public renderStereoMixdown(deviceUsed = 'Grabador Estéreo Externo (CrO₂)'): {
    wavBlob: Blob;
    externalSupport: ExternalStereoSupport;
  } {
    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const rate = 1 + this.transport.getSnapshot().pitchFraction;
    const durationSec = Math.max(
      2,
      metersToNominalSeconds(maxEndMeters, this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec) /
        Math.max(0.75, rate)
    );
    const totalSamples = Math.ceil(durationSec * this.session.sampleRate);

    const offTransport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      { hasZeroReturn: this.hardwareConfig.controls.hasZeroReturn }
    );
    offTransport.setPitch(this.transport.getSnapshot().pitchFraction);
    const offKernel = new Tascam244DspKernel(
      this.session.sampleRate,
      this.tape,
      offTransport,
      this.hardwareConfig
    );
    offKernel.setMonitoringMode('remix');
    offKernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
    offKernel.setMasterFader(this.session.mixer.masterFader, true);
    offKernel.setAuxReturnGain(this.auxReturnGainState, true);
    offKernel.aux.setLoopbackEnabled(this.auxLoopbackState);
    offKernel.setUniversalRoutingConfig(this.ensureUniversalRouting(), true);
    offKernel.setCassetteProfile(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    for (let i = 0; i < 4; i++) {
      offKernel.setChannelState(
        i,
        {
          ...this.session.mixer.channels[i],
          monitorEnabled: false,
          monitorLevel: 0,
        },
        true
      );
    }

    offTransport.pressPlay();

    const rendered = renderKernelOffline({
      kernel: offKernel,
      totalSamples,
      blockSize: 256,
    });

    const offlineOutCfg = offKernel.routingEngine.getOutputGain('output-offline-render');
    const offlineGain = offlineOutCfg.enabled ? offlineOutCfg.gain : 0;
    if (Math.abs(offlineGain - 1) > 1e-4) {
      for (let i = 0; i < totalSamples; i++) {
        rendered.left[i] *= offlineGain;
        rendered.right[i] *= offlineGain;
      }
    }

    const wavArrayBuffer = encodePcmWav(
      [rendered.left, rendered.right],
      this.session.sampleRate,
      PROJECT_PCM_BIT_DEPTH
    );
    const wavBlob = new Blob([wavArrayBuffer], { type: 'audio/wav' });

    const externalSupport = createExternalStereoSupport({
      id: `ext-${Date.now()}`,
      title: `${this.cassette.shellState.label} — Mix Estéreo`,
      deviceUsed,
      sourceMachineId: this.session.machineId,
      sourceCassetteId: this.cassette.id,
      sampleRate: this.session.sampleRate,
      left: rendered.left,
      right: rendered.right,
    });

    this.session.history.push({
      id: `op-mix-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      type: 'export-mixdown',
      detail: `Mixdown estéreo exportado a soporte externo (${deviceUsed}, 48kHz 24-bit PCM).`,
    });
    this.onUpdate?.();

    return { wavBlob, externalSupport };
  }

  public importExternalMixdownToTrackPair(
    support: ExternalStereoSupport,
    targetPair: StereoTrackPair
  ): { tracksWritten: [number, number] } {
    this.stop();
    const res = this.recordingEngine.rerecordExternalMixdownToTrackPair({
      session: this.session,
      cassette: this.cassette,
      tape: this.tape,
      external: support,
      targetPair,
      processChannelThroughRecordChain: (monoAudio) => {
        const resampled =
          support.sampleRate !== this.session.sampleRate
            ? resampleFloat32Sinc(monoAudio, support.sampleRate, this.session.sampleRate)
            : monoAudio;
        const encoder = this.createActiveRecordNrEncoder();
        const tapeStage = new MagneticTapeStage(this.session.sampleRate, this.hardwareConfig.tapeStage);
        tapeStage.configure(
          this.cassette.formulationId,
          0.5,
          this.cassette.magneticState.coercivityRetention
        );
        const out = new Float32Array(resampled.length);
        for (let i = 0; i < resampled.length; i++) {
          const internal = resampled[i] / 2.5;
          const enc = encoder ? encoder.processSample(internal) : internal;
          out[i] = tapeStage.processRecordSample(enc);
        }
        return out;
      },
    });
    this.syncSessionToKernel(true, 'tracks', res.tracksWritten);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return res;
  }

  public hasChannelRecordedAudio(trackIndex: 0 | 1 | 2 | 3): boolean {
    const recordings = this.session.tracks[trackIndex]?.recordings;
    return (recordings ? recordings.length > 0 : false) || this.tape.getAllocatedChunkCount(trackIndex) > 0;
  }

  /**
   * Decodes a user-selected WAV, MP3, or FLAC file into independent Float32Array channels
   * WITHOUT modifying any tape track, channel, or session state.
   */
  public async decodeAudioFileForChannelImport(file: File): Promise<DecodedAudioFile> {
    const arr = await file.arrayBuffer();
    let nativeDecoder: AudioBufferDecodeCapable | null = this.ctx;
    if (!nativeDecoder && typeof window !== 'undefined') {
      const hasAudioCtx =
        typeof window.AudioContext === 'function' ||
        typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext === 'function';
      if (hasAudioCtx) {
        try {
          nativeDecoder = await this.ensureAudioContext();
        } catch {
          nativeDecoder = null;
        }
      }
    }
    return decodeAudioFileBuffer({
      arrayBuffer: arr,
      fileName: file.name,
      mimeType: file.type,
      nativeDecoder,
    });
  }

  /**
   * Imports raw float32 audio onto a track while:
   * 1) converting sample rate without altering pitch/speed (sinc SRC to 48,000 Hz),
   * 2) storing an untouched immutable canonical 48 kHz float32 source asset (24-bit PCM standard),
   * 3) printing destructively onto tape through active NR + MagneticTapeStage.
   */
  public importFloat32ToTrack(
    trackIndex: 0 | 1 | 2 | 3,
    monoInput: Float32Array,
    sourceSampleRate: number,
    label = `Pista ${trackIndex + 1} Importada`,
    options?: {
      replaceFullTrack?: boolean;
      setInputSelectTape?: boolean;
      deferSync?: boolean;
    }
  ): ImmutableSourceAsset {
    this.stop();
    const canonicalMono = resampleFloat32Sinc(monoInput, sourceSampleRate, this.session.sampleRate);
    const maxSamples = Math.min(this.tape.totalSamplesPerTrack, canonicalMono.length);
    const clippedMono = canonicalMono.subarray(0, maxSamples);

    const assetId = `src-${Date.now()}-${trackIndex + 1}-${Math.random().toString(36).slice(2, 6)}`;
    const asset: ImmutableSourceAsset = {
      id: assetId,
      label,
      originalSampleRate: sourceSampleRate,
      projectSampleRate: this.session.sampleRate,
      bitDepth: PROJECT_PCM_BIT_DEPTH,
      channels: 1,
      lengthSamples: clippedMono.length,
      createdAtIso: new Date().toISOString(),
      channelData: [new Float32Array(clippedMono)],
    };
    this.immutableSources.set(assetId, asset);
    if (!this.session.sourceAssets) {
      this.session.sourceAssets = {};
    }
    this.session.sourceAssets[assetId] = {
      id: asset.id,
      label: asset.label,
      originalSampleRate: asset.originalSampleRate,
      projectSampleRate: asset.projectSampleRate,
      bitDepth: asset.bitDepth,
      channels: asset.channels,
      lengthSamples: asset.lengthSamples,
      createdAtIso: asset.createdAtIso,
    };

    if (options?.replaceFullTrack) {
      this.tape.eraseRange(trackIndex, 0, this.tape.totalSamplesPerTrack, 0);
      this.session.tracks[trackIndex].recordings = [];
    } else {
      this.tape.eraseRange(trackIndex, 0, clippedMono.length, 0);
    }

    const useDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled;
    const encoder = this.createActiveRecordNrEncoder();
    const tapeStage = new MagneticTapeStage(this.session.sampleRate, this.hardwareConfig.tapeStage);
    tapeStage.configure(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention
    );

    const printBuf = new Float32Array(clippedMono.length);
    for (let i = 0; i < clippedMono.length; i++) {
      const internal = clippedMono[i] * NOMINAL_0VU_INTERNAL;
      const enc = encoder ? encoder.processSample(internal) : internal;
      printBuf[i] = tapeStage.processRecordSample(enc);
    }
    this.tape.writeBlock(trackIndex, 0, printBuf, clippedMono.length);

    this.recordingEngine.commitRecordedRegion({
      session: this.session,
      cassette: this.cassette,
      trackIndex,
      startMeters: 0,
      endMeters: nominalSecondsToMeters(
        clippedMono.length / this.session.sampleRate,
        this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec
      ),
      generation: 1,
      recordingLevel: 0,
      dbxEnabled: useDbx,
      operationType: 'record',
    });

    if (options?.setInputSelectTape) {
      this.session.mixer.channels[trackIndex].inputSelect = 'tape';
    }

    if (!options?.deferSync) {
      this.syncSessionToKernel(true, 'tracks', [trackIndex]);
      this.recomputeTrackSignalActivity();
      this.onUpdate?.();
    }
    return asset;
  }

  public importDecodedMonoToChannel(
    channelIndex: 0 | 1 | 2 | 3,
    decoded: DecodedAudioFile
  ): ImmutableSourceAsset {
    if (decoded.channelData.length < 1) {
      throw new Error('El archivo de audio no contiene canales válidos.');
    }
    return this.importFloat32ToTrack(
      channelIndex,
      decoded.channelData[0],
      decoded.sampleRate,
      decoded.fileName,
      { replaceFullTrack: true, setInputSelectTape: true }
    );
  }

  public importDecodedStereoToChannels(
    leftChannelIndex: 0 | 1 | 2 | 3,
    rightChannelIndex: 0 | 1 | 2 | 3,
    decoded: DecodedAudioFile
  ): {
    ok: boolean;
    error?: string;
    leftAsset?: ImmutableSourceAsset;
    rightAsset?: ImmutableSourceAsset;
  } {
    if (leftChannelIndex === rightChannelIndex) {
      return {
        ok: false,
        error: 'No está permitido asignar los canales L y R al mismo canal de C.A.S.E.',
      };
    }
    if (decoded.channelData.length < 2) {
      return {
        ok: false,
        error: 'El archivo seleccionado es mono y no contiene un canal R independiente.',
      };
    }

    const leftAsset = this.importFloat32ToTrack(
      leftChannelIndex,
      decoded.channelData[0],
      decoded.sampleRate,
      `${decoded.fileName} (L)`,
      { replaceFullTrack: true, setInputSelectTape: true, deferSync: true }
    );
    const rightAsset = this.importFloat32ToTrack(
      rightChannelIndex,
      decoded.channelData[1],
      decoded.sampleRate,
      `${decoded.fileName} (R)`,
      { replaceFullTrack: true, setInputSelectTape: true, deferSync: true }
    );

    this.syncSessionToKernel(true, 'tracks', [leftChannelIndex, rightChannelIndex]);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return { ok: true, leftAsset, rightAsset };
  }

  public async importAudioFileToTrack(trackIndex: 0 | 1 | 2 | 3, file: File): Promise<void> {
    const decoded = await this.decodeAudioFileForChannelImport(file);
    this.importDecodedMonoToChannel(trackIndex, decoded);
  }

  public simulateStorageAging(yearsElapsed: number, tempC = 26, humidityPct = 62): { printThroughEvents: number } {
    this.stop();
    const res = applyStorageAging({
      cassette: this.cassette,
      tape: this.tape,
      yearsElapsed,
      ambientTempC: tempC,
      relativeHumidityPct: humidityPct,
      sampleRate: this.session.sampleRate,
      cassetteFormat: this.hardwareConfig.cassette.defaultFormatSpec,
    });
    this.syncSessionToKernel(true);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return res;
  }

  public addPhysicalDefectAtCurrentPosition(params: {
    type: TapeDefect['type'];
    severity: number;
    lengthMeters: number;
    affectedTracks: Array<1 | 2 | 3 | 4>;
  }): void {
    const pos = this.transport.getSnapshot().positionMeters;
    addPhysicalTapeDefect(this.cassette, {
      type: params.type,
      position: pos,
      length: Math.max(0.01, Math.min(this.cassette.totalLengthMeters - pos, params.lengthMeters)),
      severity: params.severity,
      affectedTracks: params.affectedTracks,
    });
    this.kernel?.setCassetteProfile(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: 0.5,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
    });
    this.onUpdate?.();
  }

  public removePhysicalDefect(defectId: string): void {
    this.cassette.defects = this.cassette.defects.filter((d) => d.id !== defectId);
    this.kernel?.setCassetteProfile(
      this.cassette.formulationId,
      0.5,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: 0.5,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
    });
    this.onUpdate?.();
  }

  public dispose(): void {
    this.stop();
    this.postWorkletMessage({ type: 'dispose' });

    for (const resolve of this.pendingTapeSyncResolvers.values()) {
      resolve();
    }
    this.pendingTapeSyncResolvers.clear();

    const safeDisconnect = (node: AudioNode | null) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // ignore already-disconnected errors
      }
    };

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.onprocessorerror = null;
      safeDisconnect(this.workletNode);
      this.workletNode = null;
    }
    if (this.fallbackProcessorNode) {
      this.fallbackProcessorNode.onaudioprocess = null;
      safeDisconnect(this.fallbackProcessorNode);
      this.fallbackProcessorNode = null;
    }
    const md = this.getMediaDevicesApi();
    if (md?.removeEventListener && this.deviceChangeHandler) {
      md.removeEventListener('devicechange', this.deviceChangeHandler);
      this.deviceChangeHandler = null;
    }

    safeDisconnect(this.inputMerger);
    safeDisconnect(this.micInputGain);
    safeDisconnect(this.testSynthGain);
    safeDisconnect(this.micSplitter);
    safeDisconnect(this.micSource);
    if (this.slotInputGains) {
      this.slotInputGains.forEach((g) => safeDisconnect(g));
      this.slotInputGains = null;
    }
    if (this.slotAnalysers) {
      this.slotAnalysers.forEach((a) => safeDisconnect(a));
      this.slotAnalysers = null;
    }
    this.analyserScratch = null;
    for (const cleanup of this.deviceStreamTrackCleanups.values()) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
    this.deviceStreamTrackCleanups.clear();
    for (const entry of this.deviceStreams.values()) {
      safeDisconnect(entry.splitter);
      safeDisconnect(entry.source);
      entry.stream.getTracks?.().forEach((t) => t.stop());
    }
    this.deviceStreams.clear();
    this.inputMerger = null;
    this.micInputGain = null;
    this.testSynthGain = null;
    this.micSplitter = null;
    this.micSource = null;

    if (this.micStream) {
      this.micStream.getTracks?.().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.kernel = null;
    this.fallbackTelemetryScratch = null;
    this.fallbackIdentityInputs = null;
    this.fallbackSilentInput = null;
    this.fallbackInResamplers = null;
    this.fallbackOutResamplerL = null;
    this.fallbackOutResamplerR = null;
    this.fallbackInQueue = null;
    this.fallbackInRingReadIdx = null;
    this.fallbackInRingCount = null;
    this.fallbackResampIn = null;
    this.fallbackOutL = null;
    this.fallbackOutR = null;
    this.fallbackLineOutL = null;
    this.fallbackLineOutR = null;
    this.audioBackend = 'uninitialized';
    this.onUpdate = undefined;
    this.liveTelemetryListeners.clear();
  }
}
