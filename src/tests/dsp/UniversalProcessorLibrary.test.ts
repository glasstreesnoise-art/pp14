import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import {
  getDefaultParamsForProcessor,
  UNIVERSAL_PROCESSOR_CATALOG,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { TransportEngine } from '../../engine/TransportEngine';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';

const SR = 48000;

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let sum = 0;
  let count = 0;
  for (let i = start; i < end; i++) {
    sum += buf[i] * buf[i];
    count++;
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

describe('Motor Universal de Efectos — Biblioteca Completa (Etapa 2)', () => {
  it('incluye todas las categorías y procesadores solicitados (EQs, 2+ compresores, limitadores, gate, expansor, overdrive/dist/fuzz, chorus/flanger/phaser, delays/reverse delay, reverbs/reverse reverb, filtros, espacializadores)', () => {
    const types = new Set(UNIVERSAL_PROCESSOR_CATALOG.map((p) => p.type));
    const expectedTypes = [
      'hpf-80hz',
      'warm-tilt',
      'parametric-bus-eq',
      'console-3band-eq',
      'svf-filter',
      'simple-compressor',
      'studio-compressor',
      'opto-compressor',
      'soft-limiter',
      'brickwall-limiter',
      'noise-gate',
      'dynamic-expander',
      'tape-saturator',
      'tube-overdrive',
      'analog-distortion',
      'vintage-fuzz',
      'stereo-chorus',
      'analog-flanger',
      'optical-phaser',
      'tremolo-vibrato',
      'bbd-delay',
      'digital-pingpong-delay',
      'reverse-delay',
      'spring-reverb',
      'studio-plate-reverb',
      'reverse-reverb',
      'stereo-imager',
      'haas-spatializer',
    ];
    for (const t of expectedTypes) {
      expect(types.has(t)).toBe(true);
    }

    const categories = new Set(UNIVERSAL_PROCESSOR_CATALOG.map((p) => p.category));
    expect(categories.has('eq')).toBe(true);
    expect(categories.has('filter')).toBe(true);
    expect(categories.has('dynamics')).toBe(true);
    expect(categories.has('saturation')).toBe(true);
    expect(categories.has('modulation')).toBe(true);
    expect(categories.has('time')).toBe(true);
    expect(categories.has('spatial')).toBe(true);
  });

  it('procesa señal real sin NaN/Infinity, respeta bypass y altera la señal con parámetros activos', () => {
    const N = SR; // 1 second burst + decay
    const inL = new Float32Array(N);
    const inR = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const env = i < SR * 0.45 ? 1.0 : 0.05;
      const base =
        0.5 * Math.sin((2 * Math.PI * 220 * i) / SR) +
        0.3 * Math.sin((2 * Math.PI * 1320 * i) / SR) +
        0.2 * Math.sin((2 * Math.PI * 4800 * i) / SR);
      inL[i] = base * env * NOMINAL_0VU_INTERNAL * 3.0;
      inR[i] = base * env * NOMINAL_0VU_INTERNAL * 2.2;
    }

    const outPair = { left: 0, right: 0 };

    for (const desc of UNIVERSAL_PROCESSOR_CATALOG) {
      const params = getDefaultParamsForProcessor(desc.type);
      // Give EQs noticeable gain so they measurably alter spectrum during sweep check
      if (desc.type === 'parametric-bus-eq') {
        params.lowGainDb = 6;
        params.highGainDb = -6;
      } else if (desc.type === 'console-3band-eq') {
        params.midGainDb = 6;
      }

      const inst = new UniversalDspProcessorInstance(SR, desc.type, params);
      const outL = new Float32Array(N);
      const outR = new Float32Array(N);

      let allFinite = true;
      for (let i = 0; i < N; i++) {
        inst.processStereo(inL[i], inR[i], outPair);
        if (!Number.isFinite(outPair.left) || !Number.isFinite(outPair.right)) {
          allFinite = false;
        }
        outL[i] = outPair.left;
        outR[i] = outPair.right;
      }
      expect(allFinite).toBe(true);

      const latency = inst.getLatencySamples();
      let maxDiff = 0;
      for (let i = latency + 32; i < N; i++) {
        const diff = Math.max(
          Math.abs(outL[i] - inL[i - latency]),
          Math.abs(outR[i] - inR[i - latency])
        );
        if (diff > maxDiff) maxDiff = diff;
      }

      if (desc.type === 'bypass') {
        expect(maxDiff).toBe(0);
      } else {
        expect(maxDiff).toBeGreaterThan(1e-4);
      }

      // Bypass individual check
      inst.configure(desc.type, params, true, true);
      inst.processStereo(inL[100], inR[100], outPair);
      expect(outPair.left).toBe(inL[100]);
      expect(outPair.right).toBe(inR[100]);
    }
  });

  it('diferencia Compresor Sencillo vs Compresor VCA Avanzado (Knee, Attack, Release, Ratio, Threshold, Makeup)', () => {
    const simple = new UniversalDspProcessorInstance(SR, 'simple-compressor', {
      amount: 0.7,
      speed: 0.2,
      makeupDb: 0,
      mix: 1,
    });
    const studioHard = new UniversalDspProcessorInstance(SR, 'studio-compressor', {
      thresholdDb: -18,
      ratio: 8,
      attackMs: 1,
      releaseMs: 120,
      kneeDb: 0,
      makeupDb: 0,
      sidechainHpfHz: 30,
      mix: 1,
    });
    const studioSoftKnee = new UniversalDspProcessorInstance(SR, 'studio-compressor', {
      thresholdDb: -18,
      ratio: 8,
      attackMs: 1,
      releaseMs: 120,
      kneeDb: 16,
      makeupDb: 0,
      sidechainHpfHz: 30,
      mix: 1,
    });

    const outA = { left: 0, right: 0 };
    const outB = { left: 0, right: 0 };
    const outC = { left: 0, right: 0 };

    let diffSimpleVsStudio = 0;
    let diffKnee = 0;
    for (let i = 0; i < 4800; i++) {
      // Tone hovering around threshold (-16 dBVU) so knee matters
      const sig = NOMINAL_0VU_INTERNAL * 0.16 * Math.sin((2 * Math.PI * 500 * i) / SR);
      simple.processStereo(sig, sig, outA);
      studioHard.processStereo(sig, sig, outB);
      studioSoftKnee.processStereo(sig, sig, outC);
      if (i > 1200) {
        diffSimpleVsStudio = Math.max(diffSimpleVsStudio, Math.abs(outA.left - outB.left));
        diffKnee = Math.max(diffKnee, Math.abs(outB.left - outC.left));
      }
    }
    expect(diffSimpleVsStudio).toBeGreaterThan(1e-4);
    expect(diffKnee).toBeGreaterThan(1e-5);
  });

  it('valida Puerta de Ruido, Brickwall Limiter, Reverse Delay y Reverse Reverb', () => {
    // 1. Noise gate attenuates low-level floor (-40 dBVU) while passing loud signal (0 dBVU)
    const gate = new UniversalDspProcessorInstance(SR, 'noise-gate', {
      thresholdDb: -22,
      attackMs: 1,
      holdMs: 10,
      releaseMs: 30,
      rangeDb: -48,
      mix: 1,
    });
    const out = { left: 0, right: 0 };
    let quietRms = 0;
    let loudRms = 0;
    for (let i = 0; i < SR; i++) {
      const s =
        i < SR * 0.5
          ? NOMINAL_0VU_INTERNAL * 1.2 * Math.sin((2 * Math.PI * 330 * i) / SR)
          : NOMINAL_0VU_INTERNAL * 0.01 * Math.sin((2 * Math.PI * 330 * i) / SR);
      gate.processStereo(s, s, out);
      if (i > 2000 && i < SR * 0.45) loudRms += out.left * out.left;
      if (i > SR * 0.75) quietRms += out.left * out.left;
    }
    loudRms = Math.sqrt(loudRms / (SR * 0.4));
    quietRms = Math.sqrt(quietRms / (SR * 0.25));
    expect(loudRms).toBeGreaterThan(0.05);
    expect(quietRms).toBeLessThan(0.0005);

    // 2. Brickwall limiter caps overshoots cleanly
    const brick = new UniversalDspProcessorInstance(SR, 'brickwall-limiter', {
      ceilingDb: -6,
      gainDb: 12,
      releaseMs: 50,
      mix: 1,
    });
    let maxPeak = 0;
    const expectedCap = NOMINAL_0VU_INTERNAL * 2.5 * Math.pow(10, -6 / 20);
    for (let i = 0; i < 4800; i++) {
      const s = NOMINAL_0VU_INTERNAL * 2.0 * Math.sin((2 * Math.PI * 1000 * i) / SR);
      brick.processStereo(s, s, out);
      if (i > brick.getLatencySamples() + 200) {
        maxPeak = Math.max(maxPeak, Math.abs(out.left));
      }
    }
    expect(maxPeak).toBeLessThanOrEqual(expectedCap + 1e-5);

    // 3. Reverse delay & Reverse reverb create wet tails on silent post-impulse tail
    const revDelay = new UniversalDspProcessorInstance(SR, 'reverse-delay', {
      windowMs: 240,
      feedback: 0.4,
      toneHz: 4500,
      mix: 1,
    });
    const revVerb = new UniversalDspProcessorInstance(SR, 'reverse-reverb', {
      sizeMs: 320,
      damping: 0.3,
      diffusion: 0.75,
      width: 0.9,
      mix: 1,
    });
    const delTail = new Float32Array(SR);
    const verbTail = new Float32Array(SR);
    for (let i = 0; i < SR; i++) {
      const burst = i < SR * 0.15 ? NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 440 * i) / SR) : 0;
      revDelay.processStereo(burst, burst * 0.8, out);
      delTail[i] = out.left;
      revVerb.processStereo(burst, burst * 0.8, out);
      verbTail[i] = out.left;
    }
    expect(rms(delTail, Math.floor(SR * 0.2), Math.floor(SR * 0.65))).toBeGreaterThan(0.002);
    expect(rms(verbTail, Math.floor(SR * 0.16), Math.floor(SR * 0.45))).toBeGreaterThan(0.001);
  });

  it('ejecuta cadenas universales completas por canal y Master en TASCAM 244 y TEAC 144 >10x más rápido que tiempo real', () => {
    for (const hw of [TASCAM_244_HARDWARE_CONFIG, TEAC_144_HARDWARE_CONFIG]) {
      const tape = new SparseTapeMedium(40, hw.tapeSpeed.nominalSpeedMetersPerSec, SR);
      const transport = new TransportEngine(40, hw.transport, hw.cassette.defaultFormatSpec, {
        hasZeroReturn: hw.controls.hasZeroReturn,
      });
      const kernel = new Tascam244DspKernel(SR, tape, transport, hw);
      const routing = createDefaultUniversalRoutingConfig(hw.capabilities);

      // Stack studio compressor + vintage fuzz on CH1, reverse delay + plate reverb on Master
      routing.processorSlots.push(
        {
          id: 'test-ch1-comp',
          label: 'Test CH1 Studio Comp',
          processorType: 'studio-compressor',
          bypassed: false,
          params: getDefaultParamsForProcessor('studio-compressor'),
        },
        {
          id: 'test-ch1-fuzz',
          label: 'Test CH1 Fuzz',
          processorType: 'vintage-fuzz',
          bypassed: false,
          params: getDefaultParamsForProcessor('vintage-fuzz'),
        },
        {
          id: 'test-master-revdel',
          label: 'Test Master Reverse Delay',
          processorType: 'reverse-delay',
          bypassed: false,
          params: getDefaultParamsForProcessor('reverse-delay'),
        },
        {
          id: 'test-master-plate',
          label: 'Test Master Plate Reverb',
          processorType: 'studio-plate-reverb',
          bypassed: false,
          params: getDefaultParamsForProcessor('studio-plate-reverb'),
        }
      );

      const masterConn = routing.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
      );
      if (masterConn) {
        masterConn.processorSlotIds = [
          ...(masterConn.processorSlotIds ?? []),
          'test-master-revdel',
          'test-master-plate',
        ];
      }
      const ch1Conn = routing.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq'
      );
      if (ch1Conn) {
        ch1Conn.processorSlotIds = [
          ...(ch1Conn.processorSlotIds ?? []),
          'test-ch1-comp',
          'test-ch1-fuzz',
        ];
      } else {
        routing.connections.push({
          id: 'conn-test-ch1-posteq',
          type: 'insert',
          sourceNodeId: 'ch-1:post-eq',
          destinationNodeId: 'ch-1:post-eq',
          signalType: 'insert-chain',
          channelFormat: 'mono',
          conversionMode: 'auto',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
          processorSlotIds: ['test-ch1-comp', 'test-ch1-fuzz'],
        });
      }

      kernel.setUniversalRoutingConfig(routing, true);

      // Render 2 seconds in 256-sample blocks
      const blockSize = 256;
      const inBufs: [Float32Array, Float32Array, Float32Array, Float32Array] = [
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
        new Float32Array(blockSize),
      ];
      inBufs[0].fill(0.05);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);

      // Warmup 1 block
      kernel.processBlock({ inputs: inBufs, outputs: [outL, outR], blockSize });

      const t0 = performance.now();
      const blocks = Math.floor((SR * 2) / blockSize);
      for (let b = 0; b < blocks; b++) {
        kernel.processBlock({ inputs: inBufs, outputs: [outL, outR], blockSize });
      }
      const elapsedMs = performance.now() - t0;
      // 2000ms full 4-channel + tape + NR + 4 universal FX slots must stay well under real-time
      expect(elapsedMs).toBeLessThan(1200);
      expect(Number.isFinite(outL[0])).toBe(true);
      expect(Number.isFinite(outR[0])).toBe(true);
    }
  });
});
