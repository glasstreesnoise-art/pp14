import React, { useState } from 'react';
import { CassetteState, TapeDefect } from '../../cassette/Cassette';
import { DBX_TYPE_II_CONFIG } from '../../dsp/noise-reduction/DbxTypeII';
import { DOLBY_B_CONFIG } from '../../dsp/noise-reduction/DolbyB';
import { TAPE_PROFILES } from '../../dsp/tape/TapeProfiles';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';

type TapeDefectType = TapeDefect['type'];

interface TechnicalAuditDialogProps {
  open: boolean;
  cassette: CassetteState;
  currentPositionMeters: number;
  hardwareConfig?: PortastudioHardwareConfig;
  onClose: () => void;
  onSimulateStorageAging: (years: number, tempC: number, humidityPct: number) => { printThroughEvents: number };
  onAddPhysicalDefect: (params: {
    type: TapeDefectType;
    severity: number;
    lengthMeters: number;
    affectedTracks: Array<1 | 2 | 3 | 4>;
  }) => void;
  onRemovePhysicalDefect: (defectId: string) => void;
}

const DEFECT_LABELS: Record<TapeDefectType, string> = {
  'dropout-brief': 'Dropout breve',
  'hf-partial-loss': 'Pérdida parcial de agudos',
  'severe-loss': 'Pérdida severa',
  crease: 'Pliegue físico',
  'edge-damage': 'Daño de borde (P1/P4)',
  'contact-issue': 'Problema de contacto cabezal',
  'localized-wear': 'Desgaste localizado',
};

