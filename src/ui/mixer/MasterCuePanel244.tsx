import React, { useMemo } from 'react';
import {
  getProcessorDescriptor,
  getStereoMasterCatalog,
  UniversalProcessorDescriptor,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { MonitoringMode } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  ProcessorRackSlotConfig,
  UniversalReturnChannelConfig,
} from '../../routing/UniversalRoutingTypes';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';

interface MasterCuePanel244Props {
  monitoringMode: MonitoringMode;
  masterFader: number;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  hardwareConfig?: PortastudioHardwareConfig;
  masterFxA?: ProcessorRackSlotConfig | null;
  masterFxB?: ProcessorRackSlotConfig | null;
  masterFxAReturn?: UniversalReturnChannelConfig | null;
  masterFxBReturn?: UniversalReturnChannelConfig | null;
  onChangeMasterFxProcessor?: (
    busId: 'fx-bus-1' | 'fx-bus-2',
    processorType: UniversalProcessorType
  ) => void;
  onToggleMasterFxBypass?: (busId: 'fx-bus-1' | 'fx-bus-2') => void;
  onEditMasterFx?: (busId: 'fx-bus-1' | 'fx-bus-2') => void;
  onUpdateMasterFxReturn?: (
    retId: 'return-1' | 'return-2',
    patch: { volume?: number; mute?: boolean; pan?: number; solo?: boolean }
  ) => void;
  onChangeMonitoringMode: (mode: MonitoringMode) => void;
  onChangeMasterFader: (value: number) => void;
  onChangeAuxReturnGain: (value: number) => void;
  onToggleAuxLoopback: (enabled: boolean) => void;
  onChangePhonesLevel: (value: number) => void;
}

const MONITOR_MODES: Array<{ value: MonitoringMode; label: string }> = [
  { value: 'remix', label: 'REMIX' },
  { value: 'aux', label: 'AUX' },
];

const STEREO_CATEGORY_LABELS: Array<{
  key: UniversalProcessorDescriptor['category'];
  label: string;
}> = [
  { key: 'time', label: 'Reverb / Delay (Estéreo)' },
  { key: 'modulation', label: 'Modulación (Estéreo)' },
  { key: 'spatial', label: 'Imagen Espacial (Estéreo)' },
  { key: 'eq', label: 'Ecualización (Estéreo)' },
  { key: 'filter', label: 'Filtros (Estéreo)' },
  { key: 'dynamics', label: 'Dinámica (Estéreo)' },
  { key: 'saturation', label: 'Saturación / Color (Estéreo)' },
];

