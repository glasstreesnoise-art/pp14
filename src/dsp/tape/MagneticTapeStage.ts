import type { TapeStageHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import { TAPE_PROFILES, TapeFormulationId } from './TapeProfiles';

/**
 * Separates frequency-dependent SOL (HF self-erasure), MOL (LF/mid hysteresis & THD),
 * bias deviation (deltaBias), magnetic compression, and modulation/magnetic noise
 * per Spec 11.1–11.4.
 * Uses selective 2x oversampling in the non-linear hysteresis/saturation stage.
 */
export class MagneticTapeStage {
  private readonly sampleRate: number;
  private profileId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;

  private readonly solDriveScale: number;
  private readonly noiseScale: number;
  private readonly hysteresisMemory: number;
  private readonly imModulationDepth: number;

  // Separate frequency bands to model MOL (low/mid) vs SOL (HF self-erasure) independently
  private readonly hfSplitterLp: BiquadFilter;
  private readonly biasTiltFilter: BiquadFilter;
  private readonly playback70usFilter: BiquadFilter;
  private readonly contourFilter: BiquadFilter;

  private prevLowSample = 0;
  private prevHighSample = 0;
  private hysteresisFlux = 0;
  private noiseSeed = 2441982;

  private sensGain = 1;
  private effectiveDrive = 0.2;
  private molCeiling = NOMINAL_0VU_INTERNAL;
  private solCeiling = NOMINAL_0VU_INTERNAL;
  private baseNoiseAmp = 0;
  private modNoiseAmp = 0;

  constructor(sampleRate: number, stageConfig?: TapeStageHardwareConfig) {
    this.sampleRate = sampleRate;
    const hfSplitterHz = stageConfig?.hfSplitterHz.value ?? 3200;
    const playbackEqCornerHz = stageConfig?.playbackEqCornerHz.value ?? 2274;
    const playbackEqShelfDb = stageConfig?.playbackEqShelfDb.value ?? -1.5;
    this.solDriveScale = stageConfig?.solDriveScale.value ?? 1.45;
    this.noiseScale = stageConfig?.noiseScale.value ?? 1.0;
    this.hysteresisMemory = stageConfig?.hysteresisMemory?.value ?? 0;
    this.imModulationDepth = stageConfig?.imModulationDepth?.value ?? 0;

    this.hfSplitterLp = new BiquadFilter(sampleRate);
    this.biasTiltFilter = new BiquadFilter(sampleRate);
    this.playback70usFilter = new BiquadFilter(sampleRate);
    this.contourFilter = new BiquadFilter(sampleRate);

    this.hfSplitterLp.setParameters('lowpass', hfSplitterHz, 0.707, 0, true);
    // 70 µs tape EQ: subtle calibrated shelf balancing record pre-emphasis & Permalloy head response
    this.playback70usFilter.setParameters('highshelf', playbackEqCornerHz, 0.707, playbackEqShelfDb, true);
    this.reconfigureBiasAndProfile(true);
  }

  public configure(profileId: TapeFormulationId, machineBias: number, coercivityRetention = 1.0): void {
    const changed =
      this.profileId !== profileId ||
      Math.abs(this.machineBias - machineBias) > 1e-4 ||
      Math.abs(this.coercivityRetention - coercivityRetention) > 1e-4;
    this.profileId = profileId;
    this.machineBias = Math.max(0, Math.min(1, machineBias));
    this.coercivityRetention = Math.max(0.25, Math.min(1.0, coercivityRetention));
    if (changed) {
      this.reconfigureBiasAndProfile(false);
    }
  }

  private reconfigureBiasAndProfile(immediate: boolean): void {
    const profile = TAPE_PROFILES[this.profileId];
    const deltaBias = this.machineBias - profile.optimalBias.value;
    // Under-bias boosts HF slightly (+dB) while increasing distortion; over-bias softens HF (-dB)
    const biasHfDb = -deltaBias * 9.0;
    this.biasTiltFilter.setParameters('highshelf', 5500, 0.707, biasHfDb, immediate);
    this.contourFilter.setParameters('highshelf', 3800, 0.707, profile.hfContourDb.value, immediate);
    this.sensGain = Math.pow(10, profile.sensitivityDb.value / 20) * this.coercivityRetention;
    this.effectiveDrive = Math.max(0.08, profile.thdDriveCoeff.value * (1 - deltaBias * 0.85));
    this.molCeiling = NOMINAL_0VU_INTERNAL * Math.pow(10, profile.mol315HzOver0VuDb.value / 20);
    this.solCeiling = NOMINAL_0VU_INTERNAL * Math.pow(10, profile.sol10kHzOver0VuDb.value / 20);
    this.baseNoiseAmp = profile.noiseFloorInternal.value * this.noiseScale;
    this.modNoiseAmp = profile.modulationNoiseCoeff.value * this.noiseScale;
  }

  public reset(): void {
    this.hfSplitterLp.resetState();
    this.biasTiltFilter.resetState();
    this.playback70usFilter.resetState();
    this.contourFilter.resetState();
    this.prevLowSample = 0;
    this.prevHighSample = 0;
    this.hysteresisFlux = 0;
  }

  private nextNoise(): number {
    this.noiseSeed = (this.noiseSeed * 1664525 + 1013904223) >>> 0;
    return (this.noiseSeed / 0xffffffff) * 2 - 1;
  }

  private saturatingCurve(x: number, ceiling: number, driveCoeff: number): number {
    // Smooth odd+even tape hysteresis compression calibrated so 315Hz @ 0 VU (0.1) yields ~1.5% THD
    const norm = x / ceiling;
    const absN = Math.abs(norm);
    const shaped =
      absN < 0.0001
        ? norm
        : Math.tanh(norm * (1 + driveCoeff)) / Math.tanh(1 + driveCoeff) +
          0.008 * driveCoeff * norm * norm;
    return shaped * ceiling;
  }

  /**
   * Record-side magnetic imprint onto tape medium (after DBX Encoder & Record Amp).
   */
  public processRecordSample(input: number): number {
    const preTilted = this.biasTiltFilter.processSample(input * this.sensGain);
    const lowBand = this.hfSplitterLp.processSample(preTilted);
    const highBand = preTilted - lowBand;

    const effectiveDrive = this.effectiveDrive;
    const molCeiling = this.molCeiling;
    const solCeiling = this.solCeiling;

    // 2x oversampled MOL saturation (low/mid)
    const midLow = 0.5 * (this.prevLowSample + lowBand);
    const satLowRaw =
      0.5 *
      (this.saturatingCurve(midLow, molCeiling, effectiveDrive) +
        this.saturatingCurve(lowBand, molCeiling, effectiveDrive));
    this.prevLowSample = lowBand;

    // Optional magnetic hysteresis remanence memory when enabled by machine stageConfig
    let satLow = satLowRaw;
    if (this.hysteresisMemory > 0) {
      this.hysteresisFlux =
        this.hysteresisFlux * (1 - this.hysteresisMemory) + satLowRaw * this.hysteresisMemory;
      satLow = satLowRaw * (1 - this.hysteresisMemory * 0.25) + this.hysteresisFlux * (this.hysteresisMemory * 0.25);
    }

    // 2x oversampled SOL level-dependent HF compression / self-erasure + LF flux IM
    const midHigh = 0.5 * (this.prevHighSample + highBand);
    const lfFluxMod =
      this.imModulationDepth > 0
        ? 1 + (Math.abs(satLow) / molCeiling) * this.imModulationDepth
        : 1;
    const solDrive = effectiveDrive * this.solDriveScale * lfFluxMod;
    const satHigh =
      0.5 *
      (this.saturatingCurve(midHigh, solCeiling, solDrive) +
        this.saturatingCurve(highBand, solCeiling, solDrive));
    this.prevHighSample = highBand;

    return satLow + satHigh;
  }

  /**
   * Playback-side tape medium output (magnetic noise + modulation noise + 70us de-emphasis),
   * strictly BEFORE DBX Decoder (Spec 5.2 & 10.4).
   */
  public processPlaybackSample(rawTapeSample: number, isTapeMoving: boolean): number {
    if (!isTapeMoving) return 0;

    // Base magnetic noise + signal-correlated modulation noise (Spec 11.1 & 11.3)
    const baseNoise = this.nextNoise() * this.baseNoiseAmp;
    const modNoise =
      this.nextNoise() * Math.abs(rawTapeSample) * this.modNoiseAmp;

    const eqSignal = this.playback70usFilter.processSample(
      this.contourFilter.processSample(rawTapeSample)
    );

    return eqSignal + baseNoise + modNoise;
  }

  public getSampleRate(): number {
    return this.sampleRate;
  }

  public getMolCeiling(): number {
    return this.molCeiling;
  }
}