export const TechnicalAuditDialog: React.FC<TechnicalAuditDialogProps> = ({
  open,
  cassette,
  currentPositionMeters,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onClose,
  onSimulateStorageAging,
  onAddPhysicalDefect,
  onRemovePhysicalDefect,
}) => {
  const [tab, setTab] = useState<'cassette' | 'params'>('cassette');
  const [years, setYears] = useState(12);
  const [tempC, setTempC] = useState(28);
  const [humidity, setHumidity] = useState(68);
  const [defectType, setDefectType] = useState<TapeDefectType>('dropout-brief');
  const [defectSeverity, setDefectSeverity] = useState(0.6);
  const [defectLengthM, setDefectLengthM] = useState(0.08);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  if (!open) return null;

  const isDolbyB = hardwareConfig.noiseReduction.system === 'dolby-b';
  const isBaxandall = hardwareConfig.equalizer.topology === 'two-band-shelving';
  const speedSrcNote = hardwareConfig.transport.nominalSpeedIps.note
    ? `${hardwareConfig.transport.nominalSpeedIps.source} — ${hardwareConfig.transport.nominalSpeedIps.note}`
    : hardwareConfig.transport.nominalSpeedIps.source;

  const auditRows = [
    { name: 'Modelo activo', val: `${hardwareConfig.identity.displayName} (${hardwareConfig.identity.releaseYear})`, cert: 'VERIFIED', src: 'Registro multimodelo' },
    { name: 'Formato de pistas', val: '4 pistas mono unidireccional', cert: 'VERIFIED', src: hardwareConfig.transport.nominalSpeedIps.source },
    { name: 'Velocidad nominal', val: `${hardwareConfig.transport.nominalSpeedIps.value} ips (${hardwareConfig.transport.nominalSpeedCmPerSec.value} cm/s)`, cert: hardwareConfig.transport.nominalSpeedIps.certainty, src: speedSrcNote },
    { name: 'Pitch Control', val: `±${Math.round(hardwareConfig.transport.pitchRangeFraction.value * 100)} %`, cert: hardwareConfig.transport.pitchRangeFraction.certainty, src: hardwareConfig.transport.pitchRangeFraction.source },
    { name: 'Wow & Flutter objetivo', val: `${hardwareConfig.transport.wowFlutterRmsJisPercent.value}% RMS / ${hardwareConfig.transport.wowFlutterPeakDinPercent.value}% peak DIN`, cert: hardwareConfig.transport.wowFlutterPeakDinPercent.certainty, src: hardwareConfig.transport.wowFlutterPeakDinPercent.source },
    { name: 'Cabezales', val: `2 cabezales (${hardwareConfig.heads.eraseMaterial.value} + R/P ${hardwareConfig.heads.recPlayMaterial.value})`, cert: hardwareConfig.heads.recPlayMaterial.certainty, src: hardwareConfig.heads.recPlayMaterial.source },
    { name: 'Ecualización de canal', val: isBaxandall ? `Baxandall 2 bandas (±${hardwareConfig.equalizer.gainRangeDb.value} dB @ ${hardwareConfig.equalizer.lowShelfCornerHz?.value ?? 100} Hz / ${((hardwareConfig.equalizer.highShelfCornerHz?.value ?? 10000) / 1000).toFixed(0)} kHz)` : `Paramétrico doble barrido (±${hardwareConfig.equalizer.gainRangeDb.value} dB)`, cert: hardwareConfig.equalizer.gainRangeDb.certainty, src: hardwareConfig.equalizer.gainRangeDb.source },
    hardwareConfig.preamp.hasOverloadLed === false
      ? {
          name: 'Techo entrada / Overload LED',
          val: `Sin LED OL por canal · Máx +8 dBV (${hardwareConfig.preamp.maxInputVolts.value} V RMS)`,
          cert: hardwareConfig.preamp.maxInputVolts.certainty,
          src: hardwareConfig.preamp.maxInputVolts.source,
        }
      : {
          name: 'Overload LED / Techo',
          val: `+${hardwareConfig.preamp.overloadLedAboveNominalDb.value} dB LED · ${hardwareConfig.preamp.maxInputVolts.value} V RMS`,
          cert: hardwareConfig.preamp.overloadLedAboveNominalDb.certainty,
          src: hardwareConfig.preamp.overloadLedAboveNominalDb.source,
        },
    { name: 'Ecualización de cinta', val: `Type II CrO₂ (${hardwareConfig.heads.tapeEqMicroseconds.value} μs)`, cert: 'VERIFIED', src: 'Spec 4.3 / 11' },
    { name: 'Diafonía entre pistas', val: `> ${hardwareConfig.heads.crosstalkFloorDb.value} dB @ 1 kHz`, cert: hardwareConfig.heads.crosstalkFloorDb.certainty, src: hardwareConfig.heads.crosstalkFloorDb.source },
    isDolbyB
      ? { name: 'Reducción de ruido Dolby B', val: `${hardwareConfig.noiseReduction.encoderCount.value} encoders (BUS L/R) + ${hardwareConfig.noiseReduction.decoderCount.value} decoders (P1–P4), fijo sin bypass (curva banco pendiente)`, cert: hardwareConfig.noiseReduction.measuredCurveCalibration.certainty, src: `${hardwareConfig.noiseReduction.type.source}; ${DOLBY_B_CONFIG.measured144Curve.source}` }
      : { name: 'Curva DBX Type II CATSAM 244', val: 'Compresión 2:1 / 1:2 + detector RMS + filtros', cert: DBX_TYPE_II_CONFIG.compressionRatio.certainty, src: DBX_TYPE_II_CONFIG.measured244Curve.source },
    { name: 'TDK SA / Maxell UDXL-II', val: `MOL/SOL calibración (${TAPE_PROFILES['tdk-sa'].thdDriveCoeff.certainty})`, cert: TAPE_PROFILES['tdk-sa'].thdDriveCoeff.certainty, src: TAPE_PROFILES['tdk-sa'].thdDriveCoeff.source },
    {
      name: `Reverb / FX internos en chasis ${hardwareConfig.identity.shortName}`,
      val: 'Ausente en hardware original (rack universal en patchbay externo)',
      cert: 'NOT_APPLICABLE',
      src: 'Spec 5.1 / 23',
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="audit-title"
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
    >
      <div
        style={{ color: 'var(--case-ink)' }}
        className="case-chassis w-full max-w-3xl p-5 max-h-[90vh] overflow-y-auto"
      >
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="flex items-center justify-between pb-3 border-b"
        >
          <h2 id="audit-title" className="text-base font-display font-bold">
            Estado del Cassette y Auditoría Técnica · {hardwareConfig.identity.shortName}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="case-drawn-btn px-2.5 py-1 text-xs font-mono cursor-pointer"
          >
            Cerrar
          </button>
        </div>

        <div className="case-well mt-3 flex items-center gap-1 p-1 w-fit">
          <button
            type="button"
            onClick={() => setTab('cassette')}
            style={
              tab === 'cassette'
                ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                : { color: 'var(--case-well-muted)' }
            }
            className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer"
          >
            Física del Cassette y Defectos
          </button>
          <button
            type="button"
            onClick={() => setTab('params')}
            style={
              tab === 'params'
                ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                : { color: 'var(--case-well-muted)' }
            }
            className="px-3 py-1.5 text-xs font-bold rounded-[2px] cursor-pointer"
          >
            Incertidumbre Técnica (Spec 23)
          </button>
        </div>

        {tab === 'cassette' ? (
          <div className="mt-4 flex flex-col gap-4">
            {/* Magnetic & Mechanical Condition */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono tabular-nums">
              <div className="case-panel p-2.5">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  COERCITIVIDAD
                </div>
                <div className="text-sm font-bold">
                  {(cassette.magneticState.coercivityRetention * 100).toFixed(1)}%
                </div>
              </div>
              <div className="case-panel p-2.5">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  INTEGRIDAD BINDER
                </div>
                <div className="text-sm font-bold">
                  {(cassette.chemicalState.binderIntegrity * 100).toFixed(1)}%
                </div>
              </div>
              <div className="case-panel p-2.5">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  COEF. FRICCIÓN
                </div>
                <div className="text-sm font-bold">
                  {cassette.mechanicalState.frictionCoefficient.toFixed(2)}×
                </div>
              </div>
              <div className="case-panel p-2.5">
                <div style={{ color: 'var(--case-ink-muted)' }} className="text-[10px]">
                  GENERACIONES
                </div>
                <div className="text-sm font-bold">{cassette.generations.length}</div>
              </div>
            </div>

            {/* Storage Aging Simulator */}
            <div className="case-panel p-3">
              <div className="text-xs font-display font-bold mb-2">
                Simulación de Envejecimiento por Almacenamiento (Print-Through y Degradación Química)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end">
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Años guardada
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={years}
                    onChange={(e) => setYears(Number(e.target.value))}
                    className="case-input mt-1 w-full px-2 py-1 text-xs"
                  />
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Temp (°C)
                  <input
                    type="number"
                    min={5}
                    max={50}
                    value={tempC}
                    onChange={(e) => setTempC(Number(e.target.value))}
                    className="case-input mt-1 w-full px-2 py-1 text-xs"
                  />
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Humedad (%RH)
                  <input
                    type="number"
                    min={15}
                    max={95}
                    value={humidity}
                    onChange={(e) => setHumidity(Number(e.target.value))}
                    className="case-input mt-1 w-full px-2 py-1 text-xs"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    const res = onSimulateStorageAging(years, tempC, humidity);
                    setStatusMsg(
                      `Almacenamiento simulado (+${years} años): ${res.printThroughEvents} transferencias de print-through aplicadas.`
                    );
                  }}
                  className="case-drawn-btn-accent px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  Simular Paso del Tiempo
                </button>
              </div>
            </div>

            {/* Physical Defect Injector & List */}
            <div className="case-panel p-3">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-display font-bold">
                  Defectos Físicos Anclados a Posición ({cassette.defects.length})
                </span>
                <span
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono tabular-nums"
                >
                  Posición actual: {currentPositionMeters.toFixed(2)} m
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 items-end mb-3">
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="sm:col-span-2 text-[11px] font-mono"
                >
                  Tipo de defecto
                  <select
                    value={defectType}
                    onChange={(e) => setDefectType(e.target.value as TapeDefectType)}
                    className="case-select mt-1 w-full px-2 py-1 text-xs"
                  >
                    {Object.entries(DEFECT_LABELS).map(([k, lbl]) => (
                      <option key={k} value={k}>
                        {lbl}
                      </option>
                    ))}
                  </select>
                </label>
                <label
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[11px] font-mono"
                >
                  Severidad ({Math.round(defectSeverity * 100)}%)
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.1}
                    value={defectSeverity}
                    onChange={(e) => setDefectSeverity(Number(e.target.value))}
                    className="case-range mt-2 w-full"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    onAddPhysicalDefect({
                      type: defectType,
                      severity: defectSeverity,
                      lengthMeters: defectLengthM,
                      affectedTracks: defectType === 'edge-damage' ? [1, 4] : [1, 2, 3, 4],
                    });
                    setDefectLengthM(0.08);
                    setStatusMsg(`Defecto "${DEFECT_LABELS[defectType]}" fijado en ${currentPositionMeters.toFixed(2)} m.`);
                  }}
                  className="case-drawn-btn px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  Fijar en posición
                </button>
              </div>

              {cassette.defects.length > 0 && (
                <div className="flex flex-col gap-1.5 max-h-36 overflow-y-auto">
                  {cassette.defects.map((d) => (
                    <div
                      key={d.id}
                      className="case-panel-soft flex items-center justify-between text-[11px] font-mono px-2.5 py-1.5"
                    >
                      <span>
                        {DEFECT_LABELS[d.type]} · {d.position.toFixed(2)}–{(d.position + d.length).toFixed(2)} m · Pistas [{d.affectedTracks.join(',')}]
                      </span>
                      <button
                        type="button"
                        onClick={() => onRemovePhysicalDefect(d.id)}
                        style={{ color: 'var(--case-danger)' }}
                        className="font-bold hover:underline cursor-pointer"
                      >
                        Quitar
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Cassette History */}
            <div className="case-panel p-3">
              <div className="text-xs font-display font-bold mb-2">
                Historial Físico del Cassette ({cassette.history.entries.length})
              </div>
              <div
                style={{ color: 'var(--case-ink-muted)' }}
                className="flex flex-col gap-1 max-h-36 overflow-y-auto text-[11px] font-mono"
              >
                {cassette.history.entries.slice(-12).reverse().map((h) => (
                  <div
                    key={h.id}
                    style={{ borderColor: 'var(--case-border-muted)' }}
                    className="py-1 border-b border-dashed last:border-b-0"
                  >
                    <span style={{ color: 'var(--case-accent)' }} className="font-bold">
                      [{h.kind.toUpperCase()}]
                    </span>{' '}
                    {h.description}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr
                  style={{
                    borderColor: 'var(--case-border)',
                    color: 'var(--case-ink-muted)',
                  }}
                  className="border-b-[1.5px] font-mono"
                >
                  <th className="py-2 pr-3">Parámetro</th>
                  <th className="py-2 pr-3">Valor en Motor</th>
                  <th className="py-2 pr-3">Estado (Spec 23)</th>
                  <th className="py-2">Referencia</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--case-border-muted)]">
                {auditRows.map((r) => (
                  <tr key={r.name}>
                    <td className="py-2 pr-3 font-semibold">{r.name}</td>
                    <td className="py-2 pr-3 font-mono tabular-nums">{r.val}</td>
                    <td className="py-2 pr-3 font-mono font-bold">
                      <span
                        style={{
                          color:
                            r.cert === 'VERIFIED'
                              ? 'var(--case-ok)'
                              : r.cert === 'MEASURED'
                              ? 'var(--case-accent)'
                              : r.cert === 'APPROXIMATION' || r.cert === 'PENDING'
                              ? 'var(--case-danger)'
                              : 'var(--case-ink-muted)',
                        }}
                      >
                        {r.cert}
                      </span>
                    </td>
                    <td style={{ color: 'var(--case-ink-muted)' }} className="py-2">
                      {r.src}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {statusMsg && (
          <p
            style={{ color: 'var(--case-ok)' }}
            className="case-panel mt-3 text-xs font-mono px-3 py-2 font-semibold"
          >
            {statusMsg}
          </p>
        )}
      </div>
    </div>
  );
};
