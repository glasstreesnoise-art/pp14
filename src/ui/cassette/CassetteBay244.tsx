import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CassetteState } from '../../cassette/Cassette';
import {
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  TrackSignalActivityTuple,
} from '../../cassette/TapeActivity';
import { ReelGeometry } from '../../cassette/TapePosition';
import { TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import type { EngineLiveTelemetry } from '../../engine/AudioEngine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { LoopRangeState, TransportSnapshot } from '../../session/Session';
import { TrackState } from '../../session/Track';
import { RotaryKnob } from '../controls/RotaryKnob';

interface CassetteBay244Props {
  cassette: CassetteState;
  transport: TransportSnapshot;
  reelGeometry: ReelGeometry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  tracks: readonly TrackState[];
  signalActivity?: TrackSignalActivityTuple;
  loop?: LoopRangeState;
  loopError?: string | null;
  hardwareConfig?: PortastudioHardwareConfig;
  onResetCounter: () => void;
  onZeroReturn: () => void;
  onChangePitch: (pitchFraction: number) => void;
  onChangeFormulation: (formulationId: 'tdk-sa' | 'maxell-udxl-ii') => void;
  onSeekMeters: (targetMeters: number) => void;
  onSetLoopIn?: (meters: number | null) => void;
  onSetLoopOut?: (meters: number | null) => void;
  onClearLoop?: () => void;
}

const HUB_TEETH_DEGREES = [0, 60, 120, 180, 240, 300] as const;

function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const CassetteBay244: React.FC<CassetteBay244Props> = React.memo(({
  cassette,
  transport,
  reelGeometry,
  subscribeLiveTelemetry,
  tracks,
  signalActivity = EMPTY_TRACK_SIGNAL_ACTIVITY,
  loop = { enabled: false, inMeters: null, outMeters: null },
  loopError = null,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onResetCounter,
  onZeroReturn,
  onChangePitch,
  onChangeFormulation,
  onSeekMeters,
  onSetLoopIn,
  onSetLoopOut,
  onClearLoop,
}) => {
  const leftSpoolRef = useRef<SVGGElement>(null);
  const rightSpoolRef = useRef<SVGGElement>(null);
  const timelineTrackRef = useRef<HTMLDivElement>(null);
  const draggingPointerIdRef = useRef<number | null>(null);
  const draggingLoopHandleRef = useRef<'in' | 'out' | null>(null);
  const lastDragSeekTimeRef = useRef<number>(0);
  const angleLRef = useRef(0);
  const angleRRef = useRef(0);

  const [liveMotion, setLiveMotion] = useState<{
    transport: TransportSnapshot;
    reelGeometry: ReelGeometry;
  }>(() => ({ transport, reelGeometry }));

  const maxRecordedMeters = useMemo(() => {
    let maxEnd = 0;
    for (const segs of signalActivity) {
      for (const seg of segs) {
        if (seg.endMeters > maxEnd) maxEnd = seg.endMeters;
      }
    }
    for (const tr of tracks) {
      for (const reg of tr.recordings) {
        if (reg.endPosition > maxEnd) maxEnd = reg.endPosition;
      }
    }
    return maxEnd;
  }, [signalActivity, tracks]);

  const [timelineRangeMode, setTimelineRangeMode] = useState<'recording' | 'tape'>(() =>
    maxRecordedMeters > 0 ? 'recording' : 'tape'
  );
  const [scrubMeters, setScrubMeters] = useState<number | null>(null);

  useEffect(() => {
    setLiveMotion({ transport, reelGeometry });
  }, [transport, reelGeometry]);

  useEffect(() => {
    if (!subscribeLiveTelemetry) return;
    return subscribeLiveTelemetry((live) => {
      setLiveMotion({
        transport: live.transport,
        reelGeometry: live.reelGeometry,
      });
    });
  }, [subscribeLiveTelemetry]);

  const activeTransport = liveMotion.transport;
  const activeReelGeometry = liveMotion.reelGeometry;
  const velL = activeReelGeometry.supplyAngularVelocityRadPerSec;
  const velR = activeReelGeometry.takeUpAngularVelocityRadPerSec;
  const isSpinning = Math.abs(velL) > 1e-4 || Math.abs(velR) > 1e-4;
  const velocitiesRef = useRef({ velL, velR });
  velocitiesRef.current.velL = velL;
  velocitiesRef.current.velR = velR;

  // Rotate left and right spools smoothly ONLY while tape transport is physically moving
  useEffect(() => {
    if (!isSpinning) return;
    let rafId = 0;
    let lastTs = performance.now();
    const radToDeg = 180 / Math.PI;

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - lastTs) / 1000);
      lastTs = now;
      const { velL: vL, velR: vR } = velocitiesRef.current;

      angleLRef.current = (angleLRef.current - vL * dt * radToDeg) % 360;
      angleRRef.current = (angleRRef.current - vR * dt * radToDeg) % 360;

      if (leftSpoolRef.current) {
        leftSpoolRef.current.setAttribute('transform', `rotate(${angleLRef.current.toFixed(1)} 72 64)`);
      }
      if (rightSpoolRef.current) {
        rightSpoolRef.current.setAttribute('transform', `rotate(${angleRRef.current.toFixed(1)} 208 64)`);
      }

      if (Math.abs(vL) > 1e-4 || Math.abs(vR) > 1e-4) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isSpinning]);

  const nominalSpeedIps = hardwareConfig.tapeSpeed.nominalSpeedIps;
  const nominalSpeedMetersPerSec = hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec;
  const speedLabel = Math.abs(nominalSpeedIps - 1.875) < 0.05 ? '1⅞ ips' : '3¾ ips';
  const pitchPctLimit = Math.round(hardwareConfig.transport.pitchRangeFraction.value * 100);

  const displayedMeters = scrubMeters !== null ? scrubMeters : activeTransport.positionMeters;
  const relMeters = displayedMeters - activeTransport.zeroReferenceMeters;
  const rawCounts = Math.round((relMeters / Math.max(0.001, nominalSpeedMetersPerSec)) * 2.5);
  const absCounts = Math.abs(rawCounts) % 1000;
  const counterText = `${rawCounts < 0 ? '-' : ''}${String(absCounts).padStart(3, '0')}`;

  const totalTapeMeters = Math.max(1, cassette.totalLengthMeters);
  const effectiveSpanMeters = useMemo(() => {
    if (timelineRangeMode === 'tape' || maxRecordedMeters <= 0) {
      return totalTapeMeters;
    }
    const minWindowMeters = nominalSpeedMetersPerSec * 15;
    return Math.min(
      totalTapeMeters,
      Math.max(maxRecordedMeters * 1.15, activeTransport.positionMeters * 1.05, minWindowMeters)
    );
  }, [timelineRangeMode, maxRecordedMeters, totalTapeMeters, nominalSpeedMetersPerSec, activeTransport.positionMeters]);

  const tapeProgressPct = Math.max(0, Math.min(100, (displayedMeters / totalTapeMeters) * 100));
  const timelinePlayheadPct = Math.max(0, Math.min(100, (displayedMeters / Math.max(0.01, effectiveSpanMeters)) * 100));
  const zeroRefPct = Math.max(0, Math.min(100, (activeTransport.zeroReferenceMeters / Math.max(0.01, effectiveSpanMeters)) * 100));

  const elapsedSeconds = displayedMeters / Math.max(0.001, nominalSpeedMetersPerSec);
  const spanSeconds = effectiveSpanMeters / Math.max(0.001, nominalSpeedMetersPerSec);

  const clientXToMeters = useCallback(
    (clientX: number): number => {
      const el = timelineTrackRef.current;
      if (!el) return displayedMeters;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return displayedMeters;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return Math.max(0, Math.min(totalTapeMeters, ratio * effectiveSpanMeters));
    },
    [displayedMeters, effectiveSpanMeters, totalTapeMeters]
  );

  const handleTimelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    draggingPointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const targetMeters = clientXToMeters(e.clientX);
    setScrubMeters(targetMeters);
    lastDragSeekTimeRef.current = performance.now();
    onSeekMeters(targetMeters);
  };

  const handleTimelinePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    const targetMeters = clientXToMeters(e.clientX);
    setScrubMeters(targetMeters);
    const now = performance.now();
    if (now - lastDragSeekTimeRef.current >= 32) {
      lastDragSeekTimeRef.current = now;
      onSeekMeters(targetMeters);
    }
  };

  const handleTimelinePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    if (draggingPointerIdRef.current !== e.pointerId) return;
    draggingPointerIdRef.current = null;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const finalMeters = clientXToMeters(e.clientX);
    setScrubMeters(null);
    onSeekMeters(finalMeters);
  };

  const loopInPct =
    loop.inMeters !== null
      ? Math.max(0, Math.min(100, (loop.inMeters / Math.max(0.01, effectiveSpanMeters)) * 100))
      : null;
  const loopOutPct =
    loop.outMeters !== null
      ? Math.max(0, Math.min(100, (loop.outMeters / Math.max(0.01, effectiveSpanMeters)) * 100))
      : null;
  const hasValidLoopRange =
    loop.inMeters !== null && loop.outMeters !== null && loop.outMeters > loop.inMeters;
  const loopStepMeters = 0.5 * Math.max(0.001, nominalSpeedMetersPerSec);

  const handleLoopHandlePointerDown =
    (kind: 'in' | 'out') => (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      draggingLoopHandleRef.current = kind;
      e.currentTarget.setPointerCapture?.(e.pointerId);
    };

  const handleLoopHandlePointerMove =
    (kind: 'in' | 'out') => (e: React.PointerEvent<HTMLDivElement>) => {
      if (draggingLoopHandleRef.current !== kind) return;
      e.stopPropagation();
      const rawMeters = Math.min(maxRecordedMeters > 0 ? maxRecordedMeters : totalTapeMeters, clientXToMeters(e.clientX));
      if (kind === 'in') {
        const clamped =
          loop.outMeters !== null ? Math.min(rawMeters, Math.max(0, loop.outMeters - 0.005)) : rawMeters;
        onSetLoopIn?.(Math.max(0, clamped));
      } else {
        const clamped =
          loop.inMeters !== null ? Math.max(rawMeters, loop.inMeters + 0.005) : rawMeters;
        onSetLoopOut?.(clamped);
      }
    };

  const handleLoopHandlePointerEnd =
    (kind: 'in' | 'out') => (e: React.PointerEvent<HTMLDivElement>) => {
      if (draggingLoopHandleRef.current !== kind) return;
      e.stopPropagation();
      draggingLoopHandleRef.current = null;
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    };

  const handleTimelineKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const stepSeconds = e.shiftKey ? 5 : 1;
    const stepMeters = stepSeconds * nominalSpeedMetersPerSec;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      onSeekMeters(Math.min(effectiveSpanMeters, activeTransport.positionMeters + stepMeters));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onSeekMeters(Math.max(0, activeTransport.positionMeters - stepMeters));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onSeekMeters(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onSeekMeters(effectiveSpanMeters);
    }
  };

  const mapPackR = (rMeters: number) => 19 + Math.max(0, Math.min(1, (rMeters - 0.011) / 0.014)) * 19;
  const supplyPackPx = mapPackR(activeReelGeometry.supplyRadiusMeters);
  const takeUpPackPx = mapPackR(activeReelGeometry.takeUpRadiusMeters);

  const formId: TapeFormulationId = cassette.formulationId;

  return (
    <div
      style={{ borderColor: 'var(--case-border)' }}
      className="machine-bridge rounded-[4px] border-[1.5px] px-2 py-0.5 flex flex-col gap-0.5"
    >
      {/* Top Row: Hand-drawn Cassette Well + Counter / Controls / Pitch */}
      <div className="grid grid-cols-1 sm:grid-cols-[120px_1fr] gap-1.5 items-stretch">
        {/* Cassette Well */}
        <div className="case-well hardware-well px-1.5 py-0.5 flex flex-col justify-between gap-0.5">
          <div
            style={{ color: 'var(--case-well-muted)' }}
            className="flex items-center justify-between gap-1 text-[8px] font-mono"
          >
            <span style={{ color: 'var(--case-well-ink)' }} className="font-semibold truncate">
              {cassette.shellState.label}
            </span>
            <span className="whitespace-nowrap shrink-0">
              {cassette.lengthCode}
            </span>
          </div>

          <div className="flex items-center justify-center">
            <svg
              viewBox="0 0 280 128"
              className="w-full max-w-[82px] h-auto"
              aria-label={`Cassette ${hardwareConfig.identity.shortName}`}
            >
              <rect
                x="8"
                y="8"
                width="264"
                height="112"
                rx="6"
                fill="var(--case-cassette-shell)"
                stroke="var(--case-border)"
                strokeWidth="2.2"
              />
              <rect
                x="22"
                y="18"
                width="236"
                height="68"
                rx="3"
                fill="var(--case-cassette-label)"
                stroke="var(--case-border)"
                strokeWidth="1.2"
              />
              <rect
                x="22"
                y="18"
                width="236"
                height="14"
                rx="2"
                fill={formId === 'tdk-sa' ? 'var(--case-cap-blue)' : 'var(--case-danger)'}
              />
              <text
                x="30"
                y="28"
                fontSize="8"
                fontWeight="700"
                fontFamily="Chakra Petch, sans-serif"
                fill="#ffffff"
              >
                {formId === 'tdk-sa' ? 'TDK SA HIGH BIAS 70µs' : 'MAXELL UDXL-II EPITAXIAL'}
              </text>
              <text
                x="250"
                y="28"
                textAnchor="end"
                fontSize="8"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
                fill="#ffffff"
              >
                {cassette.lengthCode}
              </text>

              <rect
                x="44"
                y="38"
                width="192"
                height="44"
                rx="4"
                fill="var(--case-well)"
                stroke="var(--case-border)"
                strokeWidth="1.4"
              />
              <circle cx="72" cy="64" r={supplyPackPx} fill="#1f1714" stroke="var(--case-border-muted)" strokeWidth="1" />
              <circle cx="208" cy="64" r={takeUpPackPx} fill="#1f1714" stroke="var(--case-border-muted)" strokeWidth="1" />

              <g ref={leftSpoolRef} transform="rotate(0 72 64)">
                <circle cx="72" cy="64" r="14" fill="var(--case-cassette-label)" stroke="var(--case-border)" strokeWidth="1.6" />
                <circle cx="72" cy="64" r="7" fill="var(--case-well)" />
                {HUB_TEETH_DEGREES.map((deg) => (
                  <rect
                    key={deg}
                    x="70.5"
                    y="51"
                    width="3"
                    height="5"
                    fill="var(--case-border)"
                    transform={`rotate(${deg} 72 64)`}
                  />
                ))}
              </g>

              <g ref={rightSpoolRef} transform="rotate(0 208 64)">
                <circle cx="208" cy="64" r="14" fill="var(--case-cassette-label)" stroke="var(--case-border)" strokeWidth="1.6" />
                <circle cx="208" cy="64" r="7" fill="var(--case-well)" />
                {HUB_TEETH_DEGREES.map((deg) => (
                  <rect
                    key={deg}
                    x="206.5"
                    y="51"
                    width="3"
                    height="5"
                    fill="var(--case-border)"
                    transform={`rotate(${deg} 208 64)`}
                  />
                ))}
              </g>

              <rect x="96" y="54" width="88" height="20" rx="2" fill="var(--case-well)" stroke="var(--case-border)" strokeWidth="1.2" />
              <line x1="100" y1="64" x2="180" y2="64" stroke="var(--case-well-muted)" strokeWidth="2" />
              <line
                x1="100"
                y1="64"
                x2={100 + tapeProgressPct * 0.8}
                y2="64"
                stroke="var(--case-accent)"
                strokeWidth="2.5"
              />

              <path
                d="M 46 120 L 58 94 L 222 94 L 234 120 Z"
                fill="var(--case-cassette-shell)"
                stroke="var(--case-border)"
                strokeWidth="1.4"
              />
              <circle cx="70" cy="108" r="4" fill="var(--case-well)" />
              <circle cx="210" cy="108" r="4" fill="var(--case-well)" />
              <circle cx="140" cy="107" r="3" fill="var(--case-accent-2)" />
            </svg>
          </div>
        </div>

        {/* Right: Counter + Formulation on Left, Pitch + Speed on Right */}
        <div className="case-panel grid grid-cols-[1fr_auto] gap-2 items-center px-2 py-1">
          <div className="flex flex-col justify-between gap-1 min-w-0">
            {/* Row 1: Mechanical Counter + Reset / Zero Return */}
            <div className="flex flex-wrap items-center gap-1.5">
              <div
                aria-label="Contador de cinta"
                className="case-well hardware-well px-2 py-0.5 flex items-baseline gap-1.5"
              >
                <span
                  style={{ color: 'var(--case-accent)' }}
                  className="font-mono tabular-nums text-sm font-bold tracking-[0.12em] leading-none"
                >
                  {counterText}
                </span>
                <span
                  style={{ color: 'var(--case-well-muted)' }}
                  className="font-mono tabular-nums text-[9.5px] leading-none"
                >
                  {formatMmSs(elapsedSeconds)}
                </span>
              </div>
              <button
                type="button"
                onClick={onResetCounter}
                className="case-drawn-btn px-1.5 py-0.5 text-[8.5px] font-mono font-bold cursor-pointer whitespace-nowrap"
              >
                000 RESET
              </button>
              {hardwareConfig.controls.hasZeroReturn && (
                <button
                  type="button"
                  onClick={onZeroReturn}
                  className={`${
                    activeTransport.state === 'ZERO_RETURN' ? 'case-drawn-btn-accent' : 'case-drawn-btn'
                  } px-1.5 py-0.5 text-[8.5px] font-display font-bold tracking-wider cursor-pointer whitespace-nowrap`}
                >
                  ZERO RET
                </button>
              )}
            </div>

            {/* Row 2: Formulation CrO2 + Speed readout */}
            <div
              style={{ borderColor: 'var(--case-border-muted)' }}
              className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t"
            >
              <div className="flex items-center gap-1">
                <span
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="text-[8px] font-display font-bold tracking-wider whitespace-nowrap"
                >
                  CrO₂
                </span>
                <button
                  type="button"
                  onClick={() => onChangeFormulation('tdk-sa')}
                  style={
                    formId === 'tdk-sa'
                      ? {
                          backgroundColor: 'var(--case-cap-blue)',
                          color: '#ffffff',
                          borderColor: 'var(--case-border)',
                        }
                      : undefined
                  }
                  className={`${
                    formId === 'tdk-sa' ? 'border-[1.5px] rounded-[3px]' : 'case-drawn-btn'
                  } px-1.5 py-0.25 text-[8.5px] font-mono font-bold transition-colors cursor-pointer whitespace-nowrap`}
                >
                  TDK SA
                </button>
                <button
                  type="button"
                  onClick={() => onChangeFormulation('maxell-udxl-ii')}
                  style={
                    formId === 'maxell-udxl-ii'
                      ? {
                          backgroundColor: 'var(--case-danger)',
                          color: 'var(--case-danger-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : undefined
                  }
                  className={`${
                    formId === 'maxell-udxl-ii' ? 'border-[1.5px] rounded-[3px]' : 'case-drawn-btn'
                  } px-1.5 py-0.25 text-[8.5px] font-mono font-bold transition-colors cursor-pointer whitespace-nowrap`}
                >
                  UDXL-II
                </button>
              </div>

              <div
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[8.5px] font-mono tabular-nums whitespace-nowrap"
              >
                <span>{speedLabel}</span>
                <span className="mx-1">·</span>
                <span
                  style={{
                    color: activeTransport.pitchFraction === 0 ? 'var(--case-ink-muted)' : 'var(--case-accent)',
                  }}
                  className="font-semibold"
                >
                  {(nominalSpeedIps * (1 + activeTransport.pitchFraction)).toFixed(2)} ips
                </span>
              </div>
            </div>
          </div>

          {/* Right compact Pitch Knob */}
          <div
            style={{ borderColor: 'var(--case-border-muted)' }}
            className="pl-2 border-l flex items-center justify-center shrink-0"
          >
            <RotaryKnob
              label={`PITCH ±${pitchPctLimit}%`}
              value={activeTransport.pitchFraction * 100}
              min={-pitchPctLimit}
              max={pitchPctLimit}
              defaultValue={0}
              step={0.5}
              capColor="amber"
              size="xs"
              centerDetent
              darkPanel
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`}
              onChange={(pct) => onChangePitch(pct / 100)}
            />
          </div>
        </div>
      </div>

      {/* Interactive Horizontal Timeline Bar */}
      <div className="case-panel px-2 py-0.5 flex flex-col gap-0.5">
        <div
          style={{ color: 'var(--case-ink-muted)' }}
          className="flex flex-wrap items-center justify-between gap-2 text-[9px] font-mono tabular-nums"
        >
          <div className="flex items-center gap-2">
            <span
              style={{ color: 'var(--case-ink)' }}
              className="font-display font-bold tracking-wider"
            >
              LÍNEA DE TIEMPO
            </span>
            <span style={{ color: 'var(--case-accent)' }} className="font-bold">
              {formatMmSs(elapsedSeconds)} / {formatMmSs(spanSeconds)}
            </span>
            <span>
              ({displayedMeters.toFixed(2)} m / {effectiveSpanMeters.toFixed(1)} m)
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="hidden sm:inline">
              CABEZAL:{' '}
              {activeTransport.headEngagement > 0.9
                ? 'ACOPLADO'
                : activeTransport.headEngagement > 0.3
                ? 'PAUSA'
                : 'RETIRADO'}
            </span>
            <div className="case-well flex items-center p-0.5">
              <button
                type="button"
                disabled={maxRecordedMeters <= 0}
                onClick={() => setTimelineRangeMode('recording')}
                style={
                  timelineRangeMode === 'recording' && maxRecordedMeters > 0
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                      }
                    : {
                        color: maxRecordedMeters <= 0 ? 'var(--case-btn-disabled-ink)' : 'var(--case-well-muted)',
                      }
                }
                className={`px-1.5 py-0.25 text-[8.5px] font-mono font-semibold rounded-[1px] transition-colors whitespace-nowrap ${
                  maxRecordedMeters <= 0 ? 'cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                Grabación
              </button>
              <button
                type="button"
                onClick={() => setTimelineRangeMode('tape')}
                style={
                  timelineRangeMode === 'tape' || maxRecordedMeters <= 0
                    ? {
                        backgroundColor: 'var(--case-accent)',
                        color: 'var(--case-accent-ink)',
                      }
                    : { color: 'var(--case-well-muted)' }
                }
                className="px-1.5 py-0.25 text-[8.5px] font-mono font-semibold rounded-[1px] transition-colors whitespace-nowrap cursor-pointer"
              >
                Cinta ({cassette.lengthCode})
              </button>
            </div>
          </div>
        </div>

        {/* Compact Loop IN / OUT Bar */}
        {(onSetLoopIn || onSetLoopOut) && (
          <div
            style={{ color: 'var(--case-ink-muted)', borderColor: 'var(--case-border-muted)' }}
            className="flex flex-wrap items-center justify-between gap-1 pt-0.5 border-t text-[8px] font-mono tabular-nums"
          >
            <div className="flex flex-wrap items-center gap-1">
              <span
                style={
                  loop.enabled
                    ? { backgroundColor: 'var(--case-ok)', color: 'var(--case-ok-ink)' }
                    : undefined
                }
                className={`px-1 py-0 rounded-[2px] font-bold tracking-wider ${
                  loop.enabled ? '' : 'opacity-75'
                }`}
              >
                {loop.enabled ? 'LOOP ON' : 'BUCLE'}
              </span>

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  data-testid="timeline-set-in-btn"
                  disabled={maxRecordedMeters <= 0}
                  onClick={() => onSetLoopIn?.(displayedMeters)}
                  title="Fijar punto IN del bucle en la posición actual"
                  className={`px-1 py-0 rounded-[2px] font-bold whitespace-nowrap ${
                    maxRecordedMeters <= 0
                      ? 'opacity-45 cursor-not-allowed case-drawn-btn'
                      : 'case-drawn-btn cursor-pointer'
                  }`}
                >
                  IN {loop.inMeters !== null ? formatMmSs(loop.inMeters / Math.max(0.001, nominalSpeedMetersPerSec)) : '--:--'}
                </button>
                {loop.inMeters !== null && (
                  <>
                    <button
                      type="button"
                      aria-label="Retrasar punto IN"
                      onClick={() => onSetLoopIn?.(Math.max(0, loop.inMeters! - loopStepMeters))}
                      className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                    >
                      ◀
                    </button>
                    <button
                      type="button"
                      aria-label="Adelantar punto IN"
                      onClick={() => onSetLoopIn?.(loop.inMeters! + loopStepMeters)}
                      className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                    >
                      ▶
                    </button>
                  </>
                )}
              </div>

              <div className="flex items-center gap-0.5">
                <button
                  type="button"
                  data-testid="timeline-set-out-btn"
                  disabled={maxRecordedMeters <= 0}
                  onClick={() => onSetLoopOut?.(displayedMeters)}
                  title="Fijar punto OUT del bucle en la posición actual"
                  className={`px-1 py-0 rounded-[2px] font-bold whitespace-nowrap ${
                    maxRecordedMeters <= 0
                      ? 'opacity-45 cursor-not-allowed case-drawn-btn'
                      : 'case-drawn-btn cursor-pointer'
                  }`}
                >
                  OUT {loop.outMeters !== null ? formatMmSs(loop.outMeters / Math.max(0.001, nominalSpeedMetersPerSec)) : '--:--'}
                </button>
                {loop.outMeters !== null && (
                  <>
                    <button
                      type="button"
                      aria-label="Retrasar punto OUT"
                      onClick={() => onSetLoopOut?.(Math.max(0, loop.outMeters! - loopStepMeters))}
                      className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                    >
                      ◀
                    </button>
                    <button
                      type="button"
                      aria-label="Adelantar punto OUT"
                      onClick={() => onSetLoopOut?.(loop.outMeters! + loopStepMeters)}
                      className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                    >
                      ▶
                    </button>
                  </>
                )}
              </div>

              {(loop.inMeters !== null || loop.outMeters !== null) && onClearLoop && (
                <button
                  type="button"
                  data-testid="timeline-clear-loop-btn"
                  onClick={onClearLoop}
                  title="Limpiar puntos IN y OUT"
                  className="case-drawn-btn px-1 py-0 rounded-[2px] cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            {hasValidLoopRange && (
              <span style={{ color: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)' }} className="font-semibold whitespace-nowrap">
                {((loop.outMeters! - loop.inMeters!) / Math.max(0.001, nominalSpeedMetersPerSec)).toFixed(1)}s
              </span>
            )}
          </div>
        )}

        {/* Interactive Track Scrubber */}
        <div
          ref={timelineTrackRef}
          role="slider"
          tabIndex={0}
          aria-label="Línea de tiempo navegable de la cinta"
          aria-valuemin={0}
          aria-valuemax={Number(effectiveSpanMeters.toFixed(2))}
          aria-valuenow={Number(displayedMeters.toFixed(2))}
          aria-valuetext={`${formatMmSs(elapsedSeconds)} · Contador ${counterText}`}
          onPointerDown={handleTimelinePointerDown}
          onPointerMove={handleTimelinePointerMove}
          onPointerUp={handleTimelinePointerEnd}
          onPointerCancel={handleTimelinePointerEnd}
          onKeyDown={handleTimelineKeyDown}
          title="Haz clic o arrastra para navegar por la cinta"
          style={{
            backgroundColor: 'var(--case-well)',
            borderColor: 'var(--case-border)',
          }}
          className="relative flex flex-col gap-[2px] p-0.5 rounded-[3px] border-[1.5px] cursor-ew-resize select-none touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--case-accent)]"
        >
          <div style={{ backgroundColor: 'var(--case-border-muted)' }} className="pointer-events-none absolute inset-y-0 left-1/4 w-px opacity-50" />
          <div style={{ backgroundColor: 'var(--case-border-muted)' }} className="pointer-events-none absolute inset-y-0 left-1/2 w-px opacity-50" />
          <div style={{ backgroundColor: 'var(--case-border-muted)' }} className="pointer-events-none absolute inset-y-0 left-3/4 w-px opacity-50" />

          {hasValidLoopRange && loopInPct !== null && loopOutPct !== null && (
            <div
              data-testid="timeline-loop-region"
              data-loop-enabled={loop.enabled ? 'true' : 'false'}
              style={{
                left: `${loopInPct}%`,
                width: `${Math.max(0.4, loopOutPct - loopInPct)}%`,
                backgroundColor: loop.enabled ? 'rgba(74, 222, 128, 0.22)' : 'rgba(245, 158, 11, 0.14)',
                borderColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)',
              }}
              className={`pointer-events-none absolute inset-y-0 border-x z-[12] ${
                loop.enabled ? 'border-solid' : 'border-dashed opacity-75'
              }`}
            />
          )}

          {activeTransport.zeroReferenceMeters > 0 && zeroRefPct > 0 && zeroRefPct <= 100 && (
            <div
              style={{ left: `${zeroRefPct}%`, backgroundColor: 'var(--case-accent-2)' }}
              className="pointer-events-none absolute inset-y-0 w-px opacity-80"
            />
          )}

          {tracks.map((tr, trIdx) => {
            const segs = signalActivity[trIdx] ?? [];
            return (
              <div
                key={tr.id}
                data-testid={`timeline-track-${tr.id}`}
                data-active-segments={segs.length}
                style={{ backgroundColor: 'var(--case-timeline-neutral, var(--case-panel-2))' }}
                className="relative h-1.5 w-full rounded-[1px] overflow-hidden"
              >
                <span
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="pointer-events-none absolute left-0.5 top-1/2 -translate-y-1/2 text-[6.5px] font-mono font-bold leading-none z-10"
                >
                  {tr.id}
                </span>
                {segs.map((seg, sIdx) => {
                  const leftPct = (seg.startMeters / Math.max(0.01, effectiveSpanMeters)) * 100;
                  if (leftPct > 100) return null;
                  const rawWidthPct =
                    ((seg.endMeters - seg.startMeters) / Math.max(0.01, effectiveSpanMeters)) * 100;
                  const minWidthPct = timelineRangeMode === 'tape' ? 0.28 : 0.14;
                  const widthPct = Math.min(100 - leftPct, Math.max(minWidthPct, rawWidthPct));
                  return (
                    <div
                      key={`${tr.id}-${sIdx}-${seg.startMeters.toFixed(4)}`}
                      data-testid={`timeline-track-${tr.id}-seg`}
                      style={{
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        backgroundColor:
                          seg.generation > 1 ? 'var(--case-accent)' : 'var(--case-ok)',
                      }}
                      className="absolute top-0 bottom-0 opacity-95"
                    />
                  );
                })}
              </div>
            );
          })}

          {loopInPct !== null && (
            <div
              data-testid="timeline-loop-in-handle"
              title="Arrastrá para mover el punto IN"
              onPointerDown={handleLoopHandlePointerDown('in')}
              onPointerMove={handleLoopHandlePointerMove('in')}
              onPointerUp={handleLoopHandlePointerEnd('in')}
              onPointerCancel={handleLoopHandlePointerEnd('in')}
              style={{ left: `${loopInPct}%` }}
              className="absolute top-0 bottom-0 -translate-x-1/2 w-2.5 flex flex-col items-center cursor-ew-resize z-[18]"
            >
              <div
                style={{
                  backgroundColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)',
                  color: '#000',
                }}
                className="px-0.5 text-[6px] font-mono font-bold rounded-[1px] leading-none"
              >
                I
              </div>
              <div
                style={{ backgroundColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)' }}
                className="flex-1 w-[1.5px]"
              />
            </div>
          )}

          {loopOutPct !== null && (
            <div
              data-testid="timeline-loop-out-handle"
              title="Arrastrá para mover el punto OUT"
              onPointerDown={handleLoopHandlePointerDown('out')}
              onPointerMove={handleLoopHandlePointerMove('out')}
              onPointerUp={handleLoopHandlePointerEnd('out')}
              onPointerCancel={handleLoopHandlePointerEnd('out')}
              style={{ left: `${loopOutPct}%` }}
              className="absolute top-0 bottom-0 -translate-x-1/2 w-2.5 flex flex-col items-center cursor-ew-resize z-[18]"
            >
              <div
                style={{
                  backgroundColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)',
                  color: '#000',
                }}
                className="px-0.5 text-[6px] font-mono font-bold rounded-[1px] leading-none"
              >
                O
              </div>
              <div
                style={{ backgroundColor: loop.enabled ? 'var(--case-ok)' : 'var(--case-accent)' }}
                className="flex-1 w-[1.5px]"
              />
            </div>
          )}

          {/* Interactive Playhead */}
          <div
            data-testid="timeline-playhead"
            style={{ left: `${timelinePlayheadPct}%` }}
            className="pointer-events-none absolute top-0 bottom-0 -translate-x-1/2 flex flex-col items-center z-20"
          >
            <div
              style={{
                backgroundColor: 'var(--case-danger)',
                borderColor: 'var(--case-border)',
              }}
              className="w-2.5 h-1.5 border rounded-t-[1px]"
            />
            <div style={{ backgroundColor: 'var(--case-danger)' }} className="flex-1 w-[2px]" />
          </div>
        </div>

        {loopError && (
          <div
            data-testid="timeline-loop-error"
            style={{
              backgroundColor: 'var(--case-danger)',
              color: 'var(--case-danger-ink)',
              borderColor: 'var(--case-border)',
            }}
            className="text-[8.5px] font-mono px-1.5 py-0.25 rounded-[2px] border"
          >
            {loopError}
          </div>
        )}
      </div>
    </div>
  );
});
