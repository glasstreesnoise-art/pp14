import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { AudioEngine } from '../../engine/AudioEngine';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createInitialSessionForMachine } from '../../session/Session';
import { EMPTY_TRACK_SIGNAL_ACTIVITY } from '../../cassette/TapeActivity';
import { CassetteBay244 } from '../../ui/cassette/CassetteBay244';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';

describe('Mejoras visuales, nombres simplificados, timeline de señal y layout 1280x720', () => {
  it('renderiza nombres exclusivos CATE 144 (1979) y CATSAM 244 (1982) y estructura compacta para 1280x720', () => {
    const html = renderToStaticMarkup(React.createElement(App));

    expect(html).toContain('CATE 144 (1979)');
    expect(html).toContain('CATSAM 244 (1982)');
    expect(html).not.toContain('TEAC 144');
    expect(html).not.toContain('TASCAM 244');

    // Identidad visual de inicio (CATE 144) y clases estructurales de layout compacto
    expect(html).toContain('chassis-teac-144');
    expect(html).toContain('lg:grid-cols-[588px_1fr]');
    expect(html).toContain('xl:grid-cols-[596px_1fr]');
    expect(html).toContain('lg:grid-cols-[1.03fr_0.97fr]');
    expect(html).toContain('piano-key');
    expect(html).toContain('data-testid="channel-1-mute-btn"');
    expect(html).toContain('data-testid="channel-1-solo-btn"');
    expect(html).toContain('data-testid="channel-4-mute-btn"');
    expect(html).toContain('data-testid="channel-4-solo-btn"');
  });

  it('diferencia visualmente ChannelStrip244 entre CATE 144 y CATSAM 244', () => {
    const sess144 = createInitialSessionForMachine({
      id: 'vis-144',
      cassetteId: 'cas-144',
      machineId: 'teac-144',
    });
    const html144 = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: sess144.mixer.channels[0],
        allChannels: sess144.mixer.channels,
        recordingMode: sess144.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TEAC_144_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );

    const sess244 = createInitialSessionForMachine({
      id: 'vis-244',
      cassetteId: 'cas-244',
      machineId: 'tascam-244',
    });
    const html244 = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: sess244.mixer.channels[0],
        allChannels: sess244.mixer.channels,
        recordingMode: sess244.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );

    expect(html144).toContain('var(--case-cap-dark)');
    expect(html144).toContain('BAXANDALL');
    expect(html144).toContain('PATCH EXT');
    expect(html144).toContain('data-testid="channel-1-mute-btn"');
    expect(html144).toContain('data-testid="channel-1-solo-btn"');

    const htmlMutedSolo = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: { ...sess244.mixer.channels[0], mute: true, solo: true },
        allChannels: sess244.mixer.channels,
        recordingMode: sess244.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    expect(htmlMutedSolo).toContain('data-testid="channel-1-mute-btn" aria-pressed="true"');
    expect(htmlMutedSolo).toContain('data-testid="channel-1-solo-btn" aria-pressed="true"');

    expect(html244).toContain('var(--case-cap-silver)');
    expect(html244).toContain('PARAMÉTRICO');
    expect(html244).toContain('ACCESS INS');
  });

  it('mantiene timeline neutro cuando no hay señal y pinta únicamente segmentos con audio real', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const snapDemo = engine.getSnapshot();

    const htmlDemo = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette: snapDemo.cassette,
        transport: snapDemo.session.transport,
        reelGeometry: snapDemo.reelGeometry,
        tracks: snapDemo.session.tracks,
        signalActivity: snapDemo.trackSignalActivity,
        hardwareConfig: snapDemo.hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
      })
    );

    // La demo tiene señal segmentada en las pistas (múltiples segmentos separados por silencios reales)
    expect(htmlDemo).toContain('data-testid="timeline-track-1-seg"');
    expect(htmlDemo).toContain('data-testid="timeline-track-4-seg"');

    const htmlNeutral = renderToStaticMarkup(
      React.createElement(CassetteBay244, {
        cassette: snapDemo.cassette,
        transport: snapDemo.session.transport,
        reelGeometry: snapDemo.reelGeometry,
        tracks: snapDemo.session.tracks,
        signalActivity: EMPTY_TRACK_SIGNAL_ACTIVITY,
        hardwareConfig: snapDemo.hardwareConfig,
        onResetCounter: vi.fn(),
        onZeroReturn: vi.fn(),
        onChangePitch: vi.fn(),
        onChangeFormulation: vi.fn(),
        onSeekMeters: vi.fn(),
      })
    );

    expect(htmlNeutral).toContain('data-testid="timeline-track-1"');
    expect(htmlNeutral).toContain('data-active-segments="0"');
    expect(htmlNeutral).not.toContain('data-testid="timeline-track-1-seg"');

    engine.dispose();
  });
});
