import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AudioEngine,
  EngineLiveTelemetry,
  EngineUiSnapshot,
} from '../engine/AudioEngine';
import { MachineId, MonitoringMode, RecordingMode } from '../machines/Machine';
import {
  formatChronologicalMachineMenuLabel,
  listRegisteredMachines,
} from '../machines/MachineRegistry';
import { resolveEqualizerModuleConfig } from '../machines/HardwareModuleCatalog';
import { ChannelMixerState, isExternalChannelInput } from '../session/Session';
import {
  getDefaultParamsForRoute,
  getProcessorDescriptor,
  isProcessorCompatibleWithFormat,
  UniversalProcessorType,
} from '../dsp/effects/UniversalProcessorCatalog';
import {
  cloneUniversalRoutingConfig,
  ProcessorRackSlotConfig,
  SendInsertTap,
  UniversalRoutingGraphConfig,
} from '../routing/UniversalRoutingTypes';
import { ensureThreeChannelInsertSlots } from '../routing/UniversalRoutingEngine';
import { CassetteBay244 } from '../ui/cassette/CassetteBay244';
import { MeterBridge244 } from '../ui/meters/MeterBridge244';
import { ChannelStrip244 } from '../ui/mixer/ChannelStrip244';
import { MasterCuePanel244 } from '../ui/mixer/MasterCuePanel244';
import {
  ProcessorEditModal,
  type ProcessorEditModalTarget,
} from '../ui/routing/ProcessorEditModal';
import { FxDockTarget, UniversalFxDock } from '../ui/routing/UniversalFxDock';
import { TransportPanel244 } from '../ui/transport/TransportPanel244';
import {
  AudioImportAssignmentDialog,
  type ChannelAudioImportDialogState,
} from '../ui/dialogs/AudioImportAssignmentDialog';

const BounceDialog = React.lazy(() =>
  import('../ui/dialogs/BounceDialog').then((m) => ({ default: m.BounceDialog }))
);
const CassetteSessionDialog = React.lazy(() =>
  import('../ui/dialogs/CassetteSessionDialog').then((m) => ({ default: m.CassetteSessionDialog }))
);
const ConfirmFourChEraseModal = React.lazy(() =>
  import('../ui/dialogs/ConfirmFourChEraseModal').then((m) => ({ default: m.ConfirmFourChEraseModal }))
);
const MixdownDialog = React.lazy(() =>
  import('../ui/dialogs/MixdownDialog').then((m) => ({ default: m.MixdownDialog }))
);
const TechnicalAuditDialog = React.lazy(() =>
  import('../ui/dialogs/TechnicalAuditDialog').then((m) => ({ default: m.TechnicalAuditDialog }))
);
const UniversalRoutingDialog = React.lazy(() =>
  import('../ui/dialogs/UniversalRoutingDialog').then((m) => ({ default: m.UniversalRoutingDialog }))
);
const ConnectionDiagnosticDialog = React.lazy(() =>
  import('../ui/dialogs/ConnectionDiagnosticDialog').then((m) => ({
    default: m.ConnectionDiagnosticDialog,
  }))
);

type MobileModuleTab = 'mixer' | 'transport' | 'master' | 'fx';

