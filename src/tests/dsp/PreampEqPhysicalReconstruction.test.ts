import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { BaxandallEq144 } from '../../dsp/equalizers/BaxandallEq144';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import { Preamp144 } from '../../dsp/preamps/Preamp144';
import { Preamp244 } from '../../dsp/preamps/Preamp244';
import { createChannelPreamp, NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

function makeChan(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'mic-line',
    trimDb: 0,
    eqLowMidFreqHz: 100,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 10000,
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
    ...overrides,
  };
}

/**
 * Mide la ganancia fundamental en dB con proyección coherente (sin sesgo por armónicos o ruido).
 */
function measureFundamentalGainDb(
  processSample: (x: number) => number,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE,
  amp = 0.02,
  settleSec = 0.15,
  measureSec = 0.12
): number {
  const settle = Math.max(256, Math.round(sampleRate * settleSec));
  // Usar número entero exacto de ciclos para eliminar fuga espectral a bajas frecuencias (20 Hz)
  const cycles = Math.max(4, Math.round(freqHz * measureSec));
  const measure = Math.max(1024, Math.round((cycles * sampleRate) / freqHz));
  const w = (2 * Math.PI * freqHz) / sampleRate;
  let sumSin = 0;
  let sumCos = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin(w * i);
    const y = processSample(x);
    if (i >= settle) {
      sumSin += y * Math.sin(w * i);
      sumCos += y * Math.cos(w * i);
    }
  }
  const outAmp = (2 / measure) * Math.hypot(sumSin, sumCos);
  return 20 * Math.log10(Math.max(1e-12, outAmp) / Math.max(1e-12, amp));
}

function measureHarmonicsDb(
  processSample: (x: number) => number,
  freqHz: number,
  sampleRate: number,
  amp: number
): { h1Amp: number; h2RelDb: number; h3RelDb: number } {
  const settle = Math.round(sampleRate * 0.15);
  const measure = Math.round(sampleRate * 0.2);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  let s1 = 0, c1 = 0;
  let s2 = 0, c2 = 0;
  let s3 = 0, c3 = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin(w * i);
    const y = processSample(x);
    if (i >= settle) {
      s1 += y * Math.sin(w * i);
      c1 += y * Math.cos(w * i);
      s2 += y * Math.sin(2 * w * i);
      c2 += y * Math.cos(2 * w * i);
      s3 += y * Math.sin(3 * w * i);
      c3 += y * Math.cos(3 * w * i);
    }
  }
  const scale = 2 / measure;
  const h1 = scale * Math.hypot(s1, c1);
  const h2 = scale * Math.hypot(s2, c2);
  const h3 = scale * Math.hypot(s3, c3);
  return {
    h1Amp: h1,
    h2RelDb: 20 * Math.log10(Math.max(1e-12, h2) / Math.max(1e-12, h1)),
    h3RelDb: 20 * Math.log10(Math.max(1e-12, h3) / Math.max(1e-12, h1)),
  };
}

function measureSilenceNoiseDbfsVs0Vu(
  processSample: (x: number) => number,
  sampleRate: number,
  applyTrim: boolean,
  durationSec = 0.4
): number {
  const settle = Math.round(sampleRate * 0.1);
  const n = Math.round(sampleRate * durationSec);
  let sq = 0;
  for (let i = 0; i < settle + n; i++) {
    const y = processSample(0);
    if (i >= settle) sq += y * y;
  }
  void applyTrim;
  const rms = Math.sqrt(sq / n);
  const ref0VuRms = NOMINAL_0VU_INTERNAL / Math.SQRT2;
  return 20 * Math.log10(Math.max(1e-12, rms) / ref0VuRms);
}

