import React, { useRef, useState } from 'react';

interface LinearFaderProps {
  label: string;
  value: number; // 0 to 1
  defaultValue?: number;
  variant?: 'channel' | 'master';
  compact?: boolean;
  onChange: (value: number) => void;
}

const SCALE_MARKS = [
  { pos: 1.0, text: '10', major: true },
  { pos: 0.85, text: '8', major: false },
  { pos: 0.7, text: '7', major: true, unity: true },
  { pos: 0.5, text: '5', major: true },
  { pos: 0.3, text: '3', major: false },
  { pos: 0.15, text: '1', major: false },
  { pos: 0.0, text: '0', major: true },
];

export const LinearFader: React.FC<LinearFaderProps> = React.memo(({
  label,
  value,
  defaultValue = 0,
  variant = 'channel',
  compact = false,
  onChange,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const updateFromClientY = (clientY: number) => {
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const usableHeight = rect.height;
    const raw = 1 - (clientY - rect.top) / usableHeight;
    const clamped = Math.max(0, Math.min(1, raw));
    const snapped = Math.abs(clamped - 0.7) < 0.018 ? 0.7 : clamped;
    onChange(Number(snapped.toFixed(3)));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    updateFromClientY(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    updateFromClientY(e.clientY);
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

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(Math.min(1, Number((value + 0.03).toFixed(3))));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(Math.max(0, Number((value - 0.03).toFixed(3))));
    }
  };

  const isMaster = variant === 'master';
  const dbText =
    value <= 0.01
      ? '-∞ dB'
      : `${(20 * Math.log10(Math.pow(value / 0.7, 1.8))).toFixed(1)} dB`;
  const primaryText = isMaster ? 'var(--case-ink)' : 'var(--case-face-ink)';
  const mutedText = isMaster ? 'var(--case-ink-muted)' : 'var(--case-face-ink-muted)';

  return (
    <div className="flex flex-col items-center select-none w-full">
      <div
        className={`relative flex items-center justify-center w-full ${
          compact ? 'h-[58px] px-0.5' : 'h-[148px] px-1'
        }`}
      >
        <div
          className={`relative w-full flex items-center justify-center ${
            compact ? 'h-[50px]' : 'h-[126px]'
          }`}
        >
          <div
            className="absolute left-1/2 -translate-x-1/2 w-10 pointer-events-none"
            style={{
              bottom: '64%',
              height: '12%',
              backgroundColor: 'var(--case-accent)',
              opacity: 0.16,
            }}
          />

          {SCALE_MARKS.map((m) => (
            <div
              key={m.text}
              className={`pointer-events-none absolute left-0 right-0 flex items-center justify-between ${
                compact ? 'px-0.5' : 'px-1'
              }`}
              style={{ bottom: `calc(${m.pos * 100}% - 5px)` }}
            >
              <div className="flex items-center gap-1">
                <span
                  style={{ color: m.unity ? 'var(--case-accent)' : mutedText }}
                  className={`text-[9px] font-mono tabular-nums leading-none ${
                    m.unity ? 'font-bold' : ''
                  }`}
                >
                  {m.text}
                </span>
                <span
                  style={{ backgroundColor: m.unity ? 'var(--case-accent)' : mutedText }}
                  className={`block h-[1px] ${m.major ? 'w-2.5' : 'w-1.5'}`}
                />
              </div>
              <span
                style={{ backgroundColor: m.unity ? 'var(--case-accent)' : mutedText }}
                className={`block h-[1px] ${m.major ? 'w-2.5' : 'w-1.5'}`}
              />
            </div>
          ))}

          <div
            ref={trackRef}
            role="slider"
            tabIndex={0}
            aria-label={label}
            aria-valuemin={0}
            aria-valuemax={10}
            aria-valuenow={Number((value * 10).toFixed(1))}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onKeyDown={handleKeyDown}
            onDoubleClick={() => onChange(defaultValue)}
            title={`${label}: ${(value * 10).toFixed(1)} (${dbText}) — Doble clic para restablecer`}
            className="relative w-10 h-full flex items-center justify-center cursor-ns-resize focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--case-accent)] rounded"
          >
            <div
              style={{
                backgroundColor: 'var(--case-fader-slot)',
                borderColor: 'var(--case-border)',
              }}
              className="w-[5px] h-full rounded-full border"
            />

            <div
              style={{
                bottom: `calc(${value * 100}% - ${compact ? 8 : 15}px)`,
                backgroundColor: isMaster ? 'var(--case-fader-cap-master)' : 'var(--case-fader-cap)',
                borderColor: 'rgba(0, 0, 0, 0.55)',
                boxShadow: '0 2px 5px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.35)',
              }}
              className={`absolute left-1/2 -translate-x-1/2 ${
                compact ? 'w-[22px] h-[16px]' : 'w-[30px] h-[30px]'
              } rounded-[3px] border flex items-center justify-center pointer-events-none`}
            >
              <div
                style={{
                  borderColor: 'rgba(0, 0, 0, 0.25)',
                }}
                className={`w-full ${compact ? 'h-[5px]' : 'h-[8px]'} border-y flex items-center justify-center`}
              >
                <div
                  style={{
                    backgroundColor: isMaster ? 'var(--case-accent-ink)' : '#141414',
                  }}
                  className="w-4 h-[2px]"
                />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className={`flex flex-col items-center ${compact ? 'mt-0' : 'mt-0.5'}`}>
        <span
          style={{ color: isMaster ? 'var(--case-accent)' : mutedText }}
          className={`${compact ? 'text-[8.5px]' : 'text-[10px]'} font-mono tabular-nums leading-none mb-0.5`}
        >
          {dbText}
        </span>
        <span
          style={{ color: primaryText }}
          className={`${compact ? 'text-[8.5px]' : 'text-[10px]'} font-display font-bold tracking-[0.08em] uppercase leading-none whitespace-nowrap`}
        >
          {label}
        </span>
      </div>
    </div>
  );
});