export const App: React.FC = () => {
  const engineRef = useRef<AudioEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new AudioEngine(undefined, { machineId: 'teac-144' });
  }
  const engine = engineRef.current;
  const fxDockRef = useRef<HTMLDivElement>(null);

  const [snapshot, setSnapshot] = useState<EngineUiSnapshot>(() => engine.getSnapshot());
  const [mobileTab, setMobileTab] = useState<MobileModuleTab>('mixer');
  const [fxDockTarget, setFxDockTarget] = useState<FxDockTarget>('sends');
  const [fxDockExpandTick, setFxDockExpandTick] = useState(0);
  const [editingSlotTarget, setEditingSlotTarget] =
    useState<ProcessorEditModalTarget | null>(null);
  const [recordingError, setRecordingError] = useState<string | null>(null);
  const [inputSignalLevels, setInputSignalLevels] = useState<[number, number, number, number]>([0, 0, 0, 0]);

  const [confirmEraseState, setConfirmEraseState] = useState<{
    open: boolean;
    message: string;
    pendingAction: 'record' | 'ready' | 'punch';
  }>({ open: false, message: '', pendingAction: 'record' });

  const [openDialog, setOpenDialog] = useState<
    null | 'cassettes' | 'bounce' | 'mixdown' | 'audit' | 'routing' | 'diagnostics'
  >(null);
  const [importDialogState, setImportDialogState] =
    useState<ChannelAudioImportDialogState | null>(null);
  const [diagnosticsTick, setDiagnosticsTick] = useState(0);

  useEffect(() => {
    if (openDialog !== 'diagnostics') return;
    void engine.refreshAudioInputDevices();
    const timer = window.setInterval(() => {
      setDiagnosticsTick((t) => t + 1);
    }, 250);
    return () => window.clearInterval(timer);
  }, [engine, openDialog]);

  const refreshSnapshot = useCallback(() => {
    setSnapshot(engine.getSnapshot());
  }, [engine]);

  const subscribeLiveTelemetry = useCallback(
    (cb: (live: EngineLiveTelemetry) => void) => engine.subscribeLiveTelemetry(cb),
    [engine]
  );

  // Sync discrete App snapshot ONLY when transport state or channel overload LEDs transition
  useEffect(() => {
    let lastState = snapshot.session.transport.state;
    const leds = snapshot.telemetry.channelOverloadLeds;
    let lastOverloadMask =
      (leds[0] ? 1 : 0) | (leds[1] ? 2 : 0) | (leds[2] ? 4 : 0) | (leds[3] ? 8 : 0);

    const unsubscribe = engine.subscribeLiveTelemetry((live) => {
      const nextState = live.transport.state;
      const o = live.telemetry.channelOverloadLeds;
      const nextMask = (o[0] ? 1 : 0) | (o[1] ? 2 : 0) | (o[2] ? 4 : 0) | (o[3] ? 8 : 0);
      if (nextState !== lastState || nextMask !== lastOverloadMask) {
        lastState = nextState;
        lastOverloadMask = nextMask;
        setSnapshot(engine.getSnapshot());
      }
    });

    return () => {
      unsubscribe();
      engine.dispose();
    };
    // Subscribe once for the lifetime of the engine instance
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine]);

  const handleRecordAction = useCallback(
    async (kind: 'record' | 'ready' | 'punch', destructiveConfirmed = false) => {
      setRecordingError(null);
      if (kind === 'ready') {
        const res = engine.pressRecordReady(destructiveConfirmed);
        if (!res.ok) {
          if (res.requiresDestructiveConfirmation && res.warningMessage) {
            setConfirmEraseState({
              open: true,
              message: res.warningMessage,
              pendingAction: 'ready',
            });
          } else {
            setRecordingError(res.errorMessage ?? 'No se pudo armar la grabación.');
          }
        }
        refreshSnapshot();
        return;
      }

      const res =
        kind === 'punch'
          ? await engine.togglePunchInOut(destructiveConfirmed)
          : await engine.startOrPunchInRecord(destructiveConfirmed);

      if (!res.ok) {
        if (res.requiresDestructiveConfirmation && res.warningMessage) {
          setConfirmEraseState({
            open: true,
            message: res.warningMessage,
            pendingAction: kind,
          });
        } else {
          setRecordingError(res.errorMessage ?? 'No se pudo iniciar la grabación.');
        }
      }
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  // Keyboard shortcut [P] + optional Web MIDI Sustain Pedal footswitch for Punch In/Out
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.code === 'KeyP' && !e.repeat && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        void handleRecordAction('punch');
      }
    };
    window.addEventListener('keydown', onKeyDown);

    let midiAccessRef: MIDIAccess | null = null;
    if (typeof navigator !== 'undefined' && 'requestMIDIAccess' in navigator) {
      void navigator
        .requestMIDIAccess()
        .then((access) => {
          midiAccessRef = access;
          for (const input of access.inputs.values()) {
            input.onmidimessage = (ev: MIDIMessageEvent) => {
              const data = ev.data;
              if (!data || data.length < 3) return;
              const status = data[0] & 0xf0;
              const cc = data[1];
              const val = data[2];
              if (status === 0xb0 && cc === 64 && val >= 64) {
                void handleRecordAction('punch');
              }
            };
          }
        })
        .catch(() => {
          // Web MIDI optional in browser
        });
    }

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (midiAccessRef) {
        for (const input of midiAccessRef.inputs.values()) {
          input.onmidimessage = null;
        }
      }
    };
  }, [handleRecordAction]);

  const { session, cassette, reelGeometry, telemetry, hardwareConfig } = snapshot;
  // Already chronologically ordered by releaseYear ascending inside MachineRegistry
  const availableMachines = useMemo(
    () => listRegisteredMachines().filter((m) => m.implementationStatus === 'full-dsp'),
    []
  );
  const activeMachineId = hardwareConfig.identity.machineId;
  const isTeac144 = activeMachineId === 'teac-144';
  const chassisThemeClass = isTeac144 ? 'chassis-teac-144' : 'chassis-tascam-244';
  const speedText = Math.abs(hardwareConfig.tapeSpeed.nominalSpeedIps - 1.875) < 0.05 ? '1⅞ ips' : '3¾ ips';

  const activeMachineEntry = useMemo(
    () => availableMachines.find((m) => m.machineId === activeMachineId),
    [availableMachines, activeMachineId]
  );
  const activeMachineMenuLabel = activeMachineEntry
    ? formatChronologicalMachineMenuLabel(activeMachineEntry)
    : `${hardwareConfig.identity.shortName} (${hardwareConfig.identity.releaseYear})`;

  const channelFxCounts = useMemo(() => {
    const counts = [0, 0, 0, 0];
    for (let ch = 1; ch <= 4; ch++) {
      let n = 0;
      for (const conn of snapshot.universalRouting.connections) {
        if (
          conn.type === 'insert' &&
          !conn.chainBypassed &&
          (conn.sourceNodeId.startsWith(`ch-${ch}:`) || conn.sourceNodeId === `tape-${ch}:tape-playback`)
        ) {
          for (const sid of conn.processorSlotIds ?? []) {
            const slot = snapshot.universalRouting.processorSlots.find((s) => s.id === sid);
            if (slot && !slot.bypassed && slot.processorType !== 'bypass') n++;
          }
        }
      }
      counts[ch - 1] = n;
    }
    return counts;
  }, [snapshot.universalRouting]);

  const channelInputInsertSlots = useMemo(
    () =>
      [0, 1, 2, 3].map((idx) => {
        const chNum = idx + 1;
        const pointId = `ch-${chNum}:post-preamp`;
        const conn = snapshot.universalRouting.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === pointId
        );
        const sid = conn?.processorSlotIds?.[0] ?? `slot-ch${chNum}-access`;
        return (
          snapshot.universalRouting.processorSlots.find((s) => s.id === sid) ?? {
            id: sid,
            label: `CH ${chNum} · Insert Input`,
            processorType: snapshot.accessInserts[idx] ?? 'bypass',
            bypassed: false,
            params: {},
          }
        );
      }),
    [snapshot.universalRouting, snapshot.accessInserts]
  );

  const channelPostEqSlotLists = useMemo(
    () =>
      [0, 1, 2, 3].map((idx) => {
        const chNum = idx + 1;
        const pointId = `ch-${chNum}:post-eq`;
        const conn = snapshot.universalRouting.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === pointId
        );
        const slotIds = conn?.processorSlotIds?.length
          ? conn.processorSlotIds.slice(0, 2)
          : [`slot-ch${chNum}-posteq-1`, `slot-ch${chNum}-posteq-2`];
        return slotIds.map(
          (sid, sIdx) =>
            snapshot.universalRouting.processorSlots.find((s) => s.id === sid) ?? {
              id: sid,
              label: `CH ${chNum} · Insert Post EQ ${sIdx + 1}`,
              processorType: 'bypass' as UniversalProcessorType,
              bypassed: false,
              params: {},
            }
        );
      }),
    [snapshot.universalRouting]
  );

  const channelFxSends = useMemo(
    () =>
      [0, 1, 2, 3].map((idx) => {
        const srcId = `ch-${idx + 1}`;
        const connA = snapshot.universalRouting.connections.find(
          (c) => c.type === 'send' && c.sourceNodeId === srcId && c.destinationNodeId === 'fx-bus-1'
        );
        const connB = snapshot.universalRouting.connections.find(
          (c) => c.type === 'send' && c.sourceNodeId === srcId && c.destinationNodeId === 'fx-bus-2'
        );
        const normalizeTap = (tap?: SendInsertTap): SendInsertTap =>
          tap === 'pre-insert'
            ? 'pre-insert'
            : tap === 'post-fx1'
            ? 'post-fx1'
            : 'post-fx2';
        return {
          fxA: {
            gain: connA?.enabled ? connA.params.gain : 0,
            insertTap: normalizeTap(connA?.params.insertTap),
          },
          fxB: {
            gain: connB?.enabled ? connB.params.gain : 0,
            insertTap: normalizeTap(connB?.params.insertTap),
          },
        };
      }),
    [snapshot.universalRouting.connections]
  );

  const masterFxA = useMemo(() => {
    const bus = snapshot.universalRouting.buses.find((b) => b.id === 'fx-bus-1');
    const firstId = bus?.insertSlotIds[0];
    return firstId
      ? snapshot.universalRouting.processorSlots.find((s) => s.id === firstId) ?? null
      : null;
  }, [snapshot.universalRouting]);

  const masterFxB = useMemo(() => {
    const bus = snapshot.universalRouting.buses.find((b) => b.id === 'fx-bus-2');
    const firstId = bus?.insertSlotIds[0];
    return firstId
      ? snapshot.universalRouting.processorSlots.find((s) => s.id === firstId) ?? null
      : null;
  }, [snapshot.universalRouting]);

  const masterFxAReturn = useMemo(
    () => snapshot.universalRouting.returns.find((r) => r.id === 'return-1') ?? null,
    [snapshot.universalRouting.returns]
  );

  const masterFxBReturn = useMemo(
    () => snapshot.universalRouting.returns.find((r) => r.id === 'return-2') ?? null,
    [snapshot.universalRouting.returns]
  );

  const editingSlot = useMemo(() => {
    if (!editingSlotTarget) return null;
    return (
      snapshot.universalRouting.processorSlots.find((s) => s.id === editingSlotTarget.slotId) ??
      null
    );
  }, [editingSlotTarget, snapshot.universalRouting.processorSlots]);

  const handleSwitchMachine = useCallback(
    (targetId: MachineId) => {
      engine.selectMachine(targetId);
      setOpenDialog(null);
      setEditingSlotTarget(null);
      setRecordingError(null);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleRestoreFactoryModules = useCallback(() => {
    engine.restoreFactoryPreampAndEq();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleFocusChannelFx = useCallback((channelIndex: number) => {
    const target = (`ch-${channelIndex + 1}`) as FxDockTarget;
    setFxDockTarget(target);
    setFxDockExpandTick((t) => t + 1);
    setMobileTab('fx');
    fxDockRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const handleSelectChannelSlotProcessor = useCallback(
    (channelIndex: number, slotId: string, procType: UniversalProcessorType) => {
      if (procType !== 'bypass' && !isProcessorCompatibleWithFormat(procType, 'mono')) return;
      const chNum = channelIndex + 1;
      const snap = engine.getSnapshot();
      const next = ensureThreeChannelInsertSlots(
        cloneUniversalRoutingConfig(snap.universalRouting),
        snap.machineProfile
      );
      const desc = getProcessorDescriptor(procType);
      const slot = next.processorSlots.find((s) => s.id === slotId);
      if (slot) {
        slot.processorType = procType;
        slot.label = desc.name;
        slot.bypassed = false;
        slot.params = getDefaultParamsForRoute(procType, 'insert');
      } else {
        next.processorSlots.push({
          id: slotId,
          label: desc.name,
          processorType: procType,
          bypassed: false,
          params: getDefaultParamsForRoute(procType, 'insert'),
        });
      }

      const preConn = next.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-preamp`
      );
      const postConn = next.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-eq`
      );
      const targetConn =
        preConn?.processorSlotIds?.includes(slotId) || slotId === `slot-ch${chNum}-access`
          ? preConn
          : postConn;
      if (targetConn) {
        targetConn.enabled = true;
        targetConn.chainBypassed = false;
        if (!targetConn.processorSlotIds) targetConn.processorSlotIds = [];
        if (!targetConn.processorSlotIds.includes(slotId)) {
          targetConn.processorSlotIds.push(slotId);
        }
      }

      engine.updateUniversalRouting(next);
      if (procType === 'bypass') {
        setEditingSlotTarget((prev) => (prev?.slotId === slotId ? null : prev));
      }
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleSwapChannelPostEqInserts = useCallback(
    (channelIndex: number) => {
      const chNum = channelIndex + 1;
      const snap = engine.getSnapshot();
      const next = ensureThreeChannelInsertSlots(
        cloneUniversalRoutingConfig(snap.universalRouting),
        snap.machineProfile
      );
      const conn = next.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-eq`
      );
      if (!conn?.processorSlotIds || conn.processorSlotIds.length < 2) return;
      const tmp = conn.processorSlotIds[0];
      conn.processorSlotIds[0] = conn.processorSlotIds[1];
      conn.processorSlotIds[1] = tmp;
      engine.updateUniversalRouting(next);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleAddChannelInsert = useCallback(
    (channelIndex: number, procType: UniversalProcessorType) => {
      if (procType === 'bypass' || !isProcessorCompatibleWithFormat(procType, 'mono')) return;
      const chNum = channelIndex + 1;
      const pointId = `ch-${chNum}:post-preamp`;
      const next = cloneUniversalRoutingConfig(engine.getSnapshot().universalRouting);
      const desc = getProcessorDescriptor(procType);

      let conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
      if (!conn) {
        conn = {
          id: `conn-insert-ch${chNum}-post-preamp`,
          type: 'insert',
          sourceNodeId: pointId,
          destinationNodeId: pointId,
          signalType: 'insert-chain',
          channelFormat: 'mono',
          conversionMode: 'auto',
          enabled: true,
          chainBypassed: false,
          virtualExternal: false,
          params: { gain: 1, pan: 0 },
          processorSlotIds: [],
        };
        next.connections.push(conn);
      }
      if (!conn.processorSlotIds) conn.processorSlotIds = [];
      conn.enabled = true;
      conn.chainBypassed = false;

      if (conn.processorSlotIds.length === 1) {
        const onlySlot = next.processorSlots.find((s) => s.id === conn!.processorSlotIds![0]);
        if (onlySlot && onlySlot.processorType === 'bypass') {
          onlySlot.processorType = procType;
          onlySlot.label = desc.name;
          onlySlot.bypassed = false;
          onlySlot.params = getDefaultParamsForRoute(procType, 'insert');
          engine.updateUniversalRouting(next);
          refreshSnapshot();
          return;
        }
      }

      const slotId = `slot-ch${chNum}-ins-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      next.processorSlots.push({
        id: slotId,
        label: desc.name,
        processorType: procType,
        bypassed: false,
        params: getDefaultParamsForRoute(procType, 'insert'),
      });
      conn.processorSlotIds.push(slotId);
      engine.updateUniversalRouting(next);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleToggleChannelInsertBypass = useCallback(
    (slotId: string) => {
      const slot = engine
        .getSnapshot()
        .universalRouting.processorSlots.find((s) => s.id === slotId);
      if (!slot || slot.processorType === 'bypass') return;
      engine.updateUniversalSlotParams(slotId, {}, !slot.bypassed);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleReorderChannelInsert = useCallback(
    (channelIndex: number, slotId: string, delta: -1 | 1) => {
      const chNum = channelIndex + 1;
      const pointId = `ch-${chNum}:post-preamp`;
      const next = cloneUniversalRoutingConfig(engine.getSnapshot().universalRouting);
      const conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
      const list = conn?.processorSlotIds;
      if (!list) return;
      const idx = list.indexOf(slotId);
      const targetIdx = idx + delta;
      if (idx < 0 || targetIdx < 0 || targetIdx >= list.length) return;
      const tmp = list[idx];
      list[idx] = list[targetIdx];
      list[targetIdx] = tmp;
      engine.updateUniversalRouting(next);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleRemoveChannelInsert = useCallback(
    (channelIndex: number, slotId: string) => {
      const chNum = channelIndex + 1;
      const pointId = `ch-${chNum}:post-preamp`;
      const next = cloneUniversalRoutingConfig(engine.getSnapshot().universalRouting);
      const conn = next.connections.find((c) => c.type === 'insert' && c.sourceNodeId === pointId);
      if (conn?.processorSlotIds) {
        conn.processorSlotIds = conn.processorSlotIds.filter((id) => id !== slotId);
      }
      if (slotId === `slot-ch${chNum}-access`) {
        const legacy = next.processorSlots.find((s) => s.id === slotId);
        if (legacy) {
          legacy.processorType = 'bypass';
          legacy.bypassed = false;
          legacy.params = {};
        }
      } else {
        next.processorSlots = next.processorSlots.filter((s) => s.id !== slotId);
      }
      engine.updateUniversalRouting(next);
      setEditingSlotTarget((prev) => (prev?.slotId === slotId ? null : prev));
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChannelFxSendChange = useCallback(
    (
      channelIndex: number,
      busId: 'fx-bus-1' | 'fx-bus-2',
      patch: { gain?: number; insertTap?: SendInsertTap }
    ) => {
      const chNum = channelIndex + 1;
      const srcId = `ch-${chNum}`;
      const currentRouting = engine.getSnapshot().universalRouting;
      const existing = currentRouting.connections.find(
        (c) => c.type === 'send' && c.sourceNodeId === srcId && c.destinationNodeId === busId
      );
      if (existing) {
        const nextGain = patch.gain ?? existing.params.gain;
        engine.updateUniversalConnectionParams(existing.id, {
          enabled: nextGain > 0.005,
          gain: nextGain,
          preFader: true,
          ...(patch.insertTap !== undefined ? { insertTap: patch.insertTap } : {}),
        });
        refreshSnapshot();
        return;
      }

      const next = cloneUniversalRoutingConfig(currentRouting);
      const gain = patch.gain ?? 0;
      next.connections.push({
        id: `conn-send-ch${chNum}-${busId}-${Date.now()}`,
        type: 'send',
        sourceNodeId: srcId,
        destinationNodeId: busId,
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: gain > 0.005,
        virtualExternal: true,
        params: {
          gain,
          pan: 0,
          preFader: true,
          insertTap: patch.insertTap ?? 'post-fx2',
        },
      });
      engine.updateUniversalRouting(next);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeMasterFxProcessor = useCallback(
    (busId: 'fx-bus-1' | 'fx-bus-2', processorType: UniversalProcessorType) => {
      if (processorType !== 'bypass' && !isProcessorCompatibleWithFormat(processorType, 'stereo')) {
        return;
      }
      const next = cloneUniversalRoutingConfig(engine.getSnapshot().universalRouting);
      const bus = next.buses.find((b) => b.id === busId);
      if (!bus) return;
      const desc = getProcessorDescriptor(processorType);
      const isBypassSelection = processorType === 'bypass';

      let slot = bus.insertSlotIds[0]
        ? next.processorSlots.find((s) => s.id === bus.insertSlotIds[0])
        : undefined;
      if (!slot) {
        const slotId = busId === 'fx-bus-1' ? 'slot-fx1-reverb' : 'slot-fx2-delay';
        slot = {
          id: slotId,
          label: desc.name,
          processorType,
          bypassed: isBypassSelection,
          params: getDefaultParamsForRoute(processorType, 'parallel-fx'),
        };
        next.processorSlots.push(slot);
        bus.insertSlotIds.unshift(slotId);
      } else {
        slot.processorType = processorType;
        slot.label = desc.name;
        slot.bypassed = isBypassSelection;
        slot.params = getDefaultParamsForRoute(processorType, 'parallel-fx');
      }

      engine.updateUniversalRouting(next);
      if (isBypassSelection && slot) {
        const bypassedSlotId = slot.id;
        setEditingSlotTarget((prev) => (prev?.slotId === bypassedSlotId ? null : prev));
      }
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleToggleMasterFxBypass = useCallback(
    (busId: 'fx-bus-1' | 'fx-bus-2') => {
      const routing = engine.getSnapshot().universalRouting;
      const bus = routing.buses.find((b) => b.id === busId);
      const slotId = bus?.insertSlotIds[0];
      const slot = slotId ? routing.processorSlots.find((s) => s.id === slotId) : undefined;
      if (!slot || slot.processorType === 'bypass') return;
      engine.updateUniversalSlotParams(slot.id, {}, !slot.bypassed);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleEditMasterFx = useCallback(
    (busId: 'fx-bus-1' | 'fx-bus-2') => {
      const routing = engine.getSnapshot().universalRouting;
      const bus = routing.buses.find((b) => b.id === busId);
      const slotId = bus?.insertSlotIds[0];
      if (!slotId) return;
      setEditingSlotTarget({
        slotId,
        routeLabel:
          busId === 'fx-bus-1'
            ? 'MASTER · FX A COMPARTIDO (ESTÉREO)'
            : 'MASTER · FX B COMPARTIDO (ESTÉREO)',
        routeKind: 'parallel-fx',
      });
    },
    [engine]
  );

  const channelHandlers = useMemo(
    () =>
      [0, 1, 2, 3].map((idx) => ({
        onOpenFx: () => handleFocusChannelFx(idx),
        onSelectSlotProcessor: (slotId: string, procType: UniversalProcessorType) =>
          handleSelectChannelSlotProcessor(idx, slotId, procType),
        onSwapPostEq: () => handleSwapChannelPostEqInserts(idx),
        onAddInsert: (procType: UniversalProcessorType) => handleAddChannelInsert(idx, procType),
        onToggleInsertBypass: (slotId: string) => handleToggleChannelInsertBypass(slotId),
        onReorderInsert: (slotId: string, delta: -1 | 1) =>
          handleReorderChannelInsert(idx, slotId, delta),
        onRemoveInsert: (slotId: string) => handleRemoveChannelInsert(idx, slotId),
        onEditInsertSlot: (slotId: string) => {
          const chNum = idx + 1;
          const routing = engine.getSnapshot().universalRouting;
          const preConn = routing.connections.find(
            (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-preamp`
          );
          const postConn = routing.connections.find(
            (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-eq`
          );
          let routeLabel = `CANAL ${chNum} · INSERT MONO`;
          if (preConn?.processorSlotIds?.includes(slotId) || slotId === `slot-ch${chNum}-access`) {
            routeLabel = `CANAL ${chNum} · INSERT INPUT (MONO)`;
          } else if (postConn?.processorSlotIds) {
            const pIdx = postConn.processorSlotIds.indexOf(slotId);
            if (pIdx === 0) routeLabel = `CANAL ${chNum} · INSERT POST EQ 1 (MONO)`;
            else if (pIdx === 1) routeLabel = `CANAL ${chNum} · INSERT POST EQ 2 (MONO)`;
          }
          setEditingSlotTarget({
            slotId,
            routeLabel,
            routeKind: 'insert',
          });
        },
        onFxSendChange: (
          busId: 'fx-bus-1' | 'fx-bus-2',
          patch: { gain?: number; insertTap?: SendInsertTap }
        ) => handleChannelFxSendChange(idx, busId, patch),
        onChange: (next: ChannelMixerState) => {
          engine.updateChannel(idx, next);
          refreshSnapshot();
        },
        onAudioInputChange: async (deviceId: string, inputChannel: 1 | 2 | 3 | 4) => {
          setRecordingError(null);
          await engine.setChannelAudioInput(idx, deviceId, inputChannel);
          refreshSnapshot();
        },
        onAccessInsertChange: (ins: UniversalProcessorType) => {
          engine.setChannelAccessInsert(idx, ins);
          refreshSnapshot();
        },
        onImportAudioFile: async (file: File) => {
          setRecordingError(null);
          try {
            const decoded = await engine.decodeAudioFileForChannelImport(file);
            const sourceCh = (idx + 1) as 1 | 2 | 3 | 4;
            if (decoded.numberOfChannels <= 1) {
              if (engine.hasChannelRecordedAudio(idx as 0 | 1 | 2 | 3)) {
                setImportDialogState({
                  mode: 'mono-overwrite',
                  targetChannel: sourceCh,
                  decoded,
                });
              } else {
                engine.importDecodedMonoToChannel(idx as 0 | 1 | 2 | 3, decoded);
                refreshSnapshot();
              }
              return;
            }

            const otherChannels = ([1, 2, 3, 4] as const).filter((ch) => ch !== sourceCh);
            const preferredEmpty =
              otherChannels.find((ch) => !engine.hasChannelRecordedAudio((ch - 1) as 0 | 1 | 2 | 3)) ??
              otherChannels[0];
            setImportDialogState({
              mode: 'stereo',
              leftChannel: sourceCh,
              rightChannel: preferredEmpty,
              decoded,
            });
          } catch (err) {
            setRecordingError(
              err instanceof Error
                ? err.message
                : `No se pudo importar el archivo "${file.name}".`
            );
          }
        },
      })),
    [
      engine,
      handleAddChannelInsert,
      handleChannelFxSendChange,
      handleFocusChannelFx,
      handleRemoveChannelInsert,
      handleReorderChannelInsert,
      handleSelectChannelSlotProcessor,
      handleSwapChannelPostEqInserts,
      handleToggleChannelInsertBypass,
      refreshSnapshot,
    ]
  );

  const handleToggleDbx = useCallback(
    (enabled: boolean) => {
      engine.setDbxEnabled(enabled);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeRecordingMode = useCallback(
    (mode: RecordingMode) => {
      engine.setRecordingMode(mode);
      setRecordingError(null);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleConnectMicrophone = useCallback(async () => {
    setRecordingError(null);
    await engine.connectMicrophone();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  // Poll pre-fader input levels lightly (~10 Hz) ONLY when at least one channel monitors mic/line/line or direct input
  const hasAnyMicLineChannel = session.mixer.channels.some(
    (c) =>
      isExternalChannelInput(c.inputSelect) ||
      (Boolean(c.monitorEnabled) && c.monitorSource === 'input')
  );
  useEffect(() => {
    if (!hasAnyMicLineChannel && !snapshot.micConnected) {
      setInputSignalLevels([0, 0, 0, 0]);
      return;
    }
    const timer = window.setInterval(() => {
      const next = engine.getChannelInputSignalLevels();
      setInputSignalLevels((prev) =>
        prev[0] === next[0] && prev[1] === next[1] && prev[2] === next[2] && prev[3] === next[3]
          ? prev
          : next
      );
    }, 100);
    return () => window.clearInterval(timer);
  }, [engine, hasAnyMicLineChannel, snapshot.micConnected]);

  const handleTriggerSynthNote = useCallback(
    async (freq: number) => {
      await engine.triggerTestSynthNote(freq, 0.45);
    },
    [engine]
  );

  const handleResetCounter = useCallback(() => {
    engine.resetZeroCounter();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleZeroReturn = useCallback(() => {
    engine.zeroReturn();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleChangePitch = useCallback(
    (frac: number) => {
      engine.setPitch(frac);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeFormulation = useCallback(
    (formId: 'tdk-sa' | 'maxell-udxl-ii') => {
      engine.setCassetteFormulation(formId);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleSeekMeters = useCallback(
    (targetMeters: number) => {
      engine.seekToMeters(targetMeters);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handlePlay = useCallback(async () => {
    setRecordingError(null);
    await engine.play();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleStop = useCallback(() => {
    setRecordingError(null);
    engine.stop();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handlePause = useCallback(() => {
    engine.pause();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleRewind = useCallback(() => {
    engine.rewind();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleFastForward = useCallback(() => {
    engine.fastForward();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleRecordReady = useCallback(() => {
    void handleRecordAction('ready');
  }, [handleRecordAction]);

  const handleRecordOrPunchIn = useCallback(() => {
    const curState = engine.getSnapshot().session.transport.state;
    const kind = curState === 'RECORD' || curState === 'PLAY' ? 'punch' : 'record';
    void handleRecordAction(kind);
  }, [engine, handleRecordAction]);

  const handleToggleLoop = useCallback(() => {
    engine.toggleLoop();
    refreshSnapshot();
  }, [engine, refreshSnapshot]);

  const handleSetLoopIn = useCallback(
    (meters: number | null) => {
      engine.setLoopInMeters(meters);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleSetLoopOut = useCallback(
    (meters: number | null) => {
      engine.setLoopOutMeters(meters);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleClearLoop = useCallback(() => {
    engine.setLoopPoints(null, null);
    refreshSnapshot();
  }, [engine, refreshSnapshot]);


  const handleChangeMonitoringMode = useCallback(
    (mode: MonitoringMode) => {
      engine.setMonitoringMode(mode);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeMasterFader = useCallback(
    (val: number) => {
      engine.setMasterFader(val);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeAuxReturnGain = useCallback(
    (val: number) => {
      engine.setAuxReturnGain(val);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleToggleAuxLoopback = useCallback(
    (enabled: boolean) => {
      engine.setAuxLoopback(enabled);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangePhonesLevel = useCallback(
    (val: number) => {
      engine.setPhonesLevel(val);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleChangeRouting = useCallback(
    (next: UniversalRoutingGraphConfig) => {
      engine.updateUniversalRouting(next);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleUpdateSlotParams = useCallback(
    (slotId: string, params: Record<string, number>, bypassed?: boolean) => {
      engine.updateUniversalSlotParams(slotId, params, bypassed);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleUpdateConnectionParams = useCallback(
    (
      connId: string,
      patch: {
        enabled?: boolean;
        gain?: number;
        pan?: number;
        preFader?: boolean;
        insertTap?: SendInsertTap;
        chainBypassed?: boolean;
      }
    ) => {
      engine.updateUniversalConnectionParams(connId, patch);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleUpdateReturnState = useCallback(
    (
      retId: string,
      patch: {
        volume?: number;
        pan?: number;
        mute?: boolean;
        solo?: boolean;
        chainBypassed?: boolean;
      }
    ) => {
      engine.updateUniversalReturnState(retId, patch);
      refreshSnapshot();
    },
    [engine, refreshSnapshot]
  );

  const handleOpenAdvancedMatrix = useCallback(() => {
    setOpenDialog('routing');
  }, []);

  const resolvedRouting = useMemo(
    () =>
      hardwareConfig.recording.resolveRouting(
        session.recordingMode,
        session.mixer.channels,
        snapshot.availablePhysicalInputs
      ),
    [hardwareConfig.recording, session.recordingMode, session.mixer.channels, snapshot.availablePhysicalInputs]
  );

  const isTrackArmed = (trackIdx: number): boolean =>
    resolvedRouting.armedTrackIndices.includes(trackIdx as 0 | 1 | 2 | 3);

  const hasTestSynthChannel = session.mixer.channels.some(
    (c) => c.audioInputDeviceId === 'test-synth'
  );

  const connectedDeviceSummary = useMemo(() => {
    const connectedReal = snapshot.audioInputDevices.find((d) => !d.isVirtual && d.connected);
    if (!connectedReal) return null;
    return `${connectedReal.label} (${connectedReal.channelCount} ch)`;
  }, [snapshot.audioInputDevices]);

  const hasCustomPreOrEq = session.mixer.channels.some(
    (ch) =>
      (ch.preampModelId ?? activeMachineId) !== activeMachineId ||
      (ch.eqModelId ?? activeMachineId) !== activeMachineId
  );
  const activeEqTopologies = new Set(
    session.mixer.channels.map(
      (ch) =>
        resolveEqualizerModuleConfig(ch.eqModelId ?? activeMachineId, hardwareConfig.equalizer)
          .config.topology
    )
  );
  const faceplateEqBadge =
    activeEqTopologies.size > 1
      ? 'PRE/EQ MIXTO'
      : activeEqTopologies.has('two-band-shelving')
        ? 'BAXANDALL ±10dB'
        : 'PARAMÉTRICO ±15dB';

  return (
    <div
      className={`min-h-screen case-backdrop flex flex-col ${chassisThemeClass}`}
    >
      {/* Unified Compact Header: C.A.S.E. v1.0 + Active Machine + Machine Switcher + Nav + CTA */}
      <header
        style={{
          backgroundColor: 'var(--case-header-bg)',
          borderColor: 'var(--case-border)',
          color: 'var(--case-ink)',
        }}
        className="border-b-[1.5px] px-2.5 py-0.5 flex flex-wrap lg:flex-nowrap items-center justify-between gap-1.5"
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="flex flex-col leading-none shrink-0">
            <h1
              style={{ color: 'var(--case-ink)' }}
              className="font-display font-bold text-[13px] tracking-wider whitespace-nowrap"
            >
              C.A.S.E. v1.0
            </h1>
            <span
              style={{ color: 'var(--case-ink-muted)' }}
              className="hidden 2xl:block text-[7.5px] font-mono tracking-tight whitespace-nowrap"
            >
              Classic Analog Studio Emulator
            </span>
          </div>

          {/* Active Session Portastudio + In-App Machine Switcher */}
          <div className="flex items-center gap-1 shrink-0">
            <span
              data-testid="active-session-machine-label"
              style={{
                backgroundColor: 'var(--case-panel-2)',
                borderColor: 'var(--case-border)',
                color: 'var(--case-ink)',
              }}
              className="border rounded-[4px] px-1.5 py-0.5 text-[10px] font-display font-bold tracking-wider whitespace-nowrap"
              title="Modelo activo para esta sesión"
            >
              {activeMachineMenuLabel}
            </span>
            <select
              aria-label="Cambiar portaestudio"
              data-testid="machine-switcher-select"
              value=""
              onChange={(e) => {
                const targetId = e.target.value as MachineId;
                if (!targetId || targetId === activeMachineId) return;
                handleSwitchMachine(targetId);
              }}
              title="Cambiar entre portaestudios conservando la sesión y arquitectura aislada de cada modelo"
              className="case-select px-1.5 py-0.5 text-[9.5px] font-sans font-semibold whitespace-nowrap cursor-pointer"
            >
              <option value="" disabled>
                Cambiar portaestudio
              </option>
              {availableMachines.map((entry) => (
                <option key={entry.machineId} value={entry.machineId}>
                  {formatChronologicalMachineMenuLabel(entry)}
                  {entry.machineId === activeMachineId ? ' (activo)' : ''}
                </option>
              ))}
            </select>
          </div>

          <div
            style={{ color: 'var(--case-ink-muted)' }}
            className="hidden xl:flex items-center gap-1 text-[9px] font-mono tabular-nums min-w-0 truncate"
          >
            <span className="truncate max-w-[92px]">
              {session.productionMetadata?.title || cassette.shellState.label}
            </span>
            <span aria-hidden="true">·</span>
            <span>{cassette.lengthCode}</span>
            <span aria-hidden="true">·</span>
            <span>{speedText}</span>
            <span aria-hidden="true">·</span>
            <span className="whitespace-nowrap">48kHz/24b</span>
          </div>
        </div>

        <nav
          aria-label="Navegación principal"
          style={{ color: 'var(--case-ink)' }}
          className="hidden md:flex items-center gap-2 xl:gap-2.5 text-[10.5px] font-semibold"
        >
          <button
            type="button"
            onClick={() => setOpenDialog('cassettes')}
            className="hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Cassettes y Sesiones
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('bounce')}
            className="hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Bounce
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('routing')}
            className="hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Ruteo Avanzado
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('audit')}
            className="hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Auditoría Cinta
          </button>
          <button
            type="button"
            onClick={() => setOpenDialog('diagnostics')}
            className="hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Diagnóstico
          </button>
        </nav>

        <button
          type="button"
          onClick={() => setOpenDialog('mixdown')}
          className="case-drawn-btn-accent px-2 py-0.5 text-[10.5px] font-display font-bold whitespace-nowrap shrink-0 cursor-pointer"
        >
          Exportar Mixdown
        </button>
      </header>

      {/* Mobile secondary actions */}
      <div
        style={{
          backgroundColor: 'var(--case-bridge)',
          borderColor: 'var(--case-border)',
          color: 'var(--case-ink)',
        }}
        className="flex md:hidden items-center justify-between gap-3 border-b px-3 py-1.5 text-[11px] font-semibold overflow-x-auto"
      >
        <button
          type="button"
          onClick={() => setOpenDialog('cassettes')}
          className="hover:underline whitespace-nowrap shrink-0 cursor-pointer"
        >
          Sesiones
        </button>
        <button
          type="button"
          onClick={() => setOpenDialog('bounce')}
          className="hover:underline whitespace-nowrap shrink-0 cursor-pointer"
        >
          Bounce
        </button>
        <button
          type="button"
          onClick={() => setOpenDialog('routing')}
          className="hover:underline whitespace-nowrap shrink-0 cursor-pointer"
        >
          Matriz FX
        </button>
        <button
          type="button"
          onClick={() => setOpenDialog('audit')}
          className="hover:underline whitespace-nowrap shrink-0 cursor-pointer"
        >
          Auditoría
        </button>
        <button
          type="button"
          onClick={() => setOpenDialog('diagnostics')}
          className="hover:underline whitespace-nowrap shrink-0 cursor-pointer"
        >
          Diagnóstico
        </button>
      </div>

      {/* Tablet/Mobile Panel Switcher */}
      <div className="lg:hidden px-3 pt-2">
        <div className="case-well grid grid-cols-4 gap-1 p-1">
          {(
            [
              { id: 'mixer', label: 'Mixer 1–4' },
              { id: 'transport', label: 'Cassette' },
              { id: 'master', label: 'Master' },
              { id: 'fx', label: 'Rack FX' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setMobileTab(t.id)}
              style={
                mobileTab === t.id
                  ? {
                      backgroundColor: 'var(--case-accent)',
                      color: 'var(--case-accent-ink)',
                    }
                  : { color: 'var(--case-well-muted)' }
              }
              className="py-1.5 text-[11px] font-display font-bold rounded-[3px] whitespace-nowrap cursor-pointer"
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Single-Screen Console Chassis */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-1.5 py-1 flex items-stretch">
        <div className="case-chassis w-full flex overflow-hidden">
          {/* Left Wood / Drawn Side Cheek */}
          <div
            style={{ borderColor: 'var(--case-border)' }}
            className="hidden sm:block w-2.5 machine-cheek border-r-[1.5px] shrink-0"
          />

          {/* Console Interior: Upper 2-Column Hardware Console + Lower Integrated Universal FX Rack */}
          <div className="flex-1 flex flex-col min-w-0">
            <div className="grid grid-cols-1 lg:grid-cols-[588px_1fr] xl:grid-cols-[596px_1fr] 2xl:grid-cols-[620px_1fr] min-w-0 flex-1">
              {/* LEFT ZONE: Machine Faceplate 4-Channel Mixer */}
              <div
                style={{ borderColor: 'var(--case-border)' }}
                className={`machine-faceplate border-b-[1.5px] lg:border-b-0 lg:border-r-[1.5px] overflow-x-auto flex flex-col ${
                  mobileTab === 'mixer' ? 'flex' : 'hidden lg:flex'
                }`}
              >
                <div
                  style={{
                    backgroundColor: 'var(--case-faceplate-header)',
                    color: 'var(--case-faceplate-header-ink)',
                    borderBottomColor: 'var(--case-faceplate-stripe)',
                  }}
                  className="px-2 py-0.5 border-b-[2px] flex items-center justify-between gap-2 text-[9px] font-mono shrink-0"
                >
                  <span className="font-bold truncate">
                    {isTeac144
                      ? `${hardwareConfig.identity.shortName} · MEZCLADOR 4 CANALES`
                      : `${hardwareConfig.identity.shortName} · SECCIÓN DE MEZCLA`}
                  </span>
                  <div className="flex items-center gap-2">
                    {hasCustomPreOrEq && (
                      <button
                        type="button"
                        onClick={handleRestoreFactoryModules}
                        aria-label="Restaurar módulos PRE y EQ originales"
                        title={`Restaurar PRE y EQ originales de fábrica de ${hardwareConfig.identity.shortName} en los 4 canales`}
                        className="case-drawn-btn px-1.5 py-0 text-[8.5px] font-mono font-bold whitespace-nowrap cursor-pointer"
                      >
                        PRE/EQ fábrica
                      </button>
                    )}
                    <span style={{ color: 'var(--case-accent-2)' }} className="whitespace-nowrap font-bold">
                      {faceplateEqBadge}
                      {' · '}
                      {hardwareConfig.noiseReduction.system === 'dolby-b' ? 'DOLBY B' : 'DBX II'}
                      {' · '}
                      {session.recordingMode === 'sync' ? 'SYNC' : '4 CH REC'}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-4 min-w-[580px] flex-1">
                  {session.mixer.channels.map((ch, idx) => (
                    <ChannelStrip244
                      key={ch.id}
                      channelIndex={idx}
                      state={ch}
                      allChannels={session.mixer.channels}
                      recordingMode={session.recordingMode}
                      availablePhysicalInputs={snapshot.availablePhysicalInputs}
                      audioInputDevices={snapshot.audioInputDevices}
                      hasEnumeratedAudioDevices={snapshot.hasEnumeratedAudioDevices}
                      inputSignalPresent={inputSignalLevels[idx] > 0.008}
                      inputSignalLevel={inputSignalLevels[idx]}
                      inputMeter={telemetry.channelMeters[idx].input}
                      subscribeLiveTelemetry={subscribeLiveTelemetry}
                      masterFaderZero={session.mixer.masterFader <= 0.01}
                      accessInsert={snapshot.accessInserts[idx]}
                      inputInsertSlot={channelInputInsertSlots[idx]}
                      postEqInsertSlots={channelPostEqSlotLists[idx]}
                      fxSendA={channelFxSends[idx].fxA}
                      fxSendB={channelFxSends[idx].fxB}
                      overloadLedLit={telemetry.channelOverloadLeds[idx]}
                      isArmedForRec={isTrackArmed(idx)}
                      isActivelyRecording={
                        session.transport.state === 'RECORD' && isTrackArmed(idx)
                      }
                      hasRecordedAudio={session.tracks[idx].recordings.length > 0}
                      hardwareConfig={hardwareConfig}
                      activeFxCount={channelFxCounts[idx]}
                      onOpenChannelFx={channelHandlers[idx].onOpenFx}
                      onSelectChannelSlotProcessor={channelHandlers[idx].onSelectSlotProcessor}
                      onSwapPostEqInserts={channelHandlers[idx].onSwapPostEq}
                      onAddInsert={channelHandlers[idx].onAddInsert}
                      onToggleInsertBypass={channelHandlers[idx].onToggleInsertBypass}
                      onReorderInsert={channelHandlers[idx].onReorderInsert}
                      onRemoveInsert={channelHandlers[idx].onRemoveInsert}
                      onEditInsertSlot={channelHandlers[idx].onEditInsertSlot}
                      onFxSendChange={channelHandlers[idx].onFxSendChange}
                      onChange={channelHandlers[idx].onChange}
                      onAudioInputChange={channelHandlers[idx].onAudioInputChange}
                      onDetectAudioDevices={handleConnectMicrophone}
                      onRecordingConflict={setRecordingError}
                      onAccessInsertChange={channelHandlers[idx].onAccessInsertChange}
                      onImportAudioFile={channelHandlers[idx].onImportAudioFile}
                    />
                  ))}
                </div>
              </div>

              {/* RIGHT ZONE: Meter Bridge + Cassette Deck + Transport/Master Side-by-Side + Universal FX Dock */}
              <div
                style={{ backgroundColor: 'var(--case-shell)' }}
                className={`p-1 flex-col gap-1 min-w-0 justify-between ${
                  mobileTab === 'mixer' ? 'hidden lg:flex' : 'flex'
                }`}
              >
                <div
                  className={`flex flex-col gap-1 ${
                    mobileTab === 'transport' ? 'flex' : 'hidden lg:flex'
                  }`}
                >
                  <MeterBridge244
                    telemetry={telemetry}
                    subscribeLiveTelemetry={subscribeLiveTelemetry}
                    dbxEnabled={session.mixer.dbxGlobalEnabled}
                    recordingMode={session.recordingMode}
                    micConnected={snapshot.micConnected}
                    connectedDeviceSummary={connectedDeviceSummary}
                    availablePhysicalInputs={snapshot.availablePhysicalInputs}
                    hasTestSynthChannel={hasTestSynthChannel}
                    audioInputError={snapshot.audioInputError}
                    hardwareConfig={hardwareConfig}
                    channels={session.mixer.channels}
                    transportState={session.transport.state}
                    onToggleDbx={handleToggleDbx}
                    onChangeRecordingMode={handleChangeRecordingMode}
                    onConnectMicrophone={handleConnectMicrophone}
                    onDismissAudioInputError={() => {
                      engine.clearAudioInputError();
                      refreshSnapshot();
                    }}
                    onTriggerSynthNote={handleTriggerSynthNote}
                  />

                  <CassetteBay244
                    cassette={cassette}
                    transport={session.transport}
                    reelGeometry={reelGeometry}
                    subscribeLiveTelemetry={subscribeLiveTelemetry}
                    tracks={session.tracks}
                    signalActivity={snapshot.trackSignalActivity}
                    loop={snapshot.loop}
                    loopError={snapshot.loopError}
                    hardwareConfig={hardwareConfig}
                    onResetCounter={handleResetCounter}
                    onZeroReturn={handleZeroReturn}
                    onChangePitch={handleChangePitch}
                    onChangeFormulation={handleChangeFormulation}
                    onSeekMeters={handleSeekMeters}
                    onSetLoopIn={handleSetLoopIn}
                    onSetLoopOut={handleSetLoopOut}
                    onClearLoop={handleClearLoop}
                  />
                </div>

                <div
                  className={`grid-cols-1 lg:grid-cols-[1.03fr_0.97fr] gap-1 items-stretch ${
                    mobileTab === 'transport' || mobileTab === 'master' ? 'grid' : 'hidden lg:grid'
                  }`}
                >
                  <div
                    className={
                      mobileTab === 'transport' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
                    }
                  >
                    <TransportPanel244
                      transport={session.transport}
                      pedalArmed={snapshot.pedalArmed}
                      recordingError={recordingError}
                      loopEnabled={snapshot.loop.enabled}
                      loopError={snapshot.loopError}
                      hardwareConfig={hardwareConfig}
                      onPlay={handlePlay}
                      onStop={handleStop}
                      onPause={handlePause}
                      onRewind={handleRewind}
                      onFastForward={handleFastForward}
                      onRecordReady={handleRecordReady}
                      onRecordOrPunchIn={handleRecordOrPunchIn}
                      onToggleLoop={handleToggleLoop}
                    />
                  </div>

                  <div
                    className={
                      mobileTab === 'master' ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
                    }
                  >
                    <MasterCuePanel244
                      monitoringMode={session.monitoringMode}
                      masterFader={session.mixer.masterFader}
                      auxReturnGain={snapshot.auxReturnGain}
                      auxLoopback={snapshot.auxLoopback}
                      phonesLevel={snapshot.phonesLevel}
                      hardwareConfig={hardwareConfig}
                      masterFxA={masterFxA}
                      masterFxB={masterFxB}
                      masterFxAReturn={masterFxAReturn}
                      masterFxBReturn={masterFxBReturn}
                      onChangeMasterFxProcessor={handleChangeMasterFxProcessor}
                      onToggleMasterFxBypass={handleToggleMasterFxBypass}
                      onEditMasterFx={handleEditMasterFx}
                      onUpdateMasterFxReturn={handleUpdateReturnState}
                      onChangeMonitoringMode={handleChangeMonitoringMode}
                      onChangeMasterFader={handleChangeMasterFader}
                      onChangeAuxReturnGain={handleChangeAuxReturnGain}
                      onToggleAuxLoopback={handleToggleAuxLoopback}
                      onChangePhonesLevel={handleChangePhonesLevel}
                    />
                  </div>
                </div>

                <div
                  ref={fxDockRef}
                  className={mobileTab === 'fx' ? 'block' : 'hidden lg:block'}
                >
                  <UniversalFxDock
                    routing={snapshot.universalRouting}
                    machineProfile={snapshot.machineProfile}
                    selectedTarget={fxDockTarget}
                    expandTrigger={fxDockExpandTick}
                    onSelectTarget={setFxDockTarget}
                    onChangeRouting={handleChangeRouting}
                    onUpdateSlotParams={handleUpdateSlotParams}
                    onUpdateConnectionParams={handleUpdateConnectionParams}
                    onUpdateReturnState={handleUpdateReturnState}
                    onEditSlot={(slotId, routeLabel, routeKind) =>
                      setEditingSlotTarget({ slotId, routeLabel, routeKind })
                    }
                    onOpenAdvancedMatrix={handleOpenAdvancedMatrix}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Right Wood / Drawn Side Cheek */}
          <div
            style={{ borderColor: 'var(--case-border)' }}
            className="hidden sm:block w-2.5 machine-cheek border-l-[1.5px] shrink-0"
          />
        </div>
      </main>

      {/* Secondary Modals */}
      <Suspense fallback={null}>
        {confirmEraseState.open && (
          <ConfirmFourChEraseModal
            open
            message={confirmEraseState.message}
            onCancel={() => setConfirmEraseState((prev) => ({ ...prev, open: false }))}
            onConfirmEraseAndRecord={() => {
              const action = confirmEraseState.pendingAction;
              setConfirmEraseState((prev) => ({ ...prev, open: false }));
              void handleRecordAction(action, true);
            }}
          />
        )}

        {importDialogState && (
          <AudioImportAssignmentDialog
            state={importDialogState}
            tracksHasAudio={[
              engine.hasChannelRecordedAudio(0),
              engine.hasChannelRecordedAudio(1),
              engine.hasChannelRecordedAudio(2),
              engine.hasChannelRecordedAudio(3),
            ]}
            onSelectRightChannel={(rightCh) => {
              setImportDialogState((prev) =>
                prev && prev.mode === 'stereo' && rightCh !== prev.leftChannel
                  ? { ...prev, rightChannel: rightCh }
                  : prev
              );
            }}
            onCancel={() => setImportDialogState(null)}
            onConfirm={() => {
              const current = importDialogState;
              if (!current) return;
              if (current.mode === 'mono-overwrite') {
                engine.importDecodedMonoToChannel(
                  (current.targetChannel - 1) as 0 | 1 | 2 | 3,
                  current.decoded
                );
                setImportDialogState(null);
                refreshSnapshot();
                return;
              }
              const res = engine.importDecodedStereoToChannels(
                (current.leftChannel - 1) as 0 | 1 | 2 | 3,
                (current.rightChannel - 1) as 0 | 1 | 2 | 3,
                current.decoded
              );
              if (!res.ok) {
                setRecordingError(res.error ?? 'Error al asignar canales estéreo.');
                return;
              }
              setImportDialogState(null);
              refreshSnapshot();
            }}
          />
        )}

        {openDialog === 'bounce' && (
          <BounceDialog
            open
            tracks={session.tracks}
            recordingMode={session.recordingMode}
            history={session.history}
            hardwareConfig={hardwareConfig}
            onClose={() => setOpenDialog(null)}
            onExecuteBounce={(sources, target) => {
              const res = engine.bounceTracks(sources, target);
              refreshSnapshot();
              return res;
            }}
          />
        )}

        {openDialog === 'mixdown' && (
          <MixdownDialog
            open
            hardwareConfig={hardwareConfig}
            onClose={() => setOpenDialog(null)}
            onRenderMixdown={(deviceUsed) => {
              const res = engine.renderStereoMixdown(deviceUsed);
              refreshSnapshot();
              return res;
            }}
            onReRecordExternalToTracks={(support, pair) => {
              const res = engine.importExternalMixdownToTrackPair(support, pair);
              refreshSnapshot();
              return res;
            }}
          />
        )}

        {openDialog === 'cassettes' && (
          <CassetteSessionDialog
            open
            currentSession={session}
            currentCassette={cassette}
            hardwareConfig={hardwareConfig}
            getCurrentCassetteBundle={() => engine.getCassetteBundle()}
            exportCurrentCassetteJson={() => engine.exportPortableCassetteJson()}
            onClose={() => setOpenDialog(null)}
            onInsertNewBlankCassette={(params) => {
              engine.insertNewBlankCassette(params);
              refreshSnapshot();
            }}
            onInsertCassetteBundle={(bundle) => {
              const res = engine.insertCassetteBundle(bundle);
              refreshSnapshot();
              return res;
            }}
            onLoadFullSession={(sess, bundle) => {
              engine.loadFullSession(sess, bundle);
              refreshSnapshot();
            }}
            onResetToDemo={() => {
              engine.resetToDemoCassette();
              refreshSnapshot();
            }}
          />
        )}

        {openDialog === 'audit' && (
          <TechnicalAuditDialog
            open
            cassette={cassette}
            currentPositionMeters={session.transport.positionMeters}
            hardwareConfig={snapshot.hardwareConfig}
            onClose={() => setOpenDialog(null)}
            onSimulateStorageAging={(years, tempC, humidityPct) => {
              const res = engine.simulateStorageAging(years, tempC, humidityPct);
              refreshSnapshot();
              return res;
            }}
            onAddPhysicalDefect={(params) => {
              engine.addPhysicalDefectAtCurrentPosition(params);
              refreshSnapshot();
            }}
            onRemovePhysicalDefect={(id) => {
              engine.removePhysicalDefect(id);
              refreshSnapshot();
            }}
          />
        )}

        {openDialog === 'routing' && (
          <UniversalRoutingDialog
            open
            routing={snapshot.universalRouting}
            machineProfile={snapshot.machineProfile}
            telemetry={telemetry}
            subscribeLiveTelemetry={subscribeLiveTelemetry}
            channels={session.mixer.channels}
            recordingMode={session.recordingMode}
            onClose={() => setOpenDialog(null)}
            onChangeRouting={handleChangeRouting}
            onUpdateSlotParams={handleUpdateSlotParams}
            onUpdateConnectionParams={handleUpdateConnectionParams}
            onUpdateReturnState={handleUpdateReturnState}
            onResetRouting={() => {
              engine.resetUniversalRouting();
              refreshSnapshot();
            }}
          />
        )}

        {openDialog === 'diagnostics' && (() => {
          void diagnosticsTick;
          return (
            <ConnectionDiagnosticDialog
              open
              diagnostics={engine.getConnectionDiagnostics()}
              onClose={() => setOpenDialog(null)}
              onRefresh={() => {
                void engine.refreshAudioInputDevices().then(() => {
                  setDiagnosticsTick((t) => t + 1);
                });
              }}
              onConnectAudioDevice={async () => {
                await handleConnectMicrophone();
                setDiagnosticsTick((t) => t + 1);
              }}
            />
          );
        })()}
      </Suspense>

      <ProcessorEditModal
        open={Boolean(editingSlotTarget && editingSlot)}
        slot={editingSlot}
        target={editingSlotTarget}
        onUpdateSlotParams={handleUpdateSlotParams}
        onClose={() => setEditingSlotTarget(null)}
      />
    </div>
  );
};

export default App;