describe('Fase 2 — Reconstrucción física DSP PRE/EQ CATE 144 y CATSAM 244', () => {
  it('1. Barrido de frecuencia PRE CATE 144 vs CATSAM 244 (LINE 0 dB y MIC +50 dB en 48 kHz y 44.1 kHz)', () => {
    const freqs = [20, 50, 100, 1000, 5000, 10000, 15000, 20000];

    for (const sr of [48000, 44100]) {
      const p144 = createChannelPreamp(sr, TEAC_144_HARDWARE_CONFIG.preamp);
      const p244 = createChannelPreamp(sr, TASCAM_244_HARDWARE_CONFIG.preamp);
      expect(p144).toBeInstanceOf(Preamp144);
      expect(p244).toBeInstanceOf(Preamp244);

      // LINE (TRIM = 0 dB)
      p144.setTrimDb(0, true);
      p244.setTrimDb(0, true);
      const line144: Record<number, number> = {};
      const line244: Record<number, number> = {};
      for (const f of freqs) {
        p144.reset();
        p244.reset();
        line144[f] = measureFundamentalGainDb((x) => p144.processSample(x, true), f, sr, 0.05);
        line244[f] = measureFundamentalGainDb((x) => p244.processSample(x, true), f, sr, 0.05);
      }

      expect(Math.abs(line144[1000])).toBeLessThan(0.05);
      expect(Math.abs(line244[1000])).toBeLessThan(0.05);
      expect(Math.abs(line244[20])).toBeLessThan(0.08);
      expect(Math.abs(line244[20000])).toBeLessThan(0.08);
      // C102 RF LPF en 144 cae suavemente ~ -0.6 a -0.8 dB a 20 kHz
      expect(line144[20000]).toBeLessThan(-0.4);
      expect(line144[20000]).toBeGreaterThan(-1.1);

      // MIC (+50 dB)
      p144.setTrimDb(50, true);
      p244.setTrimDb(50, true);
      const mic144: Record<number, number> = {};
      const mic244: Record<number, number> = {};
      for (const f of freqs) {
        p144.reset();
        p244.reset();
        mic144[f] = measureFundamentalGainDb((x) => p144.processSample(x, true), f, sr, 0.00015);
        mic244[f] = measureFundamentalGainDb((x) => p244.processSample(x, true), f, sr, 0.00015);
      }

      // Ambos alcanzan exactamente +50 dB @ 1 kHz
      expect(mic144[1000]).toBeCloseTo(50.0, 1);
      expect(mic244[1000]).toBeCloseTo(50.0, 1);

      // 244 (2SK68AL + NJM072D) se mantiene plano 20 Hz - 20 kHz dentro de ±0.12 dB
      expect(Math.abs(mic244[20] - mic244[1000])).toBeLessThan(0.12);
      expect(Math.abs(mic244[20000] - mic244[1000])).toBeLessThan(0.12);

      // 144 (C114 Miller + C102 RF) cae aproximadamente -1.5 a -1.9 dB en 20 kHz respecto a 1 kHz
      const relDrop144At20k = mic144[20000] - mic144[1000];
      expect(relDrop144At20k).toBeLessThan(-1.2);
      expect(relDrop144At20k).toBeGreaterThan(-2.1);
    }
  });

  it('2. Barrido de frecuencia EQ CATE 144 (Baxandall nodal U101): plano, extremos, intermedios e interacción Bass+Treble', () => {
    const freqs = [20, 50, 100, 300, 1000, 3000, 10000, 15000, 20000];

    for (const sr of [48000, 44100]) {
      const eq = new BaxandallEq144(sr, TEAC_144_HARDWARE_CONFIG.equalizer);

      // Plano 0/0
      eq.update(100, 0, 10000, 0, true);
      for (const f of freqs) {
        eq.reset();
        expect(Math.abs(measureFundamentalGainDb((x) => eq.processSample(x), f, sr))).toBeLessThan(0.01);
      }

      // Extremos Bass +10 y -10
      eq.update(100, 10, 10000, 0, true);
      const bassPlus100 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 100, sr));
      const bassPlus1k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      expect(bassPlus100).toBeGreaterThan(10.3);
      expect(bassPlus100).toBeLessThan(11.1);
      expect(bassPlus1k).toBeGreaterThan(1.1);
      expect(bassPlus1k).toBeLessThan(2.0);

      eq.update(100, -10, 10000, 0, true);
      const bassMinus100 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 100, sr));
      expect(bassMinus100).toBeLessThan(-10.3);
      expect(bassMinus100).toBeGreaterThan(-11.1);

      // Extremos Treble +10 y -10 (incluye caída natural sobre 10 kHz de red U101)
      eq.update(100, 0, 10000, 10, true);
      const trebPlus10k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 10000, sr));
      const trebPlus20k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 20000, sr));
      const trebPlus1k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      expect(trebPlus10k).toBeGreaterThan(9.7);
      expect(trebPlus10k).toBeLessThan(10.4);
      expect(trebPlus20k).toBeLessThan(trebPlus10k); // caída natural top-end (Fig. 3 TEAC 144)
      expect(trebPlus20k).toBeGreaterThan(7.5);
      expect(trebPlus1k).toBeGreaterThan(1.5);
      expect(trebPlus1k).toBeLessThan(2.35);

      // Ajustes intermedios (+5 dB)
      eq.update(100, 5, 10000, 0, true);
      const bassPlus5_100 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 100, sr));
      expect(bassPlus5_100).toBeGreaterThan(4.5);
      expect(bassPlus5_100).toBeLessThan(6.0);

      eq.update(100, 0, 10000, -5, true);
      const trebMinus5_10k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 10000, sr));
      expect(trebMinus5_10k).toBeLessThan(-4.4);
      expect(trebMinus5_10k).toBeGreaterThan(-5.8);

      // Interacción entre bandas Bass +10 y Treble +10 en medios (1 kHz)
      // En circuito nodal U101 la combinación NO es suma aritmética simple de filtros RBJ desacoplados
      eq.update(100, 10, 10000, 10, true);
      const both1k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      const naiveSum1k = bassPlus1k + trebPlus1k;
      expect(Math.abs(both1k - naiveSum1k)).toBeGreaterThan(0.2);

      // Combinación opuesta Bass +10 / Treble -10 mantiene transición suave cruzada en medios
      eq.update(100, 10, 10000, -10, true);
      const tilt100 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 100, sr));
      const tilt10k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 10000, sr));
      expect(tilt100).toBeGreaterThan(9.5);
      expect(tilt10k).toBeLessThan(-9.0);
    }
  });

  it('3. Barrido de frecuencia EQ CATSAM 244 (Puentes de Wien U102): extremos, intermedios, Q proporcional y doble banda', () => {
    for (const sr of [48000, 44100]) {
      const eq = new ParametricEq244(sr, TASCAM_244_HARDWARE_CONFIG.equalizer);

      // Precisión exacta de frecuencia y ganancia pico en extremos (±15 dB) e intermedios (+5 dB, -9 dB)
      eq.update(1000, 15, 3000, 0, true);
      const peak1k15 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      const skirt500 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 500, sr));
      const skirt2k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 2000, sr));
      expect(peak1k15).toBeCloseTo(15.0, 1);

      // Propiedad característica del Puente de Wien (Q_half ~0.64 @ +15 dB, más ancho en faldas que Q=1.1 fijo):
      // Con Q=1.1 fijo a ±1 octava (+15 dB) caería a ~+3.9 dB; el puente de Wien U102 entrega ~+8.0 dB
      expect(skirt500).toBeGreaterThan(7.4);
      expect(skirt500).toBeLessThan(8.8);
      expect(Math.abs(skirt500 - skirt2k)).toBeLessThan(0.35);

      // Ajustes intermedios (+5 dB) muestran menor Q proporcional (faldas más anchas respecto al pico)
      eq.update(1000, 5, 3000, 0, true);
      const peak1k5 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      const skirt500_5 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 500, sr));
      expect(peak1k5).toBeCloseTo(5.0, 1);
      // Relación skirt/pico a ±1 octava es mayor en +5 dB (>0.65) que en +15 dB (~0.54) -> Q crece con ganancia
      expect(skirt500_5 / peak1k5).toBeGreaterThan(skirt500 / peak1k15 + 0.08);

      // Banda MID/HIGH @ 8 kHz (-15 dB) y 4 kHz (-9 dB)
      eq.update(250, 0, 8000, -15, true);
      const cut8k15 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 8000, sr));
      expect(cut8k15).toBeCloseTo(-15.0, 1);

      eq.update(250, 0, 4000, -9, true);
      const cut4k9 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 4000, sr));
      expect(cut4k9).toBeCloseTo(-9.0, 1);

      // Interacción de dos bandas en cascada: Low/Mid 400 Hz +12 dB (aporta ~+1.77 dB @ 2 kHz) + Mid/High 2000 Hz -10 dB -> ~ -8.23 dB
      eq.update(400, 12, 2000, -10, true);
      const g400 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 400, sr));
      const g2000 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 2000, sr));
      expect(g400).toBeGreaterThan(10.0);
      expect(g2000).toBeLessThan(-7.8);
      expect(g2000).toBeGreaterThan(-8.8);
    }
  });

  it('4. Niveles variables, pisos de ruido estimados, LED Overload (244 sí / 144 no) y no linealidad por topología', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const p144 = createChannelPreamp(sr, TEAC_144_HARDWARE_CONFIG.preamp);
    const p244 = createChannelPreamp(sr, TASCAM_244_HARDWARE_CONFIG.preamp);

    // Pisos de ruido estimados (TAPE omite preamp; LINE 144 ~ -72 dB > 244 ~ -76 dB; MIC +50 dB: 144 ~ -60 dB > 244 ~ -65 dB)
    p144.setTrimDb(0, true);
    p244.setTrimDb(0, true);
    const lineNoise144 = measureSilenceNoiseDbfsVs0Vu((x) => p144.processSample(x, true), sr, true);
    const lineNoise244 = measureSilenceNoiseDbfsVs0Vu((x) => p244.processSample(x, true), sr, true);
    expect(lineNoise144).toBeGreaterThan(-74.5);
    expect(lineNoise144).toBeLessThan(-69.5);
    expect(lineNoise244).toBeGreaterThan(-78.5);
    expect(lineNoise244).toBeLessThan(-73.5);
    expect(lineNoise144).toBeGreaterThan(lineNoise244);

    p144.setTrimDb(50, true);
    p244.setTrimDb(50, true);
    const micNoise144 = measureSilenceNoiseDbfsVs0Vu((x) => p144.processSample(x, true), sr, true);
    const micNoise244 = measureSilenceNoiseDbfsVs0Vu((x) => p244.processSample(x, true), sr, true);
    expect(micNoise144).toBeGreaterThan(-62.5);
    expect(micNoise144).toBeLessThan(-57.5);
    expect(micNoise244).toBeGreaterThan(-67.5);
    expect(micNoise244).toBeLessThan(-62.5);
    expect(micNoise144).toBeGreaterThan(micNoise244);

    // No linealidad diferenciada a nivel alto (+19 dB sobre 0 VU = 0.891, por encima de 2.5V de 144 pero muy debajo de 5.6V de 244)
    p144.setTrimDb(0, true);
    p244.setTrimDb(0, true);
    p144.reset();
    p244.reset();
    const hot19dB = NOMINAL_0VU_INTERNAL * Math.pow(10, 19 / 20);
    const harm144 = measureHarmonicsDb((x) => p144.processSample(x, true), 1000, sr, hot19dB);
    const harm244 = measureHarmonicsDb((x) => p244.processSample(x, true), 1000, sr, hot19dB);

    // 144 (Clase A asimétrico) genera armónico 2.º (H2) significativo; 244 (par diferencial) cancela H2
    expect(harm144.h2RelDb).toBeGreaterThan(-38);
    expect(harm244.h2RelDb).toBeLessThan(-65);
    expect(harm144.h2RelDb - harm244.h2RelDb).toBeGreaterThan(25);

    // Overload LED en 244 @ +22.5 dB, ausencia en 144
    p144.reset();
    p244.reset();
    const level22_5dB = NOMINAL_0VU_INTERNAL * Math.pow(10, 22.5 / 20);
    for (let i = 0; i < 64; i++) {
      p144.processSample(level22_5dB * Math.sin((2 * Math.PI * 1000 * i) / sr), true);
      p244.processSample(level22_5dB * Math.sin((2 * Math.PI * 1000 * i) / sr), true);
    }
    expect(p144.hasHardwareOverloadLed()).toBe(false);
    expect(p144.isOverloadLedLit()).toBe(false);
    expect(p244.hasHardwareOverloadLed()).toBe(true);
    expect(p244.isOverloadLedLit()).toBe(true);
  });

  it('5. Coherencia total entre WorkletProcessorCore (AudioWorklet) y OfflineRenderer con intercambio PRE/EQ y persistencia', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const baseChannels = engine.getSnapshot().session.mixer.channels;

    // Intercambio cruzado por canal + FX master apagados (por defecto vacíos y nivel 0)
    engine.updateChannel(0, {
      ...baseChannels[0],
      inputSelect: 'mic-line',
      preampModelId: 'teac-144',
      eqModelId: 'tascam-244',
      trimDb: 12,
      eqLowMidFreqHz: 500,
      eqLowMidGainDb: 9,
      eqMidHighFreqHz: 4000,
      eqMidHighGainDb: -6,
      fader: 0.72,
      pan: -0.4,
      busLAssign: 1,
    });
    engine.updateChannel(1, {
      ...baseChannels[1],
      inputSelect: 'mic-line',
      preampModelId: 'tascam-244',
      eqModelId: 'teac-144',
      trimDb: 18,
      eqLowMidFreqHz: 100,
      eqLowMidGainDb: 7,
      eqMidHighFreqHz: 10000,
      eqMidHighGainDb: -5,
      fader: 0.65,
      pan: 0.5,
      busRAssign: 2,
    });
    engine.setMasterFader(0.7);
    engine.setPhonesLevel(0);
    engine.setMonitoringMode('remix');

    // Persistencia portable ida y vuelta
    const pkg = exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle());
    const restored = parsePortableSessionPackage(pkg);
    const channels = restored.session.mixer.channels;
    expect(channels[0].preampModelId).toBe('teac-144');
    expect(channels[0].eqModelId).toBe('tascam-244');
    expect(channels[1].preampModelId).toBe('tascam-244');
    expect(channels[1].eqModelId).toBe('teac-144');

    const routing = restored.session.mixer.universalRouting ?? createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const totalLen = getCassettePhysicalLengthMetersForFormat(
      TEAC_144_HARDWARE_CONFIG.cassette.defaultLengthCode,
      TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );

    // Núcleo A: OfflineRenderer
    const tapeOff = new SparseTapeMedium(
      totalLen,
      TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const trOff = new TransportEngine(
      totalLen,
      TEAC_144_HARDWARE_CONFIG.transport,
      TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      { hasZeroReturn: false }
    );
    const kOff = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tapeOff, trOff, TEAC_144_HARDWARE_CONFIG);
    kOff.setUniversalRoutingConfig(routing, true);
    kOff.setMonitoringMode(restored.session.mixer.monitoringMode);
    kOff.setDbxEnabled(restored.session.mixer.dbxGlobalEnabled);
    kOff.setMasterFader(restored.session.mixer.masterFader, true);
    kOff.setPhonesLevel(restored.session.mixer.phonesLevel, true);
    for (let i = 0; i < 4; i++) {
      kOff.setChannelState(i, channels[i], true);
    }

    const cassetteState = restored.cassette?.state ?? engine.getCassetteBundle().state;
    // Núcleo B: WorkletProcessorCore (AudioWorklet @ 48 kHz)
    const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, totalLen, 'teac-144');
    core.handleMessage({
      type: 'initState',
      machineId: 'teac-144',
      totalLengthMeters: totalLen,
      channels,
      recordingMode: restored.session.recordingMode,
      monitoringMode: restored.session.mixer.monitoringMode,
      dbxEnabled: restored.session.mixer.dbxGlobalEnabled,
      masterFader: restored.session.mixer.masterFader,
      auxReturnGain: restored.session.mixer.auxReturnGain,
      auxLoopback: false,
      phonesLevel: restored.session.mixer.phonesLevel,
      availablePhysicalInputs: 4,
      cassetteProfile: {
        formulationId: cassetteState.formulationId,
        biasOffset: cassetteState.biasOffset,
        coercivityRetention: cassetteState.coercivityRetention,
        defects: cassetteState.defects,
      },
      transportSnapshot: restored.session.transport,
      universalRouting: routing,
    });

    const totalSamples = 4096;
    const blockSize = 128;
    const in0 = new Float32Array(totalSamples);
    const in1 = new Float32Array(totalSamples);
    const zero = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      in0[i] = 0.08 * Math.sin((2 * Math.PI * 480 * i) / PROJECT_SAMPLE_RATE);
      in1[i] = 0.05 * Math.sin((2 * Math.PI * 110 * i) / PROJECT_SAMPLE_RATE);
    }

    const offline = renderKernelOffline({
      kernel: kOff,
      totalSamples,
      blockSize,
      inputs: [in0, in1, zero, zero],
    });

    const workletOutL = new Float32Array(totalSamples);
    const workletOutR = new Float32Array(totalSamples);
    const blkL = new Float32Array(blockSize);
    const blkR = new Float32Array(blockSize);
    const emptyBlk = new Float32Array(blockSize);
    for (let cursor = 0; cursor < totalSamples; cursor += blockSize) {
      core.process(
        [
          in0.subarray(cursor, cursor + blockSize),
          in1.subarray(cursor, cursor + blockSize),
          emptyBlk,
          emptyBlk,
        ],
        blkL,
        blkR,
        blockSize
      );
      workletOutL.set(blkL, cursor);
      workletOutR.set(blkR, cursor);
    }

    let maxDiff = 0;
    let rmsEnergy = 0;
    for (let i = 0; i < totalSamples; i++) {
      expect(Number.isFinite(workletOutL[i])).toBe(true);
      expect(Number.isFinite(workletOutR[i])).toBe(true);
      maxDiff = Math.max(
        maxDiff,
        Math.abs(offline.left[i] - workletOutL[i]),
        Math.abs(offline.right[i] - workletOutR[i])
      );
      rmsEnergy += offline.left[i] * offline.left[i] + offline.right[i] * offline.right[i];
    }

    expect(rmsEnergy).toBeGreaterThan(0.1);
    expect(maxDiff).toBe(0);

    engine.dispose();
  }, 30000);
});
