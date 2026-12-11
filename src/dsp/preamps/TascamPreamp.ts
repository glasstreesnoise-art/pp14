import type { PreampHardwareConfig, PreampTopology } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { ChannelPreamp, NOMINAL_0VU_INTERNAL } from './ChannelPreamp';
import { Preamp144 } from './Preamp144';
import { Preamp244 } from './Preamp244';

export { NOMINAL_0VU_INTERNAL };
export type { ChannelPreamp };

/**
 * Crea el preamplificador específico según la topología analógica declarada en la configuración.
 */
export function createChannelPreamp(
  sampleRate: number,
  preampConfig: PreampHardwareConfig = TASCAM_244_CONFIG.preamp
): ChannelPreamp {
  if (preampConfig.topology === 'discrete-jfet-class-a') {
    return new Preamp144(sampleRate, preampConfig);
  }
  return new Preamp244(sampleRate, preampConfig);
}

/**
 * Fachada retrocompatible para llamadas existentes a `new TascamPreamp(sr, cfg)`:
 * delega íntegramente al modelo físico correspondiente (`Preamp144` o `Preamp244`)
 * sin compartir una implementación genérica de saturación ni de filtrado.
 */
export class TascamPreamp implements ChannelPreamp {
  public readonly topology: PreampTopology;
  private readonly impl: ChannelPreamp;

  constructor(sampleRate: number, preampConfig: PreampHardwareConfig = TASCAM_244_CONFIG.preamp) {
    this.impl = createChannelPreamp(sampleRate, preampConfig);
    this.topology = this.impl.topology;
  }

  public setTrimDb(trimDb: number, immediate = false): void {
    this.impl.setTrimDb(trimDb, immediate);
  }

  public getTrimDb(): number {
    return this.impl.getTrimDb();
  }

  public hasHardwareOverloadLed(): boolean {
    return this.impl.hasHardwareOverloadLed();
  }

  public isOverloadLedLit(): boolean {
    return this.impl.isOverloadLedLit();
  }

  public reset(): void {
    this.impl.reset();
  }

  public processSample(inputSample: number, applyTrim = true): number {
    return this.impl.processSample(inputSample, applyTrim);
  }
}
