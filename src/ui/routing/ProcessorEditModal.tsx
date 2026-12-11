import React, { useEffect } from 'react';
import {
  getDefaultParamsForRoute,
  getProcessorDescriptor,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { ProcessorRackSlotConfig } from '../../routing/UniversalRoutingTypes';

export interface ProcessorEditModalTarget {
  slotId: string;
  routeLabel: string;
  routeKind: 'insert' | 'parallel-fx';
}

interface ProcessorEditModalProps {
  open: boolean;
  slot: ProcessorRackSlotConfig | null;
  target: ProcessorEditModalTarget | null;
  onUpdateSlotParams: (
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ) => void;
  onClose: () => void;
}

function formatParamValue(
  rawVal: number,
  step: number,
  unit: string
): string {
  if (unit === '%') {
    return `${Math.round(rawVal * 100)}%`;
  }
  if (unit === 'Hz' && rawVal >= 1000) {
    return `${(rawVal / 1000).toFixed(2)} kHz`;
  }
  const decimals = Number.isInteger(step) ? 0 : step < 0.05 ? 2 : 1;
  return `${rawVal.toFixed(decimals)}${unit ? ` ${unit}` : ''}`;
}

export const ProcessorEditModal: React.FC<ProcessorEditModalProps> = React.memo(({
  open,
  slot,
  target,
  onUpdateSlotParams,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || !slot || !target) return null;

  const desc = getProcessorDescriptor(slot.processorType);
  const mixSpec = desc.params.find((p) => p.key === 'mix');
  const specificSpecs = desc.params.filter((p) => p.key !== 'mix');
  const mixVal = mixSpec ? (slot.params.mix ?? (target.routeKind === 'parallel-fx' ? 1 : mixSpec.defaultValue)) : 1;
  const wetPct = Math.round(mixVal * 100);
  const dryPct = Math.max(0, 100 - wetPct);

  return (
    <div
      style={{ backgroundColor: 'var(--case-modal-backdrop)' }}
      className="fixed inset-0 z-50 flex items-center justify-center p-3"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Editar efecto ${desc.name}`}
        data-testid="processor-edit-modal"
        style={{
          borderColor: 'var(--case-border)',
          backgroundColor: 'var(--case-shell)',
          color: 'var(--case-ink)',
        }}
        className="w-full max-w-[520px] rounded-[6px] border-[2px] shadow-2xl overflow-hidden flex flex-col"
      >
        {/* Modal Header */}
        <div
          style={{
            backgroundColor: 'var(--case-header-bg)',
            borderColor: 'var(--case-border)',
          }}
          className="px-3.5 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
        >
          <div className="min-w-0 flex flex-col gap-0.5">
            <span
              style={{ color: 'var(--case-accent)' }}
              className="text-[9.5px] font-mono font-bold tracking-wider uppercase truncate"
            >
              {target.routeLabel}
            </span>
            <h2 className="text-sm font-display font-bold leading-tight truncate">
              {desc.name}
            </h2>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="fx-editor-bypass-btn"
              aria-pressed={!slot.bypassed}
              onClick={() => onUpdateSlotParams(slot.id, {}, !slot.bypassed)}
              style={
                !slot.bypassed
                  ? {
                      backgroundColor: 'var(--case-ok)',
                      color: 'var(--case-ok-ink)',
                      borderColor: 'var(--case-border)',
                    }
                  : undefined
              }
              className={`${
                slot.bypassed ? 'case-drawn-btn' : 'border-[1.5px] rounded-[3px]'
              } px-2.5 py-1 text-[10.5px] font-mono font-bold cursor-pointer whitespace-nowrap`}
            >
              {slot.bypassed ? 'BYPASS (OFF)' : 'ACTIVO (ON)'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cerrar editor de efecto"
              className="case-drawn-btn px-2.5 py-1 text-[10.5px] font-mono font-bold cursor-pointer"
            >
              Cerrar
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-3.5 flex flex-col gap-3 max-h-[75vh] overflow-y-auto">
          <div
            style={{
              backgroundColor: 'var(--case-panel)',
              borderColor: 'var(--case-border-muted)',
              color: 'var(--case-ink-muted)',
            }}
            className="rounded-[4px] border px-2.5 py-1.5 text-[11px] font-mono leading-snug"
          >
            {desc.description}
          </div>

          {/* Dedicated WET / DRY Blend Section */}
          {mixSpec && (
            <div className="case-panel p-2.5 flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                <span className="font-display font-bold tracking-wider text-[10.5px]">
                  BALANCE WET / DRY
                </span>
                <span
                  style={{ color: 'var(--case-accent)' }}
                  className="font-bold tabular-nums"
                >
                  WET {wetPct}%
                  {target.routeKind === 'insert' ? ` · DRY ${dryPct}%` : ' (Bus paralelo sin señal seca)'}
                </span>
              </div>
              <input
                type="range"
                aria-label={`${desc.name} WET/DRY`}
                data-testid="fx-editor-wetdry-slider"
                min={mixSpec.min}
                max={mixSpec.max}
                step={mixSpec.step}
                value={mixVal}
                onChange={(e) =>
                  onUpdateSlotParams(slot.id, { mix: Number(e.target.value) })
                }
                className="case-range w-full h-2 cursor-pointer"
              />
            </div>
          )}

          {/* Specific Effect Controls */}
          {specificSpecs.length > 0 ? (
            <div className="case-panel p-2.5 flex flex-col gap-2">
              <span
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9.5px] font-display font-bold tracking-wider uppercase"
              >
                Controles Específicos del Efecto
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2.5">
                {specificSpecs.map((spec) => {
                  const rawVal = slot.params[spec.key] ?? spec.defaultValue;
                  const formatted = formatParamValue(rawVal, spec.step, spec.unit);
                  return (
                    <label key={spec.key} className="flex flex-col gap-1 min-w-0">
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                        <span style={{ color: 'var(--case-ink)' }} className="truncate font-semibold">
                          {spec.label}
                        </span>
                        <span
                          style={{ color: 'var(--case-accent)' }}
                          className="font-bold tabular-nums shrink-0"
                        >
                          {formatted}
                        </span>
                      </div>
                      <input
                        type="range"
                        aria-label={`${desc.name} ${spec.label}`}
                        min={spec.min}
                        max={spec.max}
                        step={spec.step}
                        value={rawVal}
                        onChange={(e) =>
                          onUpdateSlotParams(slot.id, {
                            [spec.key]: Number(e.target.value),
                          })
                        }
                        className="case-range w-full h-1.5 cursor-pointer"
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          ) : (
            <div
              style={{ color: 'var(--case-ink-muted)' }}
              className="case-panel p-2.5 text-[11px] font-mono"
            >
              Este procesador funciona en paso directo sin parámetros ajustables.
            </div>
          )}

          {/* Footer actions */}
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={() =>
                onUpdateSlotParams(
                  slot.id,
                  getDefaultParamsForRoute(slot.processorType, target.routeKind)
                )
              }
              className="case-drawn-btn px-2.5 py-1 text-[10px] font-mono font-semibold cursor-pointer"
            >
              Restablecer parámetros
            </button>
            <button
              type="button"
              onClick={onClose}
              className="case-drawn-btn-accent px-3 py-1 text-[10.5px] font-display font-bold cursor-pointer"
            >
              Listo
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
