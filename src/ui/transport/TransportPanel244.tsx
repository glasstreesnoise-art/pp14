import React from 'react';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TransportSnapshot, TransportStateName } from '../../session/Session';

interface TransportPanel244Props {
  transport: TransportSnapshot;
  pedalArmed: boolean;
  recordingError: string | null;
  loopEnabled?: boolean;
  loopError?: string | null;
  hardwareConfig?: PortastudioHardwareConfig;
  onPlay: () => void;
  onStop: () => void;
  onPause: () => void;
  onRewind: () => void;
  onFastForward: () => void;
  onRecordReady: () => void;
  onRecordOrPunchIn: () => void;
  onToggleLoop?: () => void;
}

const STATE_LABELS: Record<TransportStateName, string> = {
  STOP: 'STOP',
  PLAY: 'PLAY',
  RECORD: 'RECORD',
  RECORD_READY: 'REC READY',
  RECORD_PAUSE: 'REC PAUSE',
  PAUSE: 'PAUSE',
  FAST_FORWARD: 'FF >>',
  REWIND: '<< REW',
  ZERO_RETURN: 'ZERO RET',
  STARTING: 'ARRANQUE',
  DECELERATING: 'FRENANDO',
  BRAKING: 'FRENO',
  SETTLING: 'ESTABILIZANDO',
};

