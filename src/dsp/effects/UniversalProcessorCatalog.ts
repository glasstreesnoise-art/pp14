import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import {
  BrickwallLimiterDsp,
  DynamicExpanderDsp,
  NoiseGateDsp,
  SimpleCompressorDsp,
  StudioCompressorDsp,
} from './DynamicsProcessors';
import {
  DspProcessorInstance,
  ProcessorParamSpec,
  StereoSamplePair,
  UniversalProcessorDescriptor,
  universalProcessorRegistry,
} from './ProcessorRegistry';
import {
  AnalogDistortionDsp,
  AnalogFlangerDsp,
  Console3BandEqDsp,
  OpticalPhaserDsp,
  SvfFilterDsp,
  TremoloVibratoDsp,
  TubeOverdriveDsp,
  VintageFuzzDsp,
} from './SaturationFilterModProcessors';
import {
  HaasSpatializerDsp,
  PingPongDelayDsp,
  PlateReverbDsp,
  ReverseDelayDsp,
  ReverseReverbDsp,
  StereoImagerDsp,
} from './TimeSpatialProcessors';

export type { StereoSamplePair, ProcessorParamSpec, UniversalProcessorDescriptor };

export type BuiltinUniversalProcessorType =
  | 'bypass'
  | 'hpf-80hz'
  | 'warm-tilt'
  | 'parametric-bus-eq'
  | 'console-3band-eq'
  | 'svf-filter'
  | 'simple-compressor'
  | 'studio-compressor'
  | 'opto-compressor'
  | 'soft-limiter'
  | 'brickwall-limiter'
  | 'noise-gate'
  | 'dynamic-expander'
  | 'tape-saturator'
  | 'tube-overdrive'
  | 'analog-distortion'
  | 'vintage-fuzz'
  | 'mono-chorus'
  | 'stereo-chorus'
  | 'analog-flanger'
  | 'optical-phaser'
  | 'mono-tremolo'
  | 'tremolo-vibrato'
  | 'bbd-delay'
  | 'digital-pingpong-delay'
  | 'reverse-delay'
  | 'spring-reverb'
  | 'studio-plate-reverb'
  | 'reverse-reverb'
  | 'stereo-imager'
  | 'haas-spatializer';

export type UniversalProcessorType = BuiltinUniversalProcessorType | (string & {});

