import { BaxandallEq144 } from '../dsp/equalizers/BaxandallEq144';
import type { ChannelEqualizer } from '../dsp/equalizers/ChannelEqualizer';
import { ParametricEq244 } from '../dsp/equalizers/ParametricEq244';
import { BiquadFilter } from '../dsp/filters/BiquadFilter';
import {
  type ChannelPreamp,
  createChannelPreamp,
  NOMINAL_0VU_INTERNAL,
} from '../dsp/preamps/TascamPreamp';
import {
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../machines/HardwareModuleCatalog';
import type { MachineId } from '../machines/Machine';
import type { EqualizerHardwareConfig, PreampHardwareConfig } from '../machines/MachineHardwareConfig';
import { UniversalRoutingEngine } from '../routing/UniversalRoutingEngine';
import { ChannelMixerState } from '../session/Session';

export type AccessInsertType = 'bypass' | 'hpf-80hz' | 'soft-limiter' | 'warm-tilt';

export interface ChannelProcessOutput {
  preStageSample: number; // Post-Preamp + Access Send/Return
  preFaderPreInsert: number; // Post-Preamp before channel insert points
  postFaderPreInsert: number; // Post-Fader scaled clean preamp signal before channel inserts
  postEqFaderSample: number; // Post-EQ + Input Fader + post-fader inserts
  postFx1Sample: number; // Post-EQ after INSERT POST EQ 1 (and before INSERT POST EQ 2), pre-fader
  postEqSample: number; // Post-EQ pre-fader tap (post inserts)
  busL: number;
  busR: number;
  directToTrack: number;
  auxL: number;
  auxR: number;
}

const CHANNEL_ZERO_OUTPUT: ChannelProcessOutput = {
  preStageSample: 0,
  preFaderPreInsert: 0,
  postFaderPreInsert: 0,
  postEqFaderSample: 0,
  postFx1Sample: 0,
  postEqSample: 0,
  busL: 0,
  busR: 0,
  directToTrack: 0,
  auxL: 0,
  auxR: 0,
};


/**
 * Complete Portastudio Channel Strip DSP + Universal Insertion Hooks:
 *   Input (MIC/LINE | OFF | TAPE)
 *     -> [Insert: pre-preamp]
 *     -> Preamp + Trim (interchangeable per-channel hardware PRE module)
 *     -> [Insert: post-preamp / Access Send/Return]
 *     -> [Insert: pre-eq] -> Parametric or Baxandall Shelving EQ (interchangeable per-channel hardware EQ module) -> [Insert: post-eq]
 *     -> [Insert: pre-fader] -> Input Fader -> [Insert: post-fader]
 *     -> PAN -> BUS L / BUS R | [Insert: pre-record-bus] -> Direct Track
 */
export class MixerChannel {
  public preamp: ChannelPreamp;
  public eq: ChannelEqualizer;
  private readonly sampleRate: number;
  private readonly baseMachineId?: MachineId;
  private readonly basePreampConfig?: PreampHardwareConfig;
  private readonly baseEqualizerConfig?: EqualizerHardwareConfig;
  private readonly preampCache = new Map<string, ChannelPreamp>();
  private readonly eqCache = new Map<string, ChannelEqualizer>();
  private activePreampKey = '__base__';
  private activeEqKey = '__base__';
  private readonly insertHpf: BiquadFilter;
  private readonly insertTilt: BiquadFilter;
  private readonly auxFormat: 'mono' | 'stereo';
  private readonly outputScratch: ChannelProcessOutput = { ...CHANNEL_ZERO_OUTPUT };

  private insertType: AccessInsertType = 'bypass';
  private state: ChannelMixerState;

  private smoothedFader = 0.7;
  private smoothedPan = 0;
  private smoothedAuxGain = 0;
  private smoothedAuxPan = 0;
  private cachedFaderGain = 1;
  private cachedPanCos = Math.SQRT1_2;
  private cachedPanSin = Math.SQRT1_2;
  private cachedAuxCos = Math.SQRT1_2;
  private cachedAuxSin = Math.SQRT1_2;

  constructor(
    sampleRate: number,
    initialState: ChannelMixerState,
    hardware?: {
      machineId?: MachineId;
      preamp?: PreampHardwareConfig;
      equalizer?: EqualizerHardwareConfig;
      auxFormat?: 'mono' | 'stereo';
    }
  ) {
    this.sampleRate = sampleRate;
    this.baseMachineId = hardware?.machineId;
    this.basePreampConfig = hardware?.preamp;
    this.baseEqualizerConfig = hardware?.equalizer;

    const basePreamp = createChannelPreamp(sampleRate, hardware?.preamp);
    const baseEq = this.createEqualizerInstance(hardware?.equalizer);
    this.preampCache.set('__base__', basePreamp);
    this.eqCache.set('__base__', baseEq);

    this.preamp = basePreamp;
    this.eq = baseEq;
    this.auxFormat = hardware?.auxFormat ?? 'stereo';
    this.insertHpf = new BiquadFilter(sampleRate);
    this.insertTilt = new BiquadFilter(sampleRate);

    this.insertHpf.setParameters('highpass', 80, 0.707, 0, true);
    this.insertTilt.setParameters('highshelf', 2500, 0.707, -2.5, true);

    this.state = { ...initialState };
    this.applyState(initialState, true);
  }

  private createEqualizerInstance(eqConfig?: EqualizerHardwareConfig): ChannelEqualizer {
    return eqConfig?.topology === 'two-band-shelving'
      ? new BaxandallEq144(this.sampleRate, eqConfig)
      : new ParametricEq244(this.sampleRate, eqConfig);
  }

  private resolvePreampInstance(preampModelId?: MachineId): boolean {
    const requestedKey =
      !preampModelId || (this.baseMachineId && preampModelId === this.baseMachineId)
        ? '__base__'
        : preampModelId;
    if (requestedKey === this.activePreampKey) {
      return false;
    }

    let instance = this.preampCache.get(requestedKey);
    if (!instance) {
      const resolved = resolvePreampModuleConfig(preampModelId, this.basePreampConfig);
      if (this.baseMachineId && resolved.modelId === this.baseMachineId) {
        instance = this.preampCache.get('__base__')!;
      } else {
        instance = createChannelPreamp(this.sampleRate, resolved.config);
      }
      this.preampCache.set(requestedKey, instance);
    }

    if (instance !== this.preamp) {
      instance.reset();
      this.preamp = instance;
      this.activePreampKey = requestedKey;
      return true;
    }
    this.activePreampKey = requestedKey;
    return false;
  }

  private resolveEqInstance(eqModelId?: MachineId): boolean {
    const requestedKey =
      !eqModelId || (this.baseMachineId && eqModelId === this.baseMachineId)
        ? '__base__'
        : eqModelId;
    if (requestedKey === this.activeEqKey) {
      return false;
    }

    let instance = this.eqCache.get(requestedKey);
    if (!instance) {
      const resolved = resolveEqualizerModuleConfig(eqModelId, this.baseEqualizerConfig);
      if (this.baseMachineId && resolved.modelId === this.baseMachineId) {
        instance = this.eqCache.get('__base__')!;
      } else {
        instance = this.createEqualizerInstance(resolved.config);
      }
      this.eqCache.set(requestedKey, instance);
    }

    if (instance !== this.eq) {
      instance.reset();
      this.eq = instance;
      this.activeEqKey = requestedKey;
      return true;
    }
    this.activeEqKey = requestedKey;
    return false;
  }

  public setAccessInsert(type: AccessInsertType): void {
    this.insertType = type;
  }

  public getAccessInsert(): AccessInsertType {
    return this.insertType;
  }

  public applyState(next: ChannelMixerState, immediate = false): void {
    this.state = { ...next };
    const preampSwapped = this.resolvePreampInstance(next.preampModelId);
    const eqSwapped = this.resolveEqInstance(next.eqModelId);

    this.preamp.setTrimDb(next.trimDb, immediate || preampSwapped);
    this.eq.update(
      next.eqLowMidFreqHz,
      next.eqLowMidGainDb,
      next.eqMidHighFreqHz,
      next.eqMidHighGainDb,
      immediate || eqSwapped
    );
    if (immediate) {
      this.smoothedFader = next.fader;
      this.smoothedPan = next.pan;
      this.smoothedAuxGain = next.auxGain;
      this.smoothedAuxPan = next.auxPan;
      this.cachedFaderGain =
        this.smoothedFader <= 0.005 ? 0 : Math.pow(this.smoothedFader / 0.7, 1.8);
      const panAngle = ((this.smoothedPan + 1) * Math.PI) / 4;
      this.cachedPanCos = Math.cos(panAngle);
      this.cachedPanSin = Math.sin(panAngle);
      const auxAngle = ((this.smoothedAuxPan + 1) * Math.PI) / 4;
      this.cachedAuxCos = Math.cos(auxAngle);
      this.cachedAuxSin = Math.sin(auxAngle);
    }
  }

  public getState(): ChannelMixerState {
    return this.state;
  }

  public reset(): void {
    this.preamp.reset();
    this.eq.reset();
    this.insertHpf.resetState();
    this.insertTilt.resetState();
  }

  private processLegacyAccessInsert(x: number): number {
    switch (this.insertType) {
      case 'bypass':
        return x;
      case 'hpf-80hz':
        return this.insertHpf.processSample(x);
      case 'warm-tilt':
        return this.insertTilt.processSample(x);
      case 'soft-limiter': {
        const thresh = NOMINAL_0VU_INTERNAL * 2.2;
        if (Math.abs(x) <= thresh) return x;
        return Math.sign(x) * (thresh + thresh * 0.5 * Math.tanh((Math.abs(x) - thresh) / thresh));
      }
    }
  }

  public processSample(
    rawInput: number,
    routingEngine?: UniversalRoutingEngine,
    channelNumber?: number
  ): ChannelProcessOutput {
    if (this.state.inputSelect === 'off') {
      return CHANNEL_ZERO_OUTPUT;
    }

    const chNum = channelNumber ?? this.state.id;
    const chIdx = chNum - 1;
    const hasInserts = routingEngine ? routingEngine.hasActiveChannelInserts(chNum) : false;

    const prePreampSig = hasInserts
      ? routingEngine!.processChannelPoint(chIdx, 0, rawInput)
      : rawInput;

    // In TAPE mode, tape output enters post-Trim at nominal 0 VU; Trim operates exclusively on MIC/LINE
    const preamped = this.preamp.processSample(prePreampSig, this.state.inputSelect === 'mic-line');

    const postAccess = hasInserts
      ? routingEngine!.processChannelPoint(chIdx, 1, preamped)
      : routingEngine
      ? preamped
      : this.processLegacyAccessInsert(preamped);

    const preEqSig = hasInserts
      ? routingEngine!.processChannelPoint(chIdx, 2, postAccess)
      : postAccess;

    const eqOut = this.eq.processSample(preEqSig);

    const postEqSig = hasInserts
      ? routingEngine!.processChannelPostEq(chIdx, eqOut)
      : eqOut;
    const postFx1Sig = hasInserts
      ? routingEngine!.getChannelPostFx1Tap(chIdx)
      : eqOut;

    const preFaderSig = hasInserts
      ? routingEngine!.processChannelPoint(chIdx, 4, postEqSig)
      : postEqSig;

    if (this.smoothedFader !== this.state.fader) {
      const diff = this.state.fader - this.smoothedFader;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedFader = this.state.fader;
      } else {
        this.smoothedFader += diff * 0.015;
      }
      this.cachedFaderGain =
        this.smoothedFader <= 0.005 ? 0 : Math.pow(this.smoothedFader / 0.7, 1.8);
    }

    if (this.smoothedPan !== this.state.pan) {
      const diff = this.state.pan - this.smoothedPan;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedPan = this.state.pan;
      } else {
        this.smoothedPan += diff * 0.015;
      }
      const panAngle = ((this.smoothedPan + 1) * Math.PI) / 4;
      this.cachedPanCos = Math.cos(panAngle);
      this.cachedPanSin = Math.sin(panAngle);
    }

    if (this.smoothedAuxGain !== this.state.auxGain) {
      const diff = this.state.auxGain - this.smoothedAuxGain;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedAuxGain = this.state.auxGain;
      } else {
        this.smoothedAuxGain += diff * 0.015;
      }
    }

    if (this.smoothedAuxPan !== this.state.auxPan) {
      const diff = this.state.auxPan - this.smoothedAuxPan;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedAuxPan = this.state.auxPan;
      } else {
        this.smoothedAuxPan += diff * 0.015;
      }
      const auxAngle = ((this.smoothedAuxPan + 1) * Math.PI) / 4;
      this.cachedAuxCos = Math.cos(auxAngle);
      this.cachedAuxSin = Math.sin(auxAngle);
    }

    const faderGain = this.cachedFaderGain;
    const faderRawOut = preFaderSig * faderGain;
    const postFaderPreInsert = preamped * faderGain;

    const postFader = hasInserts
      ? routingEngine!.processChannelPoint(chIdx, 5, faderRawOut)
      : faderRawOut;

    // Equal-power stereo pan into BUS L / BUS R
    const busL = postFader * this.cachedPanCos;
    const busR = postFader * this.cachedPanSin;

    // AUX Send (Stereo on 244, Mono on 144; PRE takes before EQ & Fader, POST takes after EQ & Fader)
    let auxL = 0;
    let auxR = 0;
    if (this.state.auxMode !== 'off' && this.smoothedAuxGain > 0.001) {
      const auxSrc = this.state.auxMode === 'pre' ? postAccess : postFader;
      const auxAmp = auxSrc * this.smoothedAuxGain;
      if (this.auxFormat === 'mono') {
        auxL = auxAmp;
        auxR = auxAmp;
      } else {
        auxL = auxAmp * this.cachedAuxCos;
        auxR = auxAmp * this.cachedAuxSin;
      }
    }

    const directToTrack = hasInserts
      ? routingEngine!.processChannelPoint(chIdx, 6, postFader)
      : postFader;

    const out = this.outputScratch;
    out.preStageSample = postAccess;
    out.preFaderPreInsert = preamped;
    out.postFaderPreInsert = postFaderPreInsert;
    out.postEqFaderSample = postFader;
    out.postFx1Sample = postFx1Sig;
    out.postEqSample = preFaderSig;
    out.busL = busL;
    out.busR = busR;
    out.directToTrack = directToTrack;
    out.auxL = auxL;
    out.auxR = auxR;
    return out;
  }
}