export const MasterCuePanel244: React.FC<MasterCuePanel244Props> = React.memo(({
  monitoringMode,
  masterFader,
  auxReturnGain,
  auxLoopback,
  phonesLevel,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  masterFxA = null,
  masterFxB = null,
  masterFxAReturn = null,
  masterFxBReturn = null,
  onChangeMasterFxProcessor,
  onToggleMasterFxBypass,
  onEditMasterFx,
  onUpdateMasterFxReturn,
  onChangeMonitoringMode,
  onChangeMasterFader,
  onChangeAuxReturnGain,
  onToggleAuxLoopback,
  onChangePhonesLevel,
}) => {
  const isMonoAux = hardwareConfig.busesAndInserts.auxFormat === 'mono';
  const hasAccessJacks = hardwareConfig.controls.hasDirectAccessJacks;

  const stereoGroups = useMemo(() => {
    const stereoCatalog = getStereoMasterCatalog();
    return STEREO_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: stereoCatalog.filter((p) => p.category === cat.key),
    })).filter((g) => g.items.length > 0);
  }, []);

  const masterFxRows: Array<{
    busId: 'fx-bus-1' | 'fx-bus-2';
    retId: 'return-1' | 'return-2';
    title: string;
    testKey: 'fxa' | 'fxb';
    slot: ProcessorRackSlotConfig | null;
    ret: UniversalReturnChannelConfig | null;
  }> = [
    { busId: 'fx-bus-1', retId: 'return-1', title: 'FX A (ESTÉREO)', testKey: 'fxa', slot: masterFxA, ret: masterFxAReturn },
    { busId: 'fx-bus-2', retId: 'return-2', title: 'FX B (ESTÉREO)', testKey: 'fxb', slot: masterFxB, ret: masterFxBReturn },
  ];

  return (
    <div
      style={{ borderColor: 'var(--case-border)' }}
      className="machine-bridge h-full rounded-[4px] border-[1.5px] px-2 py-1 flex flex-col justify-between gap-1"
    >
      <div className="grid grid-cols-1 sm:grid-cols-[1fr_78px] gap-1 items-stretch flex-1">
        {/* Left: MONITOR + AUX RTN + PHONES */}
        <div className="case-panel px-1.5 py-1 flex flex-col justify-between gap-1">
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span
              style={{ color: 'var(--case-ink-muted)' }}
              className="text-[8px] font-display font-bold tracking-wider whitespace-nowrap"
            >
              BUS MASTER MON
            </span>
            <div className="case-well flex items-center gap-0.5 p-[1.5px]">
              {MONITOR_MODES.map((m) => (
                <button
                  key={m.value}
                  type="button"
                  onClick={() => onChangeMonitoringMode(m.value)}
                  style={
                    monitoringMode === m.value
                      ? {
                          backgroundColor: 'var(--case-accent)',
                          color: 'var(--case-accent-ink)',
                        }
                      : { color: 'var(--case-well-muted)' }
                  }
                  className="px-1.5 py-0 text-[8.5px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap cursor-pointer"
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => onToggleAuxLoopback(!auxLoopback)}
              className={`${
                auxLoopback ? 'case-drawn-btn-accent' : 'case-drawn-btn'
              } px-1.5 py-0.5 text-[7.5px] font-mono font-semibold cursor-pointer text-left leading-tight`}
            >
              Loopback AUX: {auxLoopback ? 'ON' : 'OFF'}
            </button>

            <div className="flex items-center gap-1.5 shrink-0">
              <RotaryKnob
                label={isMonoAux ? 'AUX RCV' : 'AUX RTN'}
                value={auxReturnGain}
                min={0}
                max={1}
                defaultValue={0}
                step={0.02}
                capColor="dark"
                size="xs"
                darkPanel
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={onChangeAuxReturnGain}
              />
              <RotaryKnob
                label="PHONES"
                value={phonesLevel}
                min={0}
                max={1}
                defaultValue={0}
                step={0.02}
                capColor="silver"
                size="xs"
                darkPanel
                formatValue={(v) => `${Math.round(v * 100)}%`}
                onChange={onChangePhonesLevel}
              />
            </div>
          </div>
        </div>

        {/* Right: Master Fader */}
        <div className="case-panel px-1 py-0.5 flex flex-col items-center justify-center">
          <LinearFader
            label="MASTER L/R"
            value={masterFader}
            defaultValue={0.7}
            variant="master"
            compact
            onChange={onChangeMasterFader}
          />
        </div>
      </div>

      {/* Two Shared Stereo Master FX Processors (FX A & FX B) */}
      {(onChangeMasterFxProcessor || masterFxA || masterFxB) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
          {masterFxRows.map(({ busId, retId, title, testKey, slot, ret }) => {
            const isBypassed = !slot || slot.bypassed || slot.processorType === 'bypass';
            const selectedType = slot?.processorType ?? 'bypass';
            const desc = getProcessorDescriptor(selectedType);
            return (
              <div
                key={busId}
                className={`case-panel px-1.5 py-1 flex flex-col gap-1 transition-opacity ${
                  isBypassed ? 'opacity-75' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span
                    style={{ color: 'var(--case-ink)' }}
                    className="text-[7.5px] font-display font-bold tracking-wider whitespace-nowrap leading-none"
                  >
                    {title}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {onEditMasterFx && slot && slot.processorType !== 'bypass' && (
                      <button
                        type="button"
                        data-testid={`master-${testKey}-edit-btn`}
                        onClick={() => onEditMasterFx(busId)}
                        title={`Editar ${desc.name} (${title}) y WET/DRY`}
                        className="case-drawn-btn px-1.5 py-0 text-[7px] font-mono font-bold cursor-pointer leading-tight"
                      >
                        Editar
                      </button>
                    )}
                    {onToggleMasterFxBypass && slot && slot.processorType !== 'bypass' && (
                      <button
                        type="button"
                        data-testid={`master-${testKey}-bypass-btn`}
                        aria-pressed={!isBypassed}
                        onClick={() => onToggleMasterFxBypass(busId)}
                        style={
                          !isBypassed
                            ? {
                                backgroundColor: 'var(--case-ok)',
                                color: 'var(--case-ok-ink)',
                                borderColor: 'var(--case-border)',
                              }
                            : undefined
                        }
                        className={`${
                          isBypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                        } px-1.5 py-0 text-[7px] font-mono font-bold cursor-pointer leading-tight`}
                      >
                        {isBypassed ? 'BYP' : 'ON'}
                      </button>
                    )}
                  </div>
                </div>

                <select
                  aria-label={`Efecto estéreo Master ${testKey === 'fxa' ? 'FX A' : 'FX B'}`}
                  data-testid={`master-${testKey}-select`}
                  value={selectedType}
                  onChange={(e) =>
                    onChangeMasterFxProcessor?.(
                      busId,
                      e.target.value as UniversalProcessorType
                    )
                  }
                  className="case-select w-full px-1 py-0 text-[8px] font-mono cursor-pointer leading-tight"
                >
                  <option value="bypass">Sin efecto (Bypass)</option>
                  {stereoGroups.map((group) => (
                    <optgroup key={group.key} label={group.label}>
                      {group.items.map((item) => (
                        <option key={item.type} value={item.type}>
                          {item.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>

                {ret && onUpdateMasterFxReturn && (
                  <div className="flex items-center gap-1.5 pt-0.5 text-[7.5px] font-mono">
                    <span
                      style={{ color: 'var(--case-ink-muted)' }}
                      className="shrink-0 leading-none"
                    >
                      RTN
                    </span>
                    <input
                      type="range"
                      aria-label={`Retorno estéreo Master ${testKey === 'fxa' ? 'FX A' : 'FX B'}`}
                      data-testid={`master-${testKey}-return-slider`}
                      min={0}
                      max={1.4}
                      step={0.02}
                      value={ret.volume}
                      onChange={(e) =>
                        onUpdateMasterFxReturn(retId, { volume: Number(e.target.value) })
                      }
                      className="case-range flex-1 min-w-0 h-1 cursor-pointer"
                    />
                    <span
                      style={{ color: 'var(--case-accent)' }}
                      className="tabular-nums font-bold w-7 text-right shrink-0 leading-none"
                    >
                      {Math.round(ret.volume * 100)}%
                    </span>
                    <button
                      type="button"
                      data-testid={`master-${testKey}-return-mute`}
                      aria-pressed={ret.mute}
                      onClick={() => onUpdateMasterFxReturn(retId, { mute: !ret.mute })}
                      style={
                        ret.mute
                          ? {
                              backgroundColor: 'var(--case-danger)',
                              color: 'var(--case-danger-ink)',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className={`${
                        ret.mute ? 'border rounded-[2px]' : 'case-drawn-btn'
                      } px-1 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                    >
                      M
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Physical Rear/Top Panel Connections Summary */}
      <div
        style={{
          borderColor: 'var(--case-border-muted)',
          color: 'var(--case-ink-muted)',
        }}
        className="pt-0.5 border-t flex flex-wrap items-center justify-between gap-x-1 gap-y-0 text-[7.5px] font-mono leading-tight"
      >
        <span>MIC/LINE 1–4</span>
        <span>·</span>
        <span>{hasAccessJacks ? 'ACCESS 1–4' : 'DOLBY B'}</span>
        <span>·</span>
        <span>{isMonoAux ? 'AUX MONO' : 'AUX L-R'}</span>
        <span>·</span>
        <span>LINE OUT L/R</span>
        {hardwareConfig.identity.machineId === 'tascam-244' && (
          <>
            <span>·</span>
            <span>PEDAL</span>
          </>
        )}
      </div>
    </div>
  );
});