export const UNIVERSAL_PROCESSOR_CATALOG: readonly UniversalProcessorDescriptor[] = [
  {
    type: 'bypass',
    name: 'Bypass (Directo)',
    category: 'utility',
    description: 'Paso directo sin alteración de señal.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [],
  },
  // ─── ECUALIZADORES ───────────────────────────────────────────────────────
  {
    type: 'hpf-80hz',
    name: 'Filtro Pasa-Altos (HPF)',
    category: 'eq',
    description: 'Elimina subgraves y retumbo mecánico antes de EQ o cinta.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'cutoffHz', label: 'Frecuencia', min: 30, max: 320, step: 5, defaultValue: 80, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'warm-tilt',
    name: 'Tilt Analógico Cálido',
    category: 'eq',
    description: 'Modelado suave de agudos estilo consola analógica.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'freqHz', label: 'Pivote', min: 800, max: 6000, step: 100, defaultValue: 2500, unit: 'Hz' },
      { key: 'gainDb', label: 'Inclinación', min: -9, max: 9, step: 0.5, defaultValue: -2.5, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'parametric-bus-eq',
    name: 'EQ Estéreo de Bus (2 Bandas)',
    category: 'eq',
    description: 'Realce/corte paramétrico de graves y agudos para subgrupos, retornos y Master.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'lowFreqHz', label: 'Graves Freq', min: 45, max: 400, step: 5, defaultValue: 110, unit: 'Hz' },
      { key: 'lowGainDb', label: 'Graves Ganancia', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'highFreqHz', label: 'Agudos Freq', min: 1500, max: 10000, step: 100, defaultValue: 5000, unit: 'Hz' },
      { key: 'highGainDb', label: 'Agudos Ganancia', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'console-3band-eq',
    name: 'EQ Clásico de Consola (3 Bandas)',
    category: 'eq',
    description: 'Ecualizador británico de 3 bandas con graves/agudos shelving y medios semiparamétricos.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'lowFreqHz', label: 'Graves Freq', min: 40, max: 250, step: 5, defaultValue: 90, unit: 'Hz' },
      { key: 'lowGainDb', label: 'Graves', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'midFreqHz', label: 'Medios Freq', min: 250, max: 5000, step: 25, defaultValue: 1100, unit: 'Hz' },
      { key: 'midGainDb', label: 'Medios', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'midQ', label: 'Medios Q', min: 0.5, max: 4.0, step: 0.1, defaultValue: 1.2, unit: '' },
      { key: 'highFreqHz', label: 'Agudos Freq', min: 2500, max: 14000, step: 250, defaultValue: 8000, unit: 'Hz' },
      { key: 'highGainDb', label: 'Agudos', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  // ─── FILTROS ─────────────────────────────────────────────────────────────
  {
    type: 'svf-filter',
    name: 'Filtro Resonante Variable (LP/BP/HP)',
    category: 'filter',
    description: 'Filtro TPT analógico multimodo (0=LP, 1=BP, 2=HP) con resonancia y empuje de entrada.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0 LP/1 BP/2 HP)', min: 0, max: 2, step: 1, defaultValue: 0, unit: '' },
      { key: 'cutoffHz', label: 'Corte', min: 40, max: 12000, step: 20, defaultValue: 2200, unit: 'Hz' },
      { key: 'resonance', label: 'Resonancia Q', min: 0.5, max: 8.0, step: 0.1, defaultValue: 1.2, unit: '' },
      { key: 'drive', label: 'Saturación Entrada', min: 0.8, max: 3.0, step: 0.1, defaultValue: 1.0, unit: '×' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  // ─── DINÁMICA (COMPRESORES, LIMITADORES, PUERTA, EXPANSOR) ───────────────
  {
    type: 'simple-compressor',
    name: 'Compresor Sencillo (1 Perilla)',
    category: 'dynamics',
    description: 'Compresor musical de manejo inmediato para nivelar voces, bajos y pistas rápido.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'amount', label: 'Compresión', min: 0, max: 1, step: 0.02, defaultValue: 0.45, unit: '%' },
      { key: 'speed', label: 'Respuesta (Rápido/Lento)', min: 0, max: 1, step: 0.05, defaultValue: 0.35, unit: '' },
      { key: 'makeupDb', label: 'Ganancia', min: -6, max: 12, step: 0.5, defaultValue: 1.5, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'studio-compressor',
    name: 'Compresor VCA Avanzado',
    category: 'dynamics',
    description: 'Control completo independiente de Attack, Release, Ratio, Threshold, Knee, Sidechain HPF y Makeup Gain.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Threshold', min: -40, max: 0, step: 0.5, defaultValue: -14, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1.2, max: 20, step: 0.2, defaultValue: 4.0, unit: ':1' },
      { key: 'attackMs', label: 'Attack', min: 0.2, max: 80, step: 0.5, defaultValue: 8, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 15, max: 1200, step: 5, defaultValue: 140, unit: 'ms' },
      { key: 'kneeDb', label: 'Knee', min: 0, max: 18, step: 0.5, defaultValue: 4, unit: 'dB' },
      { key: 'makeupDb', label: 'Makeup Gain', min: -6, max: 18, step: 0.5, defaultValue: 3, unit: 'dB' },
      { key: 'sidechainHpfHz', label: 'SC HPF', min: 20, max: 250, step: 5, defaultValue: 40, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'opto-compressor',
    name: 'Compresor Óptico LA-Style',
    category: 'dynamics',
    description: 'Compresión musical dependiente de RMS con ataque suave y recuperación natural.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Umbral', min: -28, max: 6, step: 0.5, defaultValue: -10, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1.5, max: 10, step: 0.5, defaultValue: 4, unit: ':1' },
      { key: 'attackMs', label: 'Ataque', min: 5, max: 80, step: 1, defaultValue: 16, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 40, max: 450, step: 10, defaultValue: 160, unit: 'ms' },
      { key: 'makeupDb', label: 'Makeup', min: -6, max: 12, step: 0.5, defaultValue: 2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'soft-limiter',
    name: 'Limitador Analógico Suave',
    category: 'dynamics',
    description: 'Control de picos suave con lookahead opcional para proteger buses o Master.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdMult', label: 'Umbral', min: 0.8, max: 4.0, step: 0.1, defaultValue: 2.2, unit: '×VU' },
      { key: 'drive', label: 'Empuje', min: 0.5, max: 2.5, step: 0.05, defaultValue: 1.0, unit: '×' },
      { key: 'lookaheadMs', label: 'Lookahead', min: 0, max: 5, step: 0.5, defaultValue: 0, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'brickwall-limiter',
    name: 'Limitador Brickwall de Estudio',
    category: 'dynamics',
    description: 'Techo de pico estricto con lookahead de 2 ms para masterización y protección final.',
    stereoCapable: true,
    defaultLatencySamples: 96,
    params: [
      { key: 'ceilingDb', label: 'Techo', min: -12, max: 0, step: 0.5, defaultValue: -1.0, unit: 'dB' },
      { key: 'gainDb', label: 'Empuje', min: 0, max: 18, step: 0.5, defaultValue: 3.0, unit: 'dB' },
      { key: 'releaseMs', label: 'Release', min: 10, max: 400, step: 5, defaultValue: 80, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'noise-gate',
    name: 'Puerta de Ruido (Noise Gate)',
    category: 'dynamics',
    description: 'Atenúa soplido o fugas debajo del umbral con histéresis, Hold y rango configurable.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Threshold', min: -60, max: -6, step: 1, defaultValue: -28, unit: 'dB' },
      { key: 'attackMs', label: 'Attack', min: 0.5, max: 30, step: 0.5, defaultValue: 3, unit: 'ms' },
      { key: 'holdMs', label: 'Hold', min: 10, max: 400, step: 5, defaultValue: 60, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 20, max: 800, step: 10, defaultValue: 160, unit: 'ms' },
      { key: 'rangeDb', label: 'Atenuación', min: -60, max: 0, step: 1, defaultValue: -36, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'dynamic-expander',
    name: 'Expansor Dinámico',
    category: 'dynamics',
    description: 'Expande el rango dinámico debajo del umbral sin corte abrupto.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Threshold', min: -50, max: -6, step: 1, defaultValue: -24, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1.2, max: 6.0, step: 0.2, defaultValue: 2.2, unit: ':1' },
      { key: 'attackMs', label: 'Attack', min: 1, max: 40, step: 0.5, defaultValue: 6, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 30, max: 600, step: 10, defaultValue: 150, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  // ─── SATURACIÓN, OVERDRIVE, DISTORSIÓN Y FUZZ ────────────────────────────
  {
    type: 'tape-saturator',
    name: 'Saturador Armónico Válvula/Cinta',
    category: 'saturation',
    description: 'Generación asimétrica de armónicos pares e impares con contorno tonal.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Saturación', min: 0.5, max: 6.0, step: 0.1, defaultValue: 2.2, unit: '×' },
      { key: 'biasColor', label: 'Asimetría', min: -1, max: 1, step: 0.05, defaultValue: 0.25, unit: '' },
      { key: 'outputDb', label: 'Nivel Salida', min: -12, max: 6, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'tube-overdrive',
    name: 'Overdrive de Válvula Clásico',
    category: 'saturation',
    description: 'Saturación cálida de triodo asimétrico con compresión natural de armónicos pares.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Overdrive', min: 1, max: 15, step: 0.25, defaultValue: 4.5, unit: '×' },
      { key: 'warmth', label: 'Calidez Par', min: 0, max: 1, step: 0.05, defaultValue: 0.65, unit: '' },
      { key: 'toneHz', label: 'Tono LP', min: 1200, max: 8500, step: 100, defaultValue: 4200, unit: 'Hz' },
      { key: 'outputDb', label: 'Nivel Salida', min: -12, max: 6, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'analog-distortion',
    name: 'Distorsión Analógica (Diodo)',
    category: 'saturation',
    description: 'Recorte simétrico de etapa op-amp/diodo con mordida rica en armónicos impares.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Distorsión', min: 1, max: 25, step: 0.5, defaultValue: 7.5, unit: '×' },
      { key: 'toneHz', label: 'Filtro Tono', min: 900, max: 7500, step: 100, defaultValue: 3400, unit: 'Hz' },
      { key: 'outputDb', label: 'Nivel Salida', min: -18, max: 6, step: 0.5, defaultValue: -1.5, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'vintage-fuzz',
    name: 'Fuzz Vintage de Germanio',
    category: 'saturation',
    description: 'Etapa saturada de transistores con bias ajustable para textura fuzz clásica de los 60/70.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [
      { key: 'fuzz', label: 'Fuzz', min: 1, max: 40, step: 0.5, defaultValue: 14, unit: '×' },
      { key: 'bias', label: 'Bias Transistor', min: -0.8, max: 0.8, step: 0.05, defaultValue: 0.25, unit: '' },
      { key: 'toneHz', label: 'Tono LP', min: 800, max: 6500, step: 100, defaultValue: 2600, unit: 'Hz' },
      { key: 'outputDb', label: 'Nivel Salida', min: -18, max: 6, step: 0.5, defaultValue: -2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  // ─── MODULACIÓN (CHORUS, FLANGER, PHASER, TREMOLO/VIBRATO) ────────────────
  {
    type: 'mono-chorus',
    name: 'Boss CE-2 Chorus (Mono)',
    category: 'modulation',
    description: 'Chorus analógico BBD mono de línea simple sin mezcla estéreo artificial.',
    stereoCapable: false,
    channelCompatibility: 'mono-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.15, max: 4.5, step: 0.05, defaultValue: 0.85, unit: 'Hz' },
      { key: 'depthMs', label: 'Profundidad', min: 0.5, max: 7.0, step: 0.2, defaultValue: 2.8, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  {
    type: 'stereo-chorus',
    name: 'Chorus Estéreo BBD',
    category: 'modulation',
    description: 'Modulación estéreo en cuadratura L/R para buses y retornos del Master.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.15, max: 4.5, step: 0.05, defaultValue: 0.85, unit: 'Hz' },
      { key: 'depthMs', label: 'Profundidad', min: 0.5, max: 7.0, step: 0.2, defaultValue: 2.8, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  {
    type: 'analog-flanger',
    name: 'Flanger Analógico BBD',
    category: 'modulation',
    description: 'Peine modulado con realimentación positiva o negativa (jet sweep clásico).',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.05, max: 3.0, step: 0.05, defaultValue: 0.35, unit: 'Hz' },
      { key: 'depthMs', label: 'Profundidad', min: 0.3, max: 4.5, step: 0.1, defaultValue: 2.1, unit: 'ms' },
      { key: 'manualMs', label: 'Manual', min: 0.5, max: 5.0, step: 0.1, defaultValue: 1.4, unit: 'ms' },
      { key: 'feedback', label: 'Resonancia FB', min: -0.85, max: 0.85, step: 0.05, defaultValue: 0.55, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.6, unit: '%' },
    ],
  },
  {
    type: 'optical-phaser',
    name: 'Phaser Óptico (4 Etapas)',
    category: 'modulation',
    description: 'Banco allpass de 4 etapas para barridos psicodélicos cálidos.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.08, max: 5.0, step: 0.05, defaultValue: 0.45, unit: 'Hz' },
      { key: 'depth', label: 'Profundidad', min: 0.1, max: 1.0, step: 0.02, defaultValue: 0.75, unit: '%' },
      { key: 'centerHz', label: 'Centro Freq', min: 220, max: 2400, step: 20, defaultValue: 780, unit: 'Hz' },
      { key: 'feedback', label: 'Feedback', min: -0.75, max: 0.75, step: 0.05, defaultValue: 0.45, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
    ],
  },
  {
    type: 'mono-tremolo',
    name: 'Tremolo & Vibrato Mono',
    category: 'modulation',
    description: 'Modulación analógica mono de amplitud (bias tremolo) y tono (vibrato).',
    stereoCapable: false,
    channelCompatibility: 'mono-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.5, max: 12, step: 0.1, defaultValue: 4.2, unit: 'Hz' },
      { key: 'tremDepth', label: 'Tremolo', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'vibDepthMs', label: 'Vibrato', min: 0, max: 3.5, step: 0.1, defaultValue: 0.4, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'tremolo-vibrato',
    name: 'Tremolo & Vibrato Estéreo',
    category: 'modulation',
    description: 'Modulación clásica estéreo de amplitud (bias tremolo) y tono (vibrato) con fase L/R.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.5, max: 12, step: 0.1, defaultValue: 4.2, unit: 'Hz' },
      { key: 'tremDepth', label: 'Tremolo', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'vibDepthMs', label: 'Vibrato', min: 0, max: 3.5, step: 0.1, defaultValue: 0.4, unit: 'ms' },
      { key: 'stereoPhase', label: 'Fase L/R', min: 0, max: 180, step: 15, defaultValue: 90, unit: '°' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  // ─── REVERB, DELAY, REVERSE DELAY Y REVERSE REVERB ───────────────────────
  {
    type: 'bbd-delay',
    name: 'Delay Cinta / BBD Analógico',
    category: 'time',
    description: 'Eco de línea analógica con filtrado de agudos y modulación sutil en retroalimentación.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'timeMs', label: 'Tiempo', min: 20, max: 750, step: 5, defaultValue: 240, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.85, step: 0.02, defaultValue: 0.42, unit: '%' },
      { key: 'toneHz', label: 'Tono LP', min: 600, max: 8000, step: 100, defaultValue: 2800, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  {
    type: 'digital-pingpong-delay',
    name: 'Delay Ping-Pong Estéreo',
    category: 'time',
    description: 'Rebotes cruzados L↔R sincronizados con control de dispersión y filtro en el retorno.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'timeMs', label: 'Tiempo', min: 30, max: 900, step: 5, defaultValue: 320, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.88, step: 0.02, defaultValue: 0.48, unit: '%' },
      { key: 'toneHz', label: 'Tono LP', min: 800, max: 10000, step: 100, defaultValue: 4800, unit: 'Hz' },
      { key: 'spread', label: 'Apertura', min: 0, max: 1, step: 0.05, defaultValue: 0.85, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.45, unit: '%' },
    ],
  },
  {
    type: 'reverse-delay',
    name: 'Reverse Delay (Eco Invertido)',
    category: 'time',
    description: 'Lectura invertida por ventanas cruzadas suaves para ecos en reversa estilo cinta volteada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'windowMs', label: 'Ventana', min: 80, max: 850, step: 10, defaultValue: 360, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.82, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'toneHz', label: 'Tono LP', min: 900, max: 9000, step: 100, defaultValue: 4200, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  {
    type: 'spring-reverb',
    name: 'Reverb de Muelles (Spring)',
    category: 'time',
    description: 'Tanque estéreo con difusores allpass, amortiguación y dispersión orgánica.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'decay', label: 'Cola', min: 0.15, max: 0.92, step: 0.02, defaultValue: 0.62, unit: '%' },
      { key: 'damping', label: 'Amortiguación', min: 0.1, max: 0.9, step: 0.02, defaultValue: 0.45, unit: '%' },
      { key: 'width', label: 'Amplitud Estéreo', min: 0, max: 1, step: 0.05, defaultValue: 0.85, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
    ],
  },
  {
    type: 'studio-plate-reverb',
    name: 'Reverb de Placa EMT Estéreo',
    category: 'time',
    description: 'Placa metálica densa con pre-delay, alta difusión inicial y cola sedosa de estudio.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'decay', label: 'Cola', min: 0.2, max: 0.95, step: 0.02, defaultValue: 0.72, unit: '%' },
      { key: 'predelayMs', label: 'Pre-Delay', min: 0, max: 90, step: 2, defaultValue: 18, unit: 'ms' },
      { key: 'damping', label: 'Amortiguación', min: 0.1, max: 0.9, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'width', label: 'Amplitud Estéreo', min: 0, max: 1, step: 0.05, defaultValue: 0.9, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  {
    type: 'reverse-reverb',
    name: 'Reverse Reverb (Envolvente Inversa)',
    category: 'time',
    description: 'Nube difusa de envolvente ascendente previa al corte abrupto para voces y cajas.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'sizeMs', label: 'Duración', min: 120, max: 850, step: 10, defaultValue: 420, unit: 'ms' },
      { key: 'damping', label: 'Amortiguación', min: 0.1, max: 0.85, step: 0.02, defaultValue: 0.32, unit: '%' },
      { key: 'diffusion', label: 'Difusión', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.7, unit: '%' },
      { key: 'width', label: 'Amplitud Estéreo', min: 0, max: 1, step: 0.05, defaultValue: 0.9, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  // ─── PROCESADORES ESTÉREO E IMAGEN ESPACIAL ──────────────────────────────
  {
    type: 'stereo-imager',
    name: 'Procesador Estéreo M/S',
    category: 'spatial',
    description: 'Control Mid/Side de amplitud estéreo, balance L/R y centrado mono de subgraves.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'width', label: 'Amplitud M/S', min: 0, max: 2.0, step: 0.05, defaultValue: 1.25, unit: '×' },
      { key: 'balance', label: 'Balance L/R', min: -1, max: 1, step: 0.05, defaultValue: 0, unit: '' },
      { key: 'bassMonoHz', label: 'Mono < Hz', min: 20, max: 250, step: 5, defaultValue: 90, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'haas-spatializer',
    name: 'Espacializador Haas / Profundidad',
    category: 'spatial',
    description: 'Ensanchamiento psicoacústico con retardo Haas, realce lateral y crossfeed natural.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'delayMs', label: 'Retardo Haas', min: 0.4, max: 22, step: 0.2, defaultValue: 6.5, unit: 'ms' },
      { key: 'sideBoostDb', label: 'Realce Lateral', min: -6, max: 6, step: 0.5, defaultValue: 1.5, unit: 'dB' },
      { key: 'crossfeed', label: 'Crossfeed', min: 0, max: 0.6, step: 0.02, defaultValue: 0.2, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.8, unit: '%' },
    ],
  },
];

export function getRegisteredUniversalCatalog(): readonly UniversalProcessorDescriptor[] {
  return universalProcessorRegistry.listDescriptors();
}

export function getProcessorDescriptor(type: UniversalProcessorType): UniversalProcessorDescriptor {
  if (universalProcessorRegistry.has(type)) {
    return universalProcessorRegistry.getDescriptor(type);
  }
  return UNIVERSAL_PROCESSOR_CATALOG.find((p) => p.type === type) ?? UNIVERSAL_PROCESSOR_CATALOG[0];
}

export function isProcessorCompatibleWithFormat(
  typeOrDescriptor: UniversalProcessorType | UniversalProcessorDescriptor,
  format: 'mono' | 'stereo'
): boolean {
  const desc =
    typeof typeOrDescriptor === 'string'
      ? getProcessorDescriptor(typeOrDescriptor)
      : typeOrDescriptor;
  const compat = desc.channelCompatibility ?? (desc.stereoCapable ? 'mono-and-stereo' : 'mono-only');
  if (format === 'mono') {
    return compat === 'mono-and-stereo' || compat === 'mono-only';
  }
  return compat === 'mono-and-stereo' || compat === 'stereo-only';
}

export function getCompatibleCatalogForFormat(
  format: 'mono' | 'stereo'
): readonly UniversalProcessorDescriptor[] {
  return getRegisteredUniversalCatalog().filter((desc) =>
    isProcessorCompatibleWithFormat(desc, format)
  );
}

export function getMonoInsertCatalog(): readonly UniversalProcessorDescriptor[] {
  return getCompatibleCatalogForFormat('mono');
}

export function getStereoMasterCatalog(): readonly UniversalProcessorDescriptor[] {
  return getCompatibleCatalogForFormat('stereo');
}

export function getDefaultParamsForProcessor(type: UniversalProcessorType): Record<string, number> {
  if (universalProcessorRegistry.has(type)) {
    return universalProcessorRegistry.getDefaultParams(type);
  }
  const desc = getProcessorDescriptor(type);
  const out: Record<string, number> = {};
  for (let i = 0; i < desc.params.length; i++) {
    out[desc.params[i].key] = desc.params[i].defaultValue;
  }
  return out;
}

export function getDefaultParamsForRoute(
  type: UniversalProcessorType,
  routeKind: 'insert' | 'parallel-fx'
): Record<string, number> {
  const params = getDefaultParamsForProcessor(type);
  if (routeKind === 'parallel-fx' && 'mix' in params) {
    params.mix = 1.0;
  }
  return params;
}

/**
 * Stateful, DOM-free, zero-runtime-allocation DSP processor instance
 * backing every universal rack slot across all portastudio emulations.
 */
export class UniversalDspProcessorInstance implements DspProcessorInstance {
  public readonly sampleRate: number;
  private type: UniversalProcessorType = 'bypass';
  private bypassed = false;
  private params: Record<string, number> = {};
  private latencySamples = 0;

  // Lazily allocated biquad stages for EQ/HPF/Tone (not allocated for bypass/unused types)
  private hpfL: BiquadFilter | null = null;
  private hpfR: BiquadFilter | null = null;
  private tiltL: BiquadFilter | null = null;
  private tiltR: BiquadFilter | null = null;
  private busEqLowL: BiquadFilter | null = null;
  private busEqLowR: BiquadFilter | null = null;
  private busEqHighL: BiquadFilter | null = null;
  private busEqHighR: BiquadFilter | null = null;

  // Compressor + Lazily allocated Lookahead limiter state
  private compEnv = 0;
  private lookaheadBufL: Float32Array | null = null;
  private lookaheadBufR: Float32Array | null = null;
  private lookaheadWriteIdx = 0;
  private lookaheadGain = 1;

  // Reverb fixed delay lines (4 parallel Schroeder combs + 2 allpass per channel)
  private static readonly COMB_LENGTHS_L = [1387, 1613, 1879, 2111];
  private static readonly COMB_LENGTHS_R = [1439, 1667, 1931, 2179];
  private static readonly AP_LENGTHS_L = [225, 341];
  private static readonly AP_LENGTHS_R = [241, 373];

  private combBufL: Float32Array[] | null = null;
  private combBufR: Float32Array[] | null = null;
  private readonly combIdxL = new Int32Array(4);
  private readonly combIdxR = new Int32Array(4);
  private readonly combLpL = new Float64Array(4);
  private readonly combLpR = new Float64Array(4);
  private apBufL: Float32Array[] | null = null;
  private apBufR: Float32Array[] | null = null;
  private readonly apIdxL = new Int32Array(2);
  private readonly apIdxR = new Int32Array(2);

  // BBD Delay & Chorus buffers allocated on configure() when needed (never inside processStereo)
  private delayBufL: Float32Array | null = null;
  private delayBufR: Float32Array | null = null;
  private delayWriteIdx = 0;
  private delayLpL = 0;
  private delayLpR = 0;
  private delayLfoPhase = 0;

  private chorusBufL: Float32Array | null = null;
  private chorusBufR: Float32Array | null = null;
  private chorusWriteIdx = 0;
  private chorusPhase = 0;

  // Modular specialized processors (allocated on configure() when selected, zero alloc in processStereo)
  private simpleComp: SimpleCompressorDsp | null = null;
  private studioComp: StudioCompressorDsp | null = null;
  private brickwallLim: BrickwallLimiterDsp | null = null;
  private noiseGate: NoiseGateDsp | null = null;
  private dynamicExp: DynamicExpanderDsp | null = null;
  private console3Eq: Console3BandEqDsp | null = null;
  private svfFilter: SvfFilterDsp | null = null;
  private tubeOd: TubeOverdriveDsp | null = null;
  private analogDist: AnalogDistortionDsp | null = null;
  private vintageFuzz: VintageFuzzDsp | null = null;
  private analogFlanger: AnalogFlangerDsp | null = null;
  private opticalPhaser: OpticalPhaserDsp | null = null;
  private tremoloVib: TremoloVibratoDsp | null = null;
  private pingPongDelay: PingPongDelayDsp | null = null;
  private reverseDelay: ReverseDelayDsp | null = null;
  private plateReverb: PlateReverbDsp | null = null;
  private reverseReverb: ReverseReverbDsp | null = null;
  private stereoImager: StereoImagerDsp | null = null;
  private haasSpatial: HaasSpatializerDsp | null = null;

  // Cached scalar parameters (populated in configure(), zero dictionary lookups in processStereo())
  private parallelWetOnly = false;
  private cachedMix = 1;
  private cachedDryMix = 0;
  private cP0 = 0;
  private cP1 = 0;
  private cP2 = 0;
  private cP3 = 0;
  private cD0 = 0;
  private cD1 = 0;
  private cD2 = 0;

  private readonly studioCompParams = {
    thresholdDb: -14,
    ratio: 4.0,
    attackMs: 8,
    releaseMs: 140,
    kneeDb: 4,
    makeupDb: 3,
    sidechainHpfHz: 40,
  };
  private readonly noiseGateParams = {
    thresholdDb: -28,
    attackMs: 3,
    holdMs: 60,
    releaseMs: 160,
    rangeDb: -36,
  };
  private readonly dynamicExpParams = {
    thresholdDb: -24,
    ratio: 2.2,
    attackMs: 6,
    releaseMs: 150,
  };

  private readonly scratchDryRef: StereoSamplePair = { left: 0, right: 0 };
  private readonly scratchWet: StereoSamplePair = { left: 0, right: 0 };

  constructor(sampleRate: number, type: UniversalProcessorType = 'bypass', params?: Record<string, number>) {
    this.sampleRate = sampleRate;
    this.configure(type, params, false, true);
  }

  private ensureHpfAllocated(): void {
    if (this.hpfL) return;
    this.hpfL = new BiquadFilter(this.sampleRate);
    this.hpfR = new BiquadFilter(this.sampleRate);
  }

  private ensureTiltAllocated(): void {
    if (this.tiltL) return;
    this.tiltL = new BiquadFilter(this.sampleRate);
    this.tiltR = new BiquadFilter(this.sampleRate);
  }

  private ensureBusEqAllocated(): void {
    if (this.busEqLowL) return;
    this.busEqLowL = new BiquadFilter(this.sampleRate);
    this.busEqLowR = new BiquadFilter(this.sampleRate);
    this.busEqHighL = new BiquadFilter(this.sampleRate);
    this.busEqHighR = new BiquadFilter(this.sampleRate);
  }

  private ensureLookaheadAllocated(): void {
    if (this.lookaheadBufL) return;
    const maxLookahead = Math.ceil(this.sampleRate * 0.01) + 8;
    this.lookaheadBufL = new Float32Array(maxLookahead);
    this.lookaheadBufR = new Float32Array(maxLookahead);
  }

  private ensureSpringReverbAllocated(): void {
    if (this.combBufL) return;
    const srScale = Math.max(1, this.sampleRate / 44100);
    this.combBufL = UniversalDspProcessorInstance.COMB_LENGTHS_L.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.combBufR = UniversalDspProcessorInstance.COMB_LENGTHS_R.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.apBufL = UniversalDspProcessorInstance.AP_LENGTHS_L.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.apBufR = UniversalDspProcessorInstance.AP_LENGTHS_R.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
  }

  private ensureBbdDelayAllocated(): void {
    if (this.delayBufL) return;
    const maxDelaySamples = Math.ceil(this.sampleRate * 1.0) + 16;
    this.delayBufL = new Float32Array(maxDelaySamples);
    this.delayBufR = new Float32Array(maxDelaySamples);
  }

  private ensureChorusAllocated(): void {
    if (this.chorusBufL) return;
    const maxChorusSamples = Math.ceil(this.sampleRate * 0.08) + 16;
    this.chorusBufL = new Float32Array(maxChorusSamples);
    this.chorusBufR = new Float32Array(maxChorusSamples);
  }

  public configure(
    type: UniversalProcessorType,
    params?: Record<string, number>,
    bypassed = false,
    immediate = false
  ): void {
    const typeChanged = type !== this.type;
    this.type = type;
    this.bypassed = bypassed;

    const defaults = getDefaultParamsForProcessor(type);
    if (params) {
      for (const k in params) {
        defaults[k] = params[k];
      }
    }
    this.params = defaults;

    if (typeChanged) {
      this.reset();
    }

    this.latencySamples = 0;
    this.cachedMix = this.clampParam('mix', 0, 1, 1);
    this.cachedDryMix = this.parallelWetOnly ? 0 : 1 - this.cachedMix;

    switch (type) {
      case 'bypass':
        break;
      case 'hpf-80hz': {
        this.ensureHpfAllocated();
        const hz = this.clampParam('cutoffHz', 30, 320, 80);
        this.hpfL!.setParameters('highpass', hz, 0.707, 0, immediate || typeChanged);
        this.hpfR!.setParameters('highpass', hz, 0.707, 0, immediate || typeChanged);
        break;
      }
      case 'warm-tilt': {
        this.ensureTiltAllocated();
        const hz = this.clampParam('freqHz', 800, 6000, 2500);
        const db = this.clampParam('gainDb', -9, 9, -2.5);
        this.tiltL!.setParameters('highshelf', hz, 0.707, db, immediate || typeChanged);
        this.tiltR!.setParameters('highshelf', hz, 0.707, db, immediate || typeChanged);
        break;
      }
      case 'parametric-bus-eq': {
        this.ensureBusEqAllocated();
        const lowHz = this.clampParam('lowFreqHz', 45, 400, 110);
        const lowDb = this.clampParam('lowGainDb', -12, 12, 0);
        const highHz = this.clampParam('highFreqHz', 1500, 10000, 5000);
        const highDb = this.clampParam('highGainDb', -12, 12, 0);
        this.busEqLowL!.setParameters('peaking', lowHz, 0.9, lowDb, immediate || typeChanged);
        this.busEqLowR!.setParameters('peaking', lowHz, 0.9, lowDb, immediate || typeChanged);
        this.busEqHighL!.setParameters('peaking', highHz, 0.9, highDb, immediate || typeChanged);
        this.busEqHighR!.setParameters('peaking', highHz, 0.9, highDb, immediate || typeChanged);
        break;
      }
      case 'console-3band-eq': {
        if (!this.console3Eq) this.console3Eq = new Console3BandEqDsp(this.sampleRate);
        this.console3Eq.configure(
          {
            lowFreqHz: this.clampParam('lowFreqHz', 40, 250, 90),
            lowGainDb: this.clampParam('lowGainDb', -12, 12, 0),
            midFreqHz: this.clampParam('midFreqHz', 250, 5000, 1100),
            midGainDb: this.clampParam('midGainDb', -12, 12, 0),
            midQ: this.clampParam('midQ', 0.5, 4.0, 1.2),
            highFreqHz: this.clampParam('highFreqHz', 2500, 14000, 8000),
            highGainDb: this.clampParam('highGainDb', -12, 12, 0),
          },
          immediate || typeChanged
        );
        break;
      }
      case 'svf-filter':
        if (!this.svfFilter) this.svfFilter = new SvfFilterDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 2, 0);
        this.cP1 = this.clampParam('cutoffHz', 40, 12000, 2200);
        this.cP2 = this.clampParam('resonance', 0.5, 8.0, 1.2);
        this.cP3 = this.clampParam('drive', 0.8, 3.0, 1.0);
        break;
      case 'simple-compressor':
        if (!this.simpleComp) this.simpleComp = new SimpleCompressorDsp(this.sampleRate);
        this.cP0 = this.clampParam('amount', 0, 1, 0.45);
        this.cP1 = this.clampParam('speed', 0, 1, 0.35);
        this.cP2 = this.clampParam('makeupDb', -6, 12, 1.5);
        break;
      case 'studio-compressor':
        if (!this.studioComp) this.studioComp = new StudioCompressorDsp(this.sampleRate);
        this.studioCompParams.thresholdDb = this.clampParam('thresholdDb', -40, 0, -14);
        this.studioCompParams.ratio = this.clampParam('ratio', 1.2, 20, 4.0);
        this.studioCompParams.attackMs = this.clampParam('attackMs', 0.2, 80, 8);
        this.studioCompParams.releaseMs = this.clampParam('releaseMs', 15, 1200, 140);
        this.studioCompParams.kneeDb = this.clampParam('kneeDb', 0, 18, 4);
        this.studioCompParams.makeupDb = this.clampParam('makeupDb', -6, 18, 3);
        this.studioCompParams.sidechainHpfHz = this.clampParam('sidechainHpfHz', 20, 250, 40);
        break;
      case 'opto-compressor': {
        const threshDb = this.clampParam('thresholdDb', -28, 6, -10);
        const ratio = this.clampParam('ratio', 1.5, 10, 4);
        const attackMs = this.clampParam('attackMs', 5, 80, 16);
        const releaseMs = this.clampParam('releaseMs', 40, 450, 160);
        const makeupDb = this.clampParam('makeupDb', -6, 12, 2);
        this.cP0 = threshDb;
        this.cP1 = 1 - 1 / ratio;
        this.cP2 = makeupDb;
        this.cD0 = 1 - Math.exp(-1 / ((attackMs / 1000) * this.sampleRate));
        this.cD1 = 1 - Math.exp(-1 / ((releaseMs / 1000) * this.sampleRate));
        break;
      }
      case 'soft-limiter': {
        const threshMult = this.clampParam('thresholdMult', 0.8, 4.0, 2.2);
        const drive = this.clampParam('drive', 0.5, 2.5, 1.0);
        const lookaheadMs = this.clampParam('lookaheadMs', 0, 5, 0);
        this.latencySamples = Math.round((lookaheadMs / 1000) * this.sampleRate);
        if (this.latencySamples > 0) this.ensureLookaheadAllocated();
        this.cP0 = NOMINAL_0VU_INTERNAL * threshMult;
        this.cP1 = drive;
        break;
      }
      case 'brickwall-limiter':
        if (!this.brickwallLim) this.brickwallLim = new BrickwallLimiterDsp(this.sampleRate);
        this.latencySamples = this.brickwallLim.getLatencySamples();
        this.cP0 = this.clampParam('ceilingDb', -12, 0, -1);
        this.cP1 = this.clampParam('gainDb', 0, 18, 3);
        this.cP2 = this.clampParam('releaseMs', 10, 400, 80);
        break;
      case 'noise-gate':
        if (!this.noiseGate) this.noiseGate = new NoiseGateDsp(this.sampleRate);
        this.noiseGateParams.thresholdDb = this.clampParam('thresholdDb', -60, -6, -28);
        this.noiseGateParams.attackMs = this.clampParam('attackMs', 0.5, 30, 3);
        this.noiseGateParams.holdMs = this.clampParam('holdMs', 10, 400, 60);
        this.noiseGateParams.releaseMs = this.clampParam('releaseMs', 20, 800, 160);
        this.noiseGateParams.rangeDb = this.clampParam('rangeDb', -60, 0, -36);
        break;
      case 'dynamic-expander':
        if (!this.dynamicExp) this.dynamicExp = new DynamicExpanderDsp(this.sampleRate);
        this.dynamicExpParams.thresholdDb = this.clampParam('thresholdDb', -50, -6, -24);
        this.dynamicExpParams.ratio = this.clampParam('ratio', 1.2, 6.0, 2.2);
        this.dynamicExpParams.attackMs = this.clampParam('attackMs', 1, 40, 6);
        this.dynamicExpParams.releaseMs = this.clampParam('releaseMs', 30, 600, 150);
        break;
      case 'tape-saturator': {
        const drive = this.clampParam('drive', 0.5, 6.0, 2.2);
        const asym = this.clampParam('biasColor', -1, 1, 0.25);
        const outDb = this.clampParam('outputDb', -12, 6, 0);
        const ref = NOMINAL_0VU_INTERNAL * 2.0;
        const trim = Math.pow(10, outDb / 20);
        this.cP0 = drive / ref;
        this.cP1 = asym * 0.14;
        this.cD0 = (ref * trim) / Math.max(1, Math.pow(drive, 0.55));
        break;
      }
      case 'tube-overdrive':
        if (!this.tubeOd) this.tubeOd = new TubeOverdriveDsp(this.sampleRate);
        this.tubeOd.configure(this.clampParam('toneHz', 1200, 8500, 4200), immediate || typeChanged);
        this.cP0 = this.clampParam('drive', 1, 15, 4.5);
        this.cP1 = this.clampParam('warmth', 0, 1, 0.65);
        this.cP2 = this.clampParam('outputDb', -12, 6, 0);
        break;
      case 'analog-distortion':
        if (!this.analogDist) this.analogDist = new AnalogDistortionDsp(this.sampleRate);
        this.analogDist.configure(this.clampParam('toneHz', 900, 7500, 3400), immediate || typeChanged);
        this.cP0 = this.clampParam('drive', 1, 25, 7.5);
        this.cP1 = this.clampParam('outputDb', -18, 6, -1.5);
        break;
      case 'vintage-fuzz':
        if (!this.vintageFuzz) this.vintageFuzz = new VintageFuzzDsp(this.sampleRate);
        this.vintageFuzz.configure(this.clampParam('toneHz', 800, 6500, 2600), immediate || typeChanged);
        this.cP0 = this.clampParam('fuzz', 1, 40, 14);
        this.cP1 = this.clampParam('bias', -0.8, 0.8, 0.25);
        this.cP2 = this.clampParam('outputDb', -18, 6, -2);
        break;
      case 'mono-chorus':
      case 'stereo-chorus': {
        this.ensureChorusAllocated();
        const rateHz = this.clampParam('rateHz', 0.15, 4.5, 0.85);
        const depthMs = this.clampParam('depthMs', 0.5, 7.0, 2.8);
        this.cD0 = (2 * Math.PI * rateHz) / this.sampleRate;
        this.cD1 = (8.0 / 1000) * this.sampleRate;
        this.cD2 = (depthMs / 1000) * this.sampleRate;
        break;
      }
      case 'analog-flanger':
        if (!this.analogFlanger) this.analogFlanger = new AnalogFlangerDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.05, 3.0, 0.35);
        this.cP1 = this.clampParam('depthMs', 0.3, 4.5, 2.1);
        this.cP2 = this.clampParam('feedback', -0.85, 0.85, 0.55);
        this.cP3 = this.clampParam('manualMs', 0.5, 5.0, 1.4);
        break;
      case 'optical-phaser':
        if (!this.opticalPhaser) this.opticalPhaser = new OpticalPhaserDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.08, 5.0, 0.45);
        this.cP1 = this.clampParam('depth', 0.1, 1.0, 0.75);
        this.cP2 = this.clampParam('centerHz', 220, 2400, 780);
        this.cP3 = this.clampParam('feedback', -0.75, 0.75, 0.45);
        break;
      case 'mono-tremolo':
        if (!this.tremoloVib) this.tremoloVib = new TremoloVibratoDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.5, 12, 4.2);
        this.cP1 = this.clampParam('tremDepth', 0, 1, 0.65);
        this.cP2 = this.clampParam('vibDepthMs', 0, 3.5, 0.4);
        this.cP3 = 0;
        break;
      case 'tremolo-vibrato':
        if (!this.tremoloVib) this.tremoloVib = new TremoloVibratoDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.5, 12, 4.2);
        this.cP1 = this.clampParam('tremDepth', 0, 1, 0.65);
        this.cP2 = this.clampParam('vibDepthMs', 0, 3.5, 0.4);
        this.cP3 = this.clampParam('stereoPhase', 0, 180, 90);
        break;
      case 'bbd-delay': {
        this.ensureBbdDelayAllocated();
        const timeMs = this.clampParam('timeMs', 20, 750, 240);
        const feedback = this.clampParam('feedback', 0, 0.85, 0.42);
        const toneHz = this.clampParam('toneHz', 600, 8000, 2800);
        const w = 2 * Math.PI * toneHz;
        this.cP0 = (timeMs / 1000) * this.sampleRate;
        this.cP1 = feedback;
        this.cD0 = Math.min(0.98, w / (this.sampleRate + w));
        this.cD1 = (2 * Math.PI * 0.6) / this.sampleRate;
        this.cD2 = this.sampleRate * 0.0004;
        break;
      }
      case 'digital-pingpong-delay':
        if (!this.pingPongDelay) this.pingPongDelay = new PingPongDelayDsp(this.sampleRate);
        this.cP0 = this.clampParam('timeMs', 30, 900, 320);
        this.cP1 = this.clampParam('feedback', 0, 0.88, 0.48);
        this.cP2 = this.clampParam('toneHz', 800, 10000, 4800);
        this.cP3 = this.clampParam('spread', 0, 1, 0.85);
        break;
      case 'reverse-delay':
        if (!this.reverseDelay) this.reverseDelay = new ReverseDelayDsp(this.sampleRate);
        this.cP0 = this.clampParam('windowMs', 80, 850, 360);
        this.cP1 = this.clampParam('feedback', 0, 0.82, 0.35);
        this.cP2 = this.clampParam('toneHz', 900, 9000, 4200);
        break;
      case 'spring-reverb': {
        this.ensureSpringReverbAllocated();
        const decay = this.clampParam('decay', 0.15, 0.92, 0.62);
        const damp = this.clampParam('damping', 0.1, 0.9, 0.45);
        const width = this.clampParam('width', 0, 1, 0.85);
        this.cP0 = 0.62 + decay * 0.31;
        this.cP1 = 1 - damp;
        this.cP2 = damp;
        this.cP3 = width * 0.5;
        break;
      }
      case 'studio-plate-reverb':
        if (!this.plateReverb) this.plateReverb = new PlateReverbDsp(this.sampleRate);
        this.cP0 = this.clampParam('decay', 0.2, 0.95, 0.72);
        this.cP1 = this.clampParam('predelayMs', 0, 90, 18);
        this.cP2 = this.clampParam('damping', 0.1, 0.9, 0.35);
        this.cP3 = this.clampParam('width', 0, 1, 0.9);
        break;
      case 'reverse-reverb':
        if (!this.reverseReverb) this.reverseReverb = new ReverseReverbDsp(this.sampleRate);
        this.cP0 = this.clampParam('sizeMs', 120, 850, 420);
        this.cP1 = this.clampParam('damping', 0.1, 0.85, 0.32);
        this.cP2 = this.clampParam('diffusion', 0.2, 0.9, 0.7);
        this.cP3 = this.clampParam('width', 0, 1, 0.9);
        break;
      case 'stereo-imager':
        if (!this.stereoImager) this.stereoImager = new StereoImagerDsp(this.sampleRate);
        this.cP0 = this.clampParam('width', 0, 2.0, 1.25);
        this.cP1 = this.clampParam('balance', -1, 1, 0);
        this.cP2 = this.clampParam('bassMonoHz', 20, 250, 90);
        this.stereoImager.configure(this.cP2, immediate || typeChanged);
        break;
      case 'haas-spatializer':
        if (!this.haasSpatial) this.haasSpatial = new HaasSpatializerDsp(this.sampleRate);
        this.cP0 = this.clampParam('delayMs', 0.4, 22, 6.5);
        this.cP1 = this.clampParam('sideBoostDb', -6, 6, 1.5);
        this.cP2 = this.clampParam('crossfeed', 0, 0.6, 0.2);
        break;
    }
  }

  public getType(): UniversalProcessorType {
    return this.type;
  }

  public setParallelWetOnly(enabled: boolean): void {
    this.parallelWetOnly = enabled;
    this.cachedDryMix = this.parallelWetOnly ? 0 : 1 - this.cachedMix;
  }

  public getLatencySamples(): number {
    return this.bypassed || this.type === 'bypass' ? 0 : this.latencySamples;
  }

  public reset(): void {
    this.hpfL?.resetState();
    this.hpfR?.resetState();
    this.tiltL?.resetState();
    this.tiltR?.resetState();
    this.busEqLowL?.resetState();
    this.busEqLowR?.resetState();
    this.busEqHighL?.resetState();
    this.busEqHighR?.resetState();
    this.compEnv = 0;
    if (this.lookaheadBufL && this.lookaheadBufR) {
      this.lookaheadBufL.fill(0);
      this.lookaheadBufR.fill(0);
    }
    this.lookaheadWriteIdx = 0;
    this.lookaheadGain = 1;

    if (this.combBufL && this.combBufR && this.apBufL && this.apBufR) {
      for (let i = 0; i < 4; i++) {
        this.combBufL[i].fill(0);
        this.combBufR[i].fill(0);
        this.combIdxL[i] = 0;
        this.combIdxR[i] = 0;
        this.combLpL[i] = 0;
        this.combLpR[i] = 0;
      }
      for (let i = 0; i < 2; i++) {
        this.apBufL[i].fill(0);
        this.apBufR[i].fill(0);
        this.apIdxL[i] = 0;
        this.apIdxR[i] = 0;
      }
    }

    if (this.delayBufL && this.delayBufR) {
      this.delayBufL.fill(0);
      this.delayBufR.fill(0);
    }
    this.delayWriteIdx = 0;
    this.delayLpL = 0;
    this.delayLpR = 0;
    this.delayLfoPhase = 0;

    if (this.chorusBufL && this.chorusBufR) {
      this.chorusBufL.fill(0);
      this.chorusBufR.fill(0);
    }
    this.chorusWriteIdx = 0;
    this.chorusPhase = 0;

    this.simpleComp?.reset();
    this.studioComp?.reset();
    this.brickwallLim?.reset();
    this.noiseGate?.reset();
    this.dynamicExp?.reset();
    this.console3Eq?.reset();
    this.svfFilter?.reset();
    this.tubeOd?.reset();
    this.analogDist?.reset();
    this.vintageFuzz?.reset();
    this.analogFlanger?.reset();
    this.opticalPhaser?.reset();
    this.tremoloVib?.reset();
    this.pingPongDelay?.reset();
    this.reverseDelay?.reset();
    this.plateReverb?.reset();
    this.reverseReverb?.reset();
    this.stereoImager?.reset();
    this.haasSpatial?.reset();
  }

  private clampParam(key: string, min: number, max: number, fallback: number): number {
    const v = this.params[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, v));
  }

  private readChorusInterp(buf: Float32Array, delay: number, len: number): number {
    let rp = this.chorusWriteIdx - delay;
    while (rp < 0) rp += len;
    const floorRp = Math.floor(rp);
    const idx0 = floorRp % len;
    const idx1 = (idx0 + 1) % len;
    const f = rp - floorRp;
    return buf[idx0] + (buf[idx1] - buf[idx0]) * f;
  }

  public processStereo(inL: number, inR: number, out: StereoSamplePair): void {
    if (this.bypassed || this.type === 'bypass') {
      out.left = inL;
      out.right = inR;
      return;
    }

    const mix = this.cachedMix;
    const wet = this.scratchWet;
    wet.left = inL;
    wet.right = inR;
    const dryRef = this.scratchDryRef;
    dryRef.left = inL;
    dryRef.right = inR;

    switch (this.type) {
      case 'hpf-80hz':
        wet.left = this.hpfL!.processSample(inL);
        wet.right = this.hpfR!.processSample(inR);
        break;

      case 'warm-tilt':
        wet.left = this.tiltL!.processSample(inL);
        wet.right = this.tiltR!.processSample(inR);
        break;

      case 'parametric-bus-eq':
        wet.left = this.busEqHighL!.processSample(this.busEqLowL!.processSample(inL));
        wet.right = this.busEqHighR!.processSample(this.busEqLowR!.processSample(inR));
        break;

      case 'console-3band-eq':
        this.console3Eq?.process(inL, inR, wet);
        break;

      case 'svf-filter':
        this.svfFilter?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      case 'simple-compressor':
        this.simpleComp?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;

      case 'studio-compressor':
        this.studioComp?.process(inL, inR, this.studioCompParams, wet);
        break;

      case 'soft-limiter': {
        const thresh = this.cP0;
        const drive = this.cP1;

        if (this.latencySamples > 0 && this.lookaheadBufL && this.lookaheadBufR) {
          const bufLen = this.lookaheadBufL.length;
          const xL = inL * drive;
          const xR = inR * drive;
          this.lookaheadBufL[this.lookaheadWriteIdx] = xL;
          this.lookaheadBufR[this.lookaheadWriteIdx] = xR;

          const peakAhead = Math.max(Math.abs(xL), Math.abs(xR), 1e-9);
          const desiredGain = peakAhead > thresh ? thresh / peakAhead : 1;
          const coeff = desiredGain < this.lookaheadGain ? 0.25 : 0.004;
          this.lookaheadGain += (desiredGain - this.lookaheadGain) * coeff;

          let readIdx = this.lookaheadWriteIdx - this.latencySamples;
          if (readIdx < 0) readIdx += bufLen;
          const delayedL = this.lookaheadBufL[readIdx];
          const delayedR = this.lookaheadBufR[readIdx];
          this.lookaheadWriteIdx = (this.lookaheadWriteIdx + 1) % bufLen;

          dryRef.left = delayedL / drive;
          dryRef.right = delayedR / drive;
          wet.left = delayedL * this.lookaheadGain;
          wet.right = delayedR * this.lookaheadGain;
        } else {
          const xL = inL * drive;
          const axL = Math.abs(xL);
          wet.left = axL <= thresh ? xL : Math.sign(xL) * (thresh + thresh * 0.5 * Math.tanh((axL - thresh) / thresh));
          const xR = inR * drive;
          const axR = Math.abs(xR);
          wet.right = axR <= thresh ? xR : Math.sign(xR) * (thresh + thresh * 0.5 * Math.tanh((axR - thresh) / thresh));
        }
        break;
      }

      case 'brickwall-limiter':
        this.brickwallLim?.process(inL, inR, this.cP0, this.cP1, this.cP2, dryRef, wet);
        break;

      case 'noise-gate':
        this.noiseGate?.process(inL, inR, this.noiseGateParams, wet);
        break;

      case 'dynamic-expander':
        this.dynamicExp?.process(inL, inR, this.dynamicExpParams, wet);
        break;

      case 'opto-compressor': {
        const threshDb = this.cP0;
        const compSlope = this.cP1;
        const makeupDb = this.cP2;

        const level = Math.max(Math.abs(inL), Math.abs(inR), 1e-7);
        const coeff = level > this.compEnv ? this.cD0 : this.cD1;
        this.compEnv += (level - this.compEnv) * coeff;

        const envDb = 20 * Math.log10(Math.max(this.compEnv, 1e-7) / NOMINAL_0VU_INTERNAL);
        let gainReductionDb = 0;
        if (envDb > threshDb) {
          gainReductionDb = (envDb - threshDb) * compSlope;
        }
        const totalGain = Math.pow(10, (makeupDb - gainReductionDb) / 20);
        wet.left = inL * totalGain;
        wet.right = inR * totalGain;
        break;
      }

      case 'tape-saturator': {
        const driveInvRef = this.cP0;
        const asymCoeff = this.cP1;
        const outScale = this.cD0;

        const normL = inL * driveInvRef;
        wet.left = Math.tanh(normL + asymCoeff * normL * normL) * outScale;
        const normR = inR * driveInvRef;
        wet.right = Math.tanh(normR + asymCoeff * normR * normR) * outScale;
        break;
      }

      case 'tube-overdrive':
        this.tubeOd?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;

      case 'analog-distortion':
        this.analogDist?.process(inL, inR, this.cP0, this.cP1, wet);
        break;

      case 'vintage-fuzz':
        this.vintageFuzz?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;

      case 'spring-reverb': {
        if (!this.combBufL || !this.combBufR || !this.apBufL || !this.apBufR) break;
        const fbBase = this.cP0;
        const oneMinusDamp = this.cP1;
        const damp = this.cP2;
        const halfWidth = this.cP3;
        const monoIn = (inL + inR) * 0.5;

        let sumL = 0;
        let sumR = 0;
        for (let c = 0; c < 4; c++) {
          const bufL = this.combBufL[c];
          const idxL = this.combIdxL[c];
          const yL = bufL[idxL];
          const lpL = yL * oneMinusDamp + this.combLpL[c] * damp;
          this.combLpL[c] = lpL;
          bufL[idxL] = monoIn + lpL * fbBase;
          this.combIdxL[c] = idxL + 1 >= bufL.length ? 0 : idxL + 1;
          sumL += yL;

          const bufR = this.combBufR[c];
          const idxR = this.combIdxR[c];
          const yR = bufR[idxR];
          const lpR = yR * oneMinusDamp + this.combLpR[c] * damp;
          this.combLpR[c] = lpR;
          bufR[idxR] = monoIn + lpR * fbBase;
          this.combIdxR[c] = idxR + 1 >= bufR.length ? 0 : idxR + 1;
          sumR += yR;
        }

        let diffL = sumL * 0.25;
        let diffR = sumR * 0.25;
        const apG = 0.5;
        for (let a = 0; a < 2; a++) {
          const bL = this.apBufL[a];
          const iL = this.apIdxL[a];
          const dL = bL[iL];
          const nextBL = diffL + apG * dL;
          bL[iL] = nextBL;
          diffL = dL - apG * nextBL;
          this.apIdxL[a] = iL + 1 >= bL.length ? 0 : iL + 1;

          const bR = this.apBufR[a];
          const iR = this.apIdxR[a];
          const dR = bR[iR];
          const nextBR = diffR + apG * dR;
          bR[iR] = nextBR;
          diffR = dR - apG * nextBR;
          this.apIdxR[a] = iR + 1 >= bR.length ? 0 : iR + 1;
        }

        const mid = (diffL + diffR) * 0.5;
        const side = (diffL - diffR) * halfWidth;
        wet.left = mid + side;
        wet.right = mid - side;
        break;
      }

      case 'studio-plate-reverb':
        this.plateReverb?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      case 'reverse-reverb':
        this.reverseReverb?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      case 'bbd-delay': {
        if (!this.delayBufL || !this.delayBufR) break;
        const len = this.delayBufL.length;
        this.delayLfoPhase += this.cD1;
        if (this.delayLfoPhase > 2 * Math.PI) this.delayLfoPhase -= 2 * Math.PI;
        const modSamples = Math.sin(this.delayLfoPhase) * this.cD2;
        const delaySamples = Math.max(1, Math.min(len - 4, this.cP0 + modSamples));

        let readPos = this.delayWriteIdx - delaySamples;
        if (readPos < 0) readPos += len;
        const floorRead = Math.floor(readPos);
        const r0 = floorRead % len;
        const r1 = (r0 + 1) % len;
        const frac = readPos - floorRead;

        const delayedL = this.delayBufL[r0] + (this.delayBufL[r1] - this.delayBufL[r0]) * frac;
        const delayedR = this.delayBufR[r0] + (this.delayBufR[r1] - this.delayBufR[r0]) * frac;

        const lpAlpha = this.cD0;
        this.delayLpL += (delayedL - this.delayLpL) * lpAlpha;
        this.delayLpR += (delayedR - this.delayLpR) * lpAlpha;

        const fb = this.cP1;
        const fbLimit = NOMINAL_0VU_INTERNAL * 3.0;
        this.delayBufL[this.delayWriteIdx] = fbLimit * Math.tanh((inL + this.delayLpL * fb) / fbLimit);
        this.delayBufR[this.delayWriteIdx] = fbLimit * Math.tanh((inR + this.delayLpR * fb) / fbLimit);
        this.delayWriteIdx = (this.delayWriteIdx + 1) % len;

        wet.left = this.delayLpL;
        wet.right = this.delayLpR;
        break;
      }

      case 'digital-pingpong-delay':
        this.pingPongDelay?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      case 'reverse-delay':
        this.reverseDelay?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;

      case 'mono-chorus': {
        if (!this.chorusBufL) break;
        const len = this.chorusBufL.length;
        this.chorusBufL[this.chorusWriteIdx] = inL;

        this.chorusPhase += this.cD0;
        if (this.chorusPhase > 2 * Math.PI) this.chorusPhase -= 2 * Math.PI;

        const baseDelay = this.cD1;
        const depthSamp = this.cD2;
        const dM = baseDelay + depthSamp * (0.5 + 0.5 * Math.sin(this.chorusPhase));
        const modSig = this.readChorusInterp(this.chorusBufL, dM, len);
        this.chorusWriteIdx = (this.chorusWriteIdx + 1) % len;
        wet.left = modSig;
        wet.right = modSig;
        break;
      }

      case 'stereo-chorus': {
        if (!this.chorusBufL || !this.chorusBufR) break;
        const len = this.chorusBufL.length;
        this.chorusBufL[this.chorusWriteIdx] = inL;
        this.chorusBufR[this.chorusWriteIdx] = inR;

        this.chorusPhase += this.cD0;
        if (this.chorusPhase > 2 * Math.PI) this.chorusPhase -= 2 * Math.PI;

        const baseDelay = this.cD1;
        const depthSamp = this.cD2;
        const dL = baseDelay + depthSamp * (0.5 + 0.5 * Math.sin(this.chorusPhase));
        const dR = baseDelay + depthSamp * (0.5 + 0.5 * Math.cos(this.chorusPhase));

        wet.left = this.readChorusInterp(this.chorusBufL, dL, len);
        wet.right = this.readChorusInterp(this.chorusBufR, dR, len);
        this.chorusWriteIdx = (this.chorusWriteIdx + 1) % len;
        break;
      }

      case 'analog-flanger':
        this.analogFlanger?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      case 'optical-phaser':
        this.opticalPhaser?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      case 'mono-tremolo': {
        const y = this.tremoloVib
          ? this.tremoloVib.processMono(inL, this.cP0, this.cP1, this.cP2)
          : inL;
        wet.left = y;
        wet.right = y;
        break;
      }

      case 'tremolo-vibrato':
        this.tremoloVib?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      case 'stereo-imager':
        this.stereoImager?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;

      case 'haas-spatializer':
        this.haasSpatial?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
    }

    const dryMix = this.cachedDryMix;
    const outL = dryRef.left * dryMix + wet.left * mix;
    const outR = dryRef.right * dryMix + wet.right * mix;
    out.left = Number.isFinite(outL) ? outL : inL;
    out.right = Number.isFinite(outR) ? outR : inR;
  }

  /**
   * Pure single-channel mono DSP processing path for mono channel inserts.
   * Executes native mono algorithms without artificial L+R stereo downmixing.
   */
  public processMono(sample: number): number {
    if (this.bypassed || this.type === 'bypass') {
      return sample;
    }

    if (this.type === 'analog-flanger') {
      const wet = this.analogFlanger
        ? this.analogFlanger.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3)
        : sample;
      const res = sample * this.cachedDryMix + wet * this.cachedMix;
      return Number.isFinite(res) ? res : sample;
    }

    if (this.type === 'optical-phaser') {
      const wet = this.opticalPhaser
        ? this.opticalPhaser.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3)
        : sample;
      const res = sample * this.cachedDryMix + wet * this.cachedMix;
      return Number.isFinite(res) ? res : sample;
    }

    if (this.type === 'mono-chorus' || this.type === 'mono-tremolo') {
      this.processStereo(sample, sample, this.scratchWet);
      return Number.isFinite(this.scratchWet.left) ? this.scratchWet.left : sample;
    }

    this.processStereo(sample, sample, this.scratchWet);
    return Number.isFinite(this.scratchWet.left) ? this.scratchWet.left : sample;
  }
}

let builtinRegistered = false;

export function ensureBuiltinUniversalProcessorsRegistered(): void {
  if (builtinRegistered) return;
  builtinRegistered = true;
  for (const descriptor of UNIVERSAL_PROCESSOR_CATALOG) {
    if (!universalProcessorRegistry.has(descriptor.type)) {
      universalProcessorRegistry.register({
        descriptor,
        createInstance: (sampleRate, params) =>
          new UniversalDspProcessorInstance(sampleRate, descriptor.type, params),
      });
    }
  }
}

// Register all built-in universal catalog processors into the decoupled registry
ensureBuiltinUniversalProcessorsRegistered();