export const TransportPanel244: React.FC<TransportPanel244Props> = React.memo(({
  transport,
  pedalArmed,
  recordingError,
  loopEnabled = false,
  loopError = null,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  onPlay,
  onStop,
  onPause,
  onRewind,
  onFastForward,
  onRecordReady,
  onRecordOrPunchIn,
  onToggleLoop,
}) => {
  const s = transport.state;
  const isPlaying = s === 'PLAY' || s === 'STARTING' || s === 'SETTLING';
  const isRec = s === 'RECORD';
  const isRecReady = s === 'RECORD_READY' || s === 'RECORD_PAUSE';
  const isPause = s === 'PAUSE' || s === 'RECORD_PAUSE';
  const isTeac144 = hardwareConfig.identity.machineId === 'teac-144';
  const keyClass = isTeac144 ? 'piano-key' : 'transport-key';
  const pressedClass = isTeac144 ? 'piano-key-pressed' : 'transport-key-pressed';

  return (
    <div
      style={{ borderColor: 'var(--case-border)' }}
      className="machine-bridge h-full rounded-[4px] border-[1.5px] px-2 py-1 flex flex-col justify-between gap-1"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <div className="flex items-center gap-1.5">
          <span
            style={{ color: 'var(--case-ink)' }}
            className="text-[9px] font-display font-bold tracking-wider"
          >
            {isTeac144 ? 'TRANSPORTE MECÁNICO' : 'TRANSPORTE SERVO'}
          </span>
          <span
            style={{
              color: isRec
                ? 'var(--case-danger)'
                : isRecReady
                ? 'var(--case-accent)'
                : isPlaying
                ? 'var(--case-ok)'
                : 'var(--case-ink-muted)',
            }}
            className="text-[9px] font-mono font-bold tabular-nums"
          >
            {STATE_LABELS[s]}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {onToggleLoop && (
            <button
              type="button"
              data-testid="transport-loop-btn"
              aria-pressed={loopEnabled}
              onClick={onToggleLoop}
              disabled={isRec || isRecReady}
              title={
                isRec || isRecReady
                  ? 'LOOP solo disponible en modo reproducción'
                  : loopEnabled
                  ? 'Desactivar LOOP de reproducción (volver a reproducción normal)'
                  : 'Activar bucle de reproducción entre IN y OUT'
              }
              style={
                loopEnabled
                  ? {
                      backgroundColor: 'var(--case-ok)',
                      color: 'var(--case-ok-ink)',
                      borderColor: 'var(--case-border)',
                    }
                  : isRec || isRecReady
                  ? {
                      backgroundColor: 'var(--case-btn-disabled-bg)',
                      color: 'var(--case-btn-disabled-ink)',
                      borderColor: 'var(--case-border-muted)',
                    }
                  : undefined
              }
              className={`px-1.5 py-0.25 text-[8.5px] font-mono font-bold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap inline-flex items-center gap-1 ${
                loopEnabled
                  ? 'cursor-pointer'
                  : isRec || isRecReady
                  ? 'cursor-not-allowed'
                  : 'case-drawn-btn cursor-pointer'
              }`}
            >
              <span
                className={`inline-block w-1.5 h-1.5 rounded-full ${
                  loopEnabled ? 'bg-current' : 'bg-current opacity-35'
                }`}
              />
              {loopEnabled ? 'LOOP ON' : 'LOOP'}
            </button>
          )}

          <button
            type="button"
            onClick={onRecordReady}
            disabled={isPlaying || isRec}
            style={
              isRecReady
                ? {
                    backgroundColor: 'var(--case-accent)',
                    color: 'var(--case-accent-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : isPlaying || isRec
                ? {
                    backgroundColor: 'var(--case-btn-disabled-bg)',
                    color: 'var(--case-btn-disabled-ink)',
                    borderColor: 'var(--case-border-muted)',
                  }
                : undefined
            }
            className={`px-1.5 py-0.25 text-[8.5px] font-mono font-semibold rounded-[2px] border-[1.5px] transition-colors whitespace-nowrap ${
              isRecReady
                ? 'cursor-pointer'
                : isPlaying || isRec
                ? 'cursor-not-allowed'
                : 'case-drawn-btn cursor-pointer'
            }`}
          >
            {isRecReady ? 'REC READY Activo' : 'Armar REC READY'}
          </button>

          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[8.5px] font-mono whitespace-nowrap hidden xl:inline"
          >
            {isTeac144
              ? 'Punch [P]'
              : pedalArmed
              ? 'Pedal [P] / MIDI'
              : 'Pedal off'}
          </span>
        </div>
      </div>

      {/* Physical 6-key + Punch-In Transport Deck */}
      <div className="grid grid-cols-3 2xl:grid-cols-6 gap-1">
        <button
          type="button"
          onClick={onRewind}
          style={
            s === 'REWIND'
              ? {
                  backgroundColor: 'var(--case-accent-2)',
                  color: 'var(--case-accent-2-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: 'var(--case-btn-ink)',
                }
          }
          className={`${keyClass} py-1 px-1.5 font-display font-bold text-[10.5px] tracking-wider whitespace-nowrap cursor-pointer ${
            s === 'REWIND' ? pressedClass : ''
          }`}
        >
          &lt;&lt; REW
        </button>

        <button
          type="button"
          onClick={onStop}
          style={
            s === 'STOP'
              ? {
                  backgroundColor: 'var(--case-well)',
                  color: 'var(--case-well-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: 'var(--case-btn-ink)',
                }
          }
          className={`${keyClass} py-1 px-1.5 font-display font-bold text-[10.5px] tracking-wider whitespace-nowrap cursor-pointer ${
            s === 'STOP' ? pressedClass : ''
          }`}
        >
          STOP
        </button>

        <button
          type="button"
          onClick={onPlay}
          style={
            isPlaying
              ? {
                  backgroundColor: 'var(--case-ok)',
                  color: 'var(--case-ok-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: '#4ade80',
                }
          }
          className={`${keyClass} py-1 px-1.5 font-display font-bold text-[10.5px] tracking-wider whitespace-nowrap cursor-pointer ${
            isPlaying ? pressedClass : ''
          }`}
        >
          PLAY
        </button>

        <button
          type="button"
          onClick={onFastForward}
          style={
            s === 'FAST_FORWARD'
              ? {
                  backgroundColor: 'var(--case-accent-2)',
                  color: 'var(--case-accent-2-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: 'var(--case-btn-ink)',
                }
          }
          className={`${keyClass} py-1 px-1.5 font-display font-bold text-[10.5px] tracking-wider whitespace-nowrap cursor-pointer ${
            s === 'FAST_FORWARD' ? pressedClass : ''
          }`}
        >
          FF &gt;&gt;
        </button>

        <button
          type="button"
          onClick={onPause}
          style={
            isPause
              ? {
                  backgroundColor: 'var(--case-accent)',
                  color: 'var(--case-accent-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: 'var(--case-accent)',
                }
          }
          className={`${keyClass} py-1 px-1.5 font-display font-bold text-[10.5px] tracking-wider whitespace-nowrap cursor-pointer ${
            isPause ? pressedClass : ''
          }`}
        >
          PAUSE
        </button>

        <button
          type="button"
          onClick={onRecordOrPunchIn}
          style={
            isRec
              ? {
                  backgroundColor: 'var(--case-danger)',
                  color: 'var(--case-danger-ink)',
                }
              : isRecReady
              ? {
                  backgroundColor: 'var(--case-accent)',
                  color: 'var(--case-accent-ink)',
                }
              : {
                  backgroundColor: 'var(--case-btn-bg)',
                  color: '#f87171',
                }
          }
          className={`${keyClass} py-1 px-1.5 font-display font-bold text-[10.5px] tracking-wider whitespace-nowrap cursor-pointer ${
            isRec ? pressedClass : ''
          }`}
        >
          {isRec ? '● PUNCH OUT' : isPlaying ? '● PUNCH IN' : '● REC'}
        </button>
      </div>

      {(recordingError || loopError) && (
        <div
          data-testid={loopError && !recordingError ? 'transport-loop-error' : undefined}
          style={{
            backgroundColor: 'var(--case-danger)',
            color: 'var(--case-danger-ink)',
            borderColor: 'var(--case-border)',
          }}
          className="text-[10px] font-sans font-medium px-2 py-0.5 rounded-[2px] border"
        >
          {recordingError ?? loopError}
        </div>
      )}
    </div>
  );
});
