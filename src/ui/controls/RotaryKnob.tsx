import React, { useCallback, useRef, useState } from 'react';

export type KnobCapColor = 'silver' | 'blue' | 'red' | 'ivory' | 'amber' | 'dark';

interface RotaryKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  step?: number;
  capColor?: KnobCapColor;
  size?: 'xs' | 'sm' | 'md';
  centerDetent?: boolean;
  darkPanel?: boolean;
  disabled?: boolean;
  formatValue?: (val: number) => string;
  onChange: (value: number) => void;
}

const CAP_VAR_BG: Record<KnobCapColor, string> = {
  silver: 'var(--case-cap-silver)',
  blue: 'var(--case-cap-blue)',
  red: 'var(--case-cap-red)',
  ivory: 'var(--case-cap-ivory)',
  amber: 'var(--case-cap-amber)',
  dark: 'var(--case-cap-dark)',
};

const KNOB_TICKS_STANDARD = Array.from({ length: 11 }, (_, idx) => {
  const tickAngle = ((-135 + idx * 27 - 90) * Math.PI) / 180;
  const r1 = 22.5;
  const r2 = idx === 0 || idx === 10 ? 26.5 : 25;
  return {
    idx,
    x1: 30 + Math.cos(tickAngle) * r1,
    y1: 28 + Math.sin(tickAngle) * r1,
    x2: 30 + Math.cos(tickAngle) * r2,
    y2: 28 + Math.sin(tickAngle) * r2,
    strokeWidth: idx === 0 || idx === 10 ? 1.4 : 1,
  };
});

const KNOB_TICKS_DETENT = Array.from({ length: 11 }, (_, idx) => {
  const tickAngle = ((-135 + idx * 27 - 90) * Math.PI) / 180;
  const r1 = 22.5;
  const r2 = idx === 5 ? 27 : idx === 0 || idx === 10 ? 26.5 : 25;
  return {
    idx,
    x1: 30 + Math.cos(tickAngle) * r1,
    y1: 28 + Math.sin(tickAngle) * r1,
    x2: 30 + Math.cos(tickAngle) * r2,
    y2: 28 + Math.sin(tickAngle) * r2,
    strokeWidth: idx === 5 ? 1.7 : 1,
  };
});

export const RotaryKnob: React.FC<RotaryKnobProps> = React.memo(({
  label,
  value,
  min,
  max,
  defaultValue,
  step,
  capColor = 'silver',
  size = 'md',
  centerDetent = false,
  darkPanel = false,
  disabled = false,
  formatValue,
  onChange,
}) => {
  const [dragging, setDragging] = useState(false);
  const startYRef = useRef(0);
  const startValRef = useRef(value);

  const normalized = Math.max(0, Math.min(1, (value - min) / (max - min)));
  const angleDeg = -135 + normalized * 270;

  const clampAndStep = useCallback(
    (raw: number) => {
      let next = Math.max(min, Math.min(max, raw));
      if (centerDetent) {
        const mid = (min + max) / 2;
        if (Math.abs(next - mid) < (max - min) * 0.025) {
          next = mid;
        }
      }
      if (step) {
        next = Math.round(next / step) * step;
      }
      return Number(next.toFixed(4));
    },
    [min, max, step, centerDetent]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    startYRef.current = e.clientY;
    startValRef.current = value;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled) return;
    const dy = startYRef.current - e.clientY;
    const sensitivity = e.shiftKey ? 320 : 145;
    const delta = (dy / sensitivity) * (max - min);
    onChange(clampAndStep(startValRef.current + delta));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    setDragging(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    const dir = e.deltaY < 0 ? 1 : -1;
    const inc = (max - min) * (e.shiftKey ? 0.01 : 0.04);
    onChange(clampAndStep(value + dir * inc));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const inc = (max - min) * 0.04;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(clampAndStep(value + inc));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(clampAndStep(value - inc));
    }
  };

  const outerPx = size === 'xs' ? 22 : size === 'sm' ? 34 : 42;
  const capPx = size === 'xs' ? 14 : size === 'sm' ? 21 : 27;
  const displayVal = formatValue ? formatValue(value) : value.toFixed(1);
  const pointerIsLight = capColor === 'dark' || capColor === 'blue' || capColor === 'red';

  return (
    <div className={`relative flex flex-col items-center select-none group ${disabled ? 'opacity-45' : ''}`}>
      <div
        className="relative flex items-center justify-center"
        style={{ width: outerPx + (size === 'xs' ? 6 : 12), height: outerPx + (size === 'xs' ? 2 : 8) }}
      >
        <svg
          width={outerPx + (size === 'xs' ? 6 : 12)}
          height={outerPx + (size === 'xs' ? 2 : 8)}
          viewBox="0 0 60 54"
          className="pointer-events-none absolute inset-0"
          aria-hidden="true"
        >
          {(centerDetent ? KNOB_TICKS_DETENT : KNOB_TICKS_STANDARD).map((t) => (
            <line
              key={t.idx}
              x1={t.x1}
              y1={t.y1}
              x2={t.x2}
              y2={t.y2}
              stroke={darkPanel ? 'var(--case-ink-muted)' : 'var(--case-knob-tick)'}
              strokeWidth={t.strokeWidth}
              strokeLinecap="round"
            />
          ))}
        </svg>

        <div
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={value}
          aria-disabled={disabled}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
          onDoubleClick={() => {
            if (!disabled) onChange(defaultValue);
          }}
          title={`${label}: ${displayVal} (Doble clic para restablecer)`}
          style={{
            width: outerPx,
            height: outerPx,
            backgroundColor: 'var(--case-knob-ring)',
            borderColor: 'var(--case-knob-stroke)',
            boxShadow: '0 2px 4px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.14)',
          }}
          className={`relative flex items-center justify-center rounded-full border focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--case-accent)] ${
            disabled ? 'cursor-not-allowed' : 'cursor-ns-resize'
          }`}
        >
          <div
            style={{
              width: capPx,
              height: capPx,
              transform: `rotate(${angleDeg}deg)`,
              backgroundColor: CAP_VAR_BG[capColor],
              borderColor: 'rgba(0, 0, 0, 0.42)',
              boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.25)',
            }}
            className="relative rounded-full border"
          >
            <div
              style={{
                backgroundColor: pointerIsLight ? '#ffffff' : '#141414',
              }}
              className="absolute left-1/2 top-[2px] -translate-x-1/2 w-[2px] h-[7px] rounded-full"
            />
          </div>
        </div>

        <div
          style={{
            backgroundColor: 'var(--case-well)',
            color: 'var(--case-accent)',
            borderColor: 'var(--case-border)',
          }}
          className={`pointer-events-none absolute -top-6 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded-[2px] text-[10px] font-mono tabular-nums border whitespace-nowrap z-30 transition-opacity duration-100 ${
            dragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
        >
          {displayVal}
        </div>
      </div>

      <span
        style={{ color: darkPanel ? 'var(--case-ink)' : 'var(--case-face-ink)' }}
        className={`${size === 'xs' ? 'mt-0 text-[8px]' : 'mt-0.5 text-[9.5px]'} font-display font-bold tracking-[0.04em] uppercase leading-none whitespace-nowrap`}
      >
        {label}
      </span>
    </div>
  );
});
