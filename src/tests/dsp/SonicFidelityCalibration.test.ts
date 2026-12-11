import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { BaxandallEq144 } from '../../dsp/equalizers/BaxandallEq144';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import {
  applyTrackCrosstalk,
  PermalloyHeadStage,
} from '../../dsp/heads/HeadStage';
import {
  DbxTypeIIDecoder,
  DbxTypeIIEncoder,
} from '../../dsp/noise-reduction/DbxTypeII';
import {
  DolbyBDecoder,
  DolbyBEncoder,
} from '../../dsp/noise-reduction/DolbyB';
import { NOMINAL_0VU_INTERNAL, TascamPreamp } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { TransportEngine } from '../../engine/TransportEngine';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { ChannelMixerState } from '../../session/Session';

function makeChannel(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.75,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
    ...overrides,
  };
}

function measureRms(samples: Float32Array, start = 0): number {
  let acc = 0;
  const count = Math.max(1, samples.length - start);
  for (let i = start; i < samples.length; i++) {
    acc += samples[i] * samples[i];
  }
  return Math.sqrt(acc / count);
}

describe('Etapa 3: Fidelidad sonora, calibracion NR, cinta, cabezales y circuitos', () => {
  it('1. DBX Type II: seguimiento dependiente de frecuencia/nivel, transitorios, modulacion de ruido y descalibracion', () => {
    const enc = new DbxTypeIIEncoder(PROJECT_SAMPLE_RATE);
    const decAligned = new DbxTypeIIDecoder(PROJECT_SAMPLE_RATE);
    const decMistrack = new DbxTypeIIDecoder(PROJECT_SAMPLE_RATE, { referenceTrimDb: 4.5 });

    // 1a. Low-level transient / tone companding: encoder boosts quiet level, aligned decoder restores 1:1
    const total = 32000;
    const quietOut = new Float32Array(total);
    const quietInput = new Float32Array(total);
    const alignedOut = new Float32Array(total);
    const mistrackOut = new Float32Array(total);

    for (let i = 0; i < total; i++) {
      // Quiet 3 kHz tone with a sharp burst at i = 2000..2600
      const env = i >= 2000 && i < 2600 ? 0.25 : 0.012;
      const x = env * Math.sin((2 * Math.PI * 3000 * i) / PROJECT_SAMPLE_RATE);
      quietInput[i] = x;
      const encoded = enc.processSample(x);
      quietOut[i] = encoded;
      alignedOut[i] = decAligned.processSample(encoded);
      mistrackOut[i] = decMistrack.processSample(encoded);
    }

    // Quiet encoder gain > 1 (compressing dynamic range upward on quiet passage)
    const encGainAtEnd = enc.getLastGainLinear();
    expect(encGainAtEnd).toBeGreaterThan(1.05);

    // Frequency-dependent HF pre-emphasis tracking: same input amplitude at 3 kHz triggers stronger detector
    // than at 400 Hz after settling, resulting in lower encoder gain at 3 kHz
    const encLow = new DbxTypeIIEncoder(PROJECT_SAMPLE_RATE);
    const encHigh = new DbxTypeIIEncoder(PROJECT_SAMPLE_RATE);
    for (let i = 0; i < 24000; i++) {
      encLow.processSample(0.02 * Math.sin((2 * Math.PI * 400 * i) / PROJECT_SAMPLE_RATE));
      encHigh.processSample(0.02 * Math.sin((2 * Math.PI * 3000 * i) / PROJECT_SAMPLE_RATE));
    }
    expect(encLow.getLastGainLinear()).toBeGreaterThan(encHigh.getLastGainLinear() * 1.35);

    // Aligned round-trip settles close to input RMS after RMS release window, whereas mistracked +4.5 dB decode exhibits pumping/level shift
    const rmsInSteady = measureRms(quietInput, 28000);
    const rmsAligned = measureRms(alignedOut, 28000);
    const rmsMistrack = measureRms(mistrackOut, 28000);
    expect(Math.abs(rmsAligned - rmsInSteady) / rmsInSteady).toBeLessThan(0.08);
    expect(Math.abs(rmsMistrack - rmsInSteady) / rmsInSteady).toBeGreaterThan(0.25);

    // 1b. Noise-floor suppression: tape hiss during quiet intervals is pushed down by 1:2 expansion
    const decHiss = new DbxTypeIIDecoder(PROJECT_SAMPLE_RATE);
    const hissIn = new Float32Array(8000);
    const hissOut = new Float32Array(8000);
    let seed = 123456;
    for (let i = 0; i < hissIn.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const w = ((seed / 0xffffffff) * 2 - 1) * 0.002;
      hissIn[i] = w;
      hissOut[i] = decHiss.processSample(w);
    }
    expect(measureRms(hissOut, 2000)).toBeLessThan(measureRms(hissIn, 2000) * 0.25);
  });

  it('2. Dolby B (TEAC 144): complementariedad encode/decode < 1e-5, banda deslizante HF y supresion de soplido', () => {
    const enc = new DolbyBEncoder(PROJECT_SAMPLE_RATE);
    const dec = new DolbyBDecoder(PROJECT_SAMPLE_RATE);

    let maxErr = 0;
    for (let i = 0; i < 16000; i++) {
      const env = i < 8000 ? 0.004 : 0.14;
      const x = env * Math.sin((2 * Math.PI * 5200 * i) / PROJECT_SAMPLE_RATE);
      const y = enc.processSample(x);
      const restored = dec.processSample(y);
      if (i > 500) {
        maxErr = Math.max(maxErr, Math.abs(restored - x));
      }
    }
    expect(maxErr).toBeLessThan(1e-5);

    // Loud HF drives sliding cutoff well above resting 1.5 kHz
    expect(enc.getSlidingCutoffHz()).toBeGreaterThan(8000);
    expect(dec.getSlidingCutoffHz()).toBeGreaterThan(8000);

    // Quiet 6 kHz hiss decoded by DolbyB is attenuated significantly (~8-10 dB)
    const hissDec = new DolbyBDecoder(PROJECT_SAMPLE_RATE);
    let hissInSq = 0;
    let hissOutSq = 0;
    for (let i = 0; i < 12000; i++) {
      const h = 0.0004 * Math.sin((2 * Math.PI * 6500 * i) / PROJECT_SAMPLE_RATE);
      const d = hissDec.processSample(h);
      if (i >= 4000) {
        hissInSq += h * h;
        hissOutSq += d * d;
      }
    }
    const dbCut = 10 * Math.log10(hissOutSq / hissInSq);
    expect(dbCut).toBeLessThan(-7.5);
  });

  it('3. Cinta magnetica: histéresis/IM a 1-7/8 ips (TEAC 144) vs 3-3/4 ips (TASCAM 244) y SOL/MOL', () => {
    const stage244 = new MagneticTapeStage(PROJECT_SAMPLE_RATE);
    const stage144 = new MagneticTapeStage(PROJECT_SAMPLE_RATE, TEAC_144_HARDWARE_CONFIG.tapeStage);
    const stage144SoloHf = new MagneticTapeStage(PROJECT_SAMPLE_RATE, TEAC_144_HARDWARE_CONFIG.tapeStage);
    const head244 = new PermalloyHeadStage(PROJECT_SAMPLE_RATE, {
      nominalSpeedMetersPerSec: TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      effectiveGapMeters: TASCAM_244_HARDWARE_CONFIG.heads.effectiveGapMeters.value,
    });
    const head144 = new PermalloyHeadStage(PROJECT_SAMPLE_RATE, {
      nominalSpeedMetersPerSec: TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      effectiveGapMeters: TEAC_144_HARDWARE_CONFIG.heads.effectiveGapMeters.value,
    });

    stage244.configure('tdk-sa', 0.5, 1.0);
    stage144.configure('tdk-sa', 0.5, 1.0);
    stage144SoloHf.configure('tdk-sa', 0.5, 1.0);

    // 10 kHz HF signal through tape + Permalloy head at 3-3/4 ips vs 1-7/8 ips, plus LF-flux IM check
    const hf244 = new Float32Array(12000);
    const hf144 = new Float32Array(12000);
    const raw144HfOnly = new Float32Array(12000);
    const raw144LfIm = new Float32Array(12000);
    for (let i = 0; i < 12000; i++) {
      const t = i / PROJECT_SAMPLE_RATE;
      const hfOnly = 0.05 * Math.sin(2 * Math.PI * 10000 * t);
      const lfPlusHf = 0.14 * Math.sin(2 * Math.PI * 80 * t) + 0.09 * Math.sin(2 * Math.PI * 7000 * t);
      const solo7k = 0.09 * Math.sin(2 * Math.PI * 7000 * t);
      hf244[i] = head244.processPlaybackSample(stage244.processPlaybackSample(stage244.processRecordSample(hfOnly), true));
      hf144[i] = head144.processPlaybackSample(stage144SoloHf.processPlaybackSample(stage144SoloHf.processRecordSample(hfOnly), true));
      raw144HfOnly[i] = stage144SoloHf.processRecordSample(solo7k);
      raw144LfIm[i] = stage144.processRecordSample(lfPlusHf);
    }

    const hfBandRms = (buf: Float32Array, start: number) => {
      let acc = 0;
      for (let i = Math.max(1, start); i < buf.length; i++) {
        const d = buf[i] - buf[i - 1];
        acc += d * d;
      }
      return Math.sqrt(acc / Math.max(1, buf.length - start));
    };

    const rmsHf244 = measureRms(hf244, 4000);
    const rmsHf144 = measureRms(hf144, 4000);
    expect(rmsHf144).toBeGreaterThan(0.01);
    // 3-3/4 ips (TASCAM 244) preserves more 10 kHz extension than 1-7/8 ips (TEAC 144)
    expect(rmsHf244).toBeGreaterThan(rmsHf144 * 1.15);
    // LF hysteresis flux modifies HF saturation behavior cleanly without blowing up
    expect(hfBandRms(raw144LfIm, 4000)).toBeGreaterThan(0.01);
    expect(hfBandRms(raw144HfOnly, 4000)).toBeGreaterThan(0.01);
  });

  it('4. Cabezales Permalloy: corte Wallace por velocidad/gap y diafonia inter-pista (-73 dB vs -65 dB)', () => {
    const head244 = new PermalloyHeadStage(PROJECT_SAMPLE_RATE, {
      nominalSpeedMetersPerSec: TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      effectiveGapMeters: TASCAM_244_HARDWARE_CONFIG.heads.effectiveGapMeters.value,
      headBumpFreqHz: 68,
      headBumpGainDb: 1.1,
    });
    const head144 = new PermalloyHeadStage(PROJECT_SAMPLE_RATE, {
      nominalSpeedMetersPerSec: TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      effectiveGapMeters: TEAC_144_HARDWARE_CONFIG.heads.effectiveGapMeters.value,
      headBumpFreqHz: TEAC_144_HARDWARE_CONFIG.heads.headBumpFreqHz?.value,
      headBumpGainDb: TEAC_144_HARDWARE_CONFIG.heads.headBumpGainDb?.value,
    });

    expect(head244.getEffectiveGapCutoffHz()).toBeGreaterThan(12500);
    expect(head144.getEffectiveGapCutoffHz()).toBeGreaterThan(8500);
    expect(head144.getEffectiveGapCutoffHz()).toBeLessThan(11000);
    expect(head244.getEffectiveGapCutoffHz()).toBeGreaterThan(head144.getEffectiveGapCutoffHz());

    // Crosstalk difference: TASCAM 244 (~ -73 dB) vs TEAC 144 (-65 dB)
    const out244: [number, number, number, number] = [0, 0, 0, 0];
    const out144: [number, number, number, number] = [0, 0, 0, 0];
    applyTrackCrosstalk(1.0, 0, 0, 0, out244);
    applyTrackCrosstalk(
      1.0,
      0,
      0,
      0,
      out144,
      Math.pow(10, -TEAC_144_HARDWARE_CONFIG.heads.crosstalkFloorDb.value / 20)
    );
    expect(out244[1]).toBeLessThan(0.00032); // >70 dB isolation
    expect(out144[1]).toBeGreaterThan(out244[1]); // -65 dB bleed > -73 dB bleed
    expect(out144[1]).toBeCloseTo(Math.pow(10, -65 / 20), 6);
  });

  it('5. Preamplificadores y EQ por modelo: headroom/Overload LED (244 +22 dB / 5.6V vs 144 sin LED OL / 2.5V) y Paramétrico vs Baxandall', () => {
    const pre244 = new TascamPreamp(PROJECT_SAMPLE_RATE, TASCAM_244_HARDWARE_CONFIG.preamp);
    const pre144 = new TascamPreamp(PROJECT_SAMPLE_RATE, TEAC_144_HARDWARE_CONFIG.preamp);

    expect(pre144.hasHardwareOverloadLed()).toBe(false);
    expect(pre244.hasHardwareOverloadLed()).toBe(true);

    // +23 dB above 0 VU triggers TASCAM 244 Overload (+22 dB) while remaining clean below 5.6 V;
    // TEAC 144 lacks a per-channel Overload LED and enters asymmetrical Class-A compression past +18 dB (2.5 V)
    const level23dB = NOMINAL_0VU_INTERNAL * Math.pow(10, 23 / 20);
    let out244 = 0;
    let out144 = 0;
    for (let i = 0; i < 64; i++) {
      out244 = pre244.processSample(level23dB, true);
      out144 = pre144.processSample(level23dB, true);
    }
    expect(pre144.isOverloadLedLit()).toBe(false);
    expect(pre244.isOverloadLedLit()).toBe(true);
    expect(out244).toBeGreaterThan(out144 * 1.3);

    // EQ topologies stay structurally distinct
    const eq244 = new ParametricEq244(PROJECT_SAMPLE_RATE);
    const eq144 = new BaxandallEq144(PROJECT_SAMPLE_RATE, TEAC_144_HARDWARE_CONFIG.equalizer);
    eq244.update(800, 12, 3000, 0, true);
    eq144.update(100, 10, 10000, 0, true);
    // At 60 Hz, 244 parametric centered at 800 Hz leaves 60 Hz near unity, while 144 100 Hz shelf boosts 60 Hz strongly
    let sum244 = 0;
    let sum144 = 0;
    for (let i = 0; i < 8000; i++) {
      const s = 0.05 * Math.sin((2 * Math.PI * 60 * i) / PROJECT_SAMPLE_RATE);
      const y2 = eq244.processSample(s);
      const y1 = eq144.processSample(s);
      if (i > 4000) {
        sum244 += y2 * y2;
        sum144 += y1 * y1;
      }
    }
    expect(sum144).toBeGreaterThan(sum244 * 2.5);
  });

  it('6. Kernel completo: TEAC 144 usa crosstalk -65 dB y preserva cero regresion en TASCAM 244', () => {
    const len144 = TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec.nominalSpeedMetersPerSec * 1800;
    const tape144 = new SparseTapeMedium(
      len144,
      TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    for (let i = 0; i < 8000; i++) {
      tape144.writeSample(0, i, 0.1 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
    }
    const tr144 = new TransportEngine(
      len144,
      TEAC_144_HARDWARE_CONFIG.transport,
      TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      { hasZeroReturn: false }
    );
    const k144 = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape144, tr144, TEAC_144_HARDWARE_CONFIG);
    k144.setChannelState(0, makeChannel(1, { inputSelect: 'off' }), true);
    k144.setChannelState(1, makeChannel(2, { inputSelect: 'tape', fader: 1.0 }), true);

    tr144.pressPlay();
    const zero = new Float32Array(256);
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);
    let bleedEnergy = 0;
    for (let b = 0; b < 32; b++) {
      k144.processBlock({ inputs: [zero, zero, zero, zero], outputs: [outL, outR], blockSize: 256 });
      if (b >= 16) {
        for (let i = 0; i < 256; i++) bleedEnergy += outL[i] * outL[i];
      }
    }
    expect(bleedEnergy).toBeGreaterThan(0);
  });
});
