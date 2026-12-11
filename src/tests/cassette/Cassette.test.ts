import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium, TAPE_CHUNK_SAMPLES } from '../../cassette/Cassette';
import {
  getCassetteDurationMinutesAt244Speed,
  isCassetteCompatibleWithMachine,
  TASCAM_244_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import { restoreTapeMediumFromChunks, serializeTapeMediumToChunks } from '../../cassette/CassetteLibrary';
import { TASCAM_244_CAPABILITIES, TASCAM_244_CONFIG, Tascam244Machine } from '../../machines/tascam244/Tascam244Config';
import { applyDestructiveRegionOverwrite, RecordingRegion } from '../../session/Recording';
import { createInitialTascam244Session } from '../../session/Session';

describe('Cassette format, sparse tape, destructive overwrite, and machine config', () => {
  it('computes authentic C-60 (15 min) and C-90 (22.5 min) lengths at 3-3/4 ips', () => {
    expect(getCassetteDurationMinutesAt244Speed('C-60')).toBe(15);
    expect(getCassetteDurationMinutesAt244Speed('C-90')).toBe(22.5);

    const c60 = createCassetteState({ id: 'cas-1', label: 'Demo', lengthCode: 'C-60' });
    expect(c60.durationMinutes).toBe(15);
    expect(c60.totalLengthMeters).toBeCloseTo(15 * 60 * 0.09525, 4);
  });

  it('rejects incompatible conventional stereo cassettes on TASCAM 244', () => {
    const ok = isCassetteCompatibleWithMachine('tascam-244-special-4-track', TASCAM_244_CAPABILITIES);
    expect(ok.compatible).toBe(true);

    const bad = isCassetteCompatibleWithMachine('conventional-stereo-cassette', TASCAM_244_CAPABILITIES);
    expect(bad.compatible).toBe(false);
    expect(bad.reason).toBeDefined();
  });

  it('allocates sparse chunks only for tracks and segments written', () => {
    const tape = new SparseTapeMedium(
      85.725,
      TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
      44100
    );
    expect(tape.getAllocatedChunkCount(0)).toBe(0);
    tape.writeSample(0, 1000, 0.5);
    expect(tape.getAllocatedChunkCount(0)).toBe(1);
    expect(tape.getAllocatedChunkCount(1)).toBe(0);
    expect(tape.readSample(0, 1000)).toBeCloseTo(0.5, 6);
  });

  it('enforces destructive overwrite on RecordingRegions without hidden undo layers', () => {
    const base: RecordingRegion[] = [
      {
        id: 'reg-1',
        startPosition: 0,
        endPosition: 10,
        audioAssetId: 'asset-a',
        generation: 1,
        sourceMachineId: 'tascam-244',
        tapeProfileId: 'tdk-sa',
        recordingLevel: 0,
        speed: 3.75,
        dbxEnabled: true,
        eraseState: 'clean',
        recordedAtIso: '2026-01-01T00:00:00.000Z',
      },
    ];

    const punch: RecordingRegion = {
      ...base[0],
      id: 'reg-2',
      startPosition: 3,
      endPosition: 6,
      audioAssetId: 'asset-b',
    };

    const { nextRegions, discardedAssetIds } = applyDestructiveRegionOverwrite(base, punch);
    expect(discardedAssetIds).toEqual([]);
    expect(nextRegions.map((r) => [r.startPosition, r.endPosition, r.audioAssetId])).toEqual([
      [0, 3, 'asset-a'],
      [3, 6, 'asset-b'],
      [6, 10, 'asset-a'],
    ]);

    // Full overwrite permanently discards asset-b
    const fullWipe: RecordingRegion = { ...base[0], id: 'reg-3', startPosition: 2, endPosition: 7, audioAssetId: 'asset-c' };
    const wiped = applyDestructiveRegionOverwrite(nextRegions, fullWipe);
    expect(wiped.discardedAssetIds).toEqual(['asset-b']);
  });

  it('tracks parameter certainty explicitly and enforces effective simultaneous input limits', () => {
    expect(TASCAM_244_CONFIG.transport.nominalSpeedIps.certainty).toBe('VERIFIED');
    expect(TASCAM_244_CONFIG.transport.standardSpeed1875Ips.certainty).toBe('NOT_APPLICABLE');
    expect(TASCAM_244_CONFIG.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.bias.oscillatorFrequencyHz.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.equalizer.defaultQ.certainty).toBe('VERIFIED');
    expect(TASCAM_244_CONFIG.preamp.harmonicColor.certainty).toBe('APPROXIMATION');

    const machine = new Tascam244Machine();
    expect(machine.getMaxSimultaneousRecordings('sync', 4)).toBe(2);
    expect(machine.getMaxSimultaneousRecordings('four-channel', 2)).toBe(2);
    expect(machine.getMaxSimultaneousRecordings('four-channel', 4)).toBe(4);

    const session = createInitialTascam244Session({ id: 'sess-1', cassetteId: 'cas-1' });
    expect(session.tracks).toHaveLength(4);
    expect(session.recordingMode).toBe('sync');
  });

  it('preserves sample ordering, chunk-boundary continuity, absent silence, punch-in merges, and persistence across readBlock/writeBlock/writeOwnedChunk', () => {
    const cassette = createCassetteState({ id: 'cas-blk', label: 'Block Test', lengthCode: 'C-60' });
    const speed = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const tape = new SparseTapeMedium(cassette.totalLengthMeters, speed, 48000);

    // Write contiguous block spanning chunks 0, 1, and 2 across exact TAPE_CHUNK_SAMPLES boundaries
    const startOffset = TAPE_CHUNK_SAMPLES - 250;
    const spanLen = TAPE_CHUNK_SAMPLES + 600;
    const src = new Float32Array(spanLen);
    for (let i = 0; i < spanLen; i++) {
      src[i] = 0.2 * Math.sin(i * 0.017) + (i % 7) * 0.001;
    }
    tape.writeBlock(0, startOffset, src, spanLen);
    expect(tape.getAllocatedChunkIds(0)).toEqual([0, 1, 2]);

    // Partial punch-in overwrite inside chunk 1 must preserve surrounding samples before and after
    const punchStart = TAPE_CHUNK_SAMPLES + 100;
    const punch = new Float32Array(80).fill(-0.42);
    tape.writeBlock(0, punchStart, punch, punch.length);

    // Read across negative start, absent silence before chunk 0, and into chunk 2
    const readPadBefore = 50;
    const out = new Float32Array(spanLen + 100);
    tape.readBlock(0, startOffset - readPadBefore, out, out.length);
    for (let i = 0; i < readPadBefore; i++) expect(out[i]).toBe(0);
    for (let i = 0; i < spanLen; i++) {
      const absIdx = startOffset + i;
      const expected =
        absIdx >= punchStart && absIdx < punchStart + punch.length ? -0.42 : src[i];
      expect(out[readPadBefore + i]).toBeCloseTo(expected, 6);
    }
    for (let i = readPadBefore + spanLen; i < out.length; i++) expect(out[i]).toBe(0);

    // Reading negative range fills zeros safely and leaves out-of-range tail zeroed
    const negBuf = new Float32Array(64).fill(9);
    tape.readBlock(0, -16, negBuf, 32);
    for (let i = 0; i < 32; i++) expect(negBuf[i]).toBe(0);
    expect(negBuf[32]).toBe(9);

    // writeOwnedChunk adopts unallocated full aligned chunks on track 2 and merges partial updates safely
    const fullChunk = new Float32Array(TAPE_CHUNK_SAMPLES);
    fullChunk[123] = 0.65;
    fullChunk[TAPE_CHUNK_SAMPLES - 1] = -0.33;
    tape.writeOwnedChunk(2, 1, fullChunk);
    expect(tape.getAllocatedChunkIds(2)).toEqual([1]);
    expect(tape.readSample(2, TAPE_CHUNK_SAMPLES + 123)).toBeCloseTo(0.65, 6);

    const mergeSlice = new Float32Array(10).fill(0.11);
    tape.writeOwnedChunk(2, 1, mergeSlice);
    expect(tape.readSample(2, TAPE_CHUNK_SAMPLES + 5)).toBeCloseTo(0.11, 6);
    expect(tape.readSample(2, TAPE_CHUNK_SAMPLES + 123)).toBeCloseTo(0.65, 6);

    // Persistence round-trip omits silent chunks and preserves multi-chunk continuity bit-for-bit
    const serialized = serializeTapeMediumToChunks(tape, 20, 48000);
    const restored = restoreTapeMediumFromChunks(cassette, serialized, 48000, speed);
    const restoredOut = new Float32Array(spanLen);
    restored.readBlock(0, startOffset, restoredOut, spanLen);
    for (let i = 0; i < spanLen; i++) {
      expect(restoredOut[i]).toBeCloseTo(out[readPadBefore + i], 5);
    }
    expect(restored.readSample(2, TAPE_CHUNK_SAMPLES + 123)).toBeCloseTo(0.65, 5);
    expect(restored.getAllocatedChunkCount(1)).toBe(0);
  });
});
