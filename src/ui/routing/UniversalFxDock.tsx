import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  getDefaultParamsForRoute,
  getMonoInsertCatalog,
  getProcessorDescriptor,
  getStereoMasterCatalog,
  isProcessorCompatibleWithFormat,
  UniversalProcessorDescriptor,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { MachineCapabilityProfile } from '../../machines/Machine';
import {
  cloneUniversalRoutingConfig,
  ProcessorRackSlotConfig,
  RoutingConnection,
  SendInsertTap,
  UniversalRoutingGraphConfig,
} from '../../routing/UniversalRoutingTypes';
import { ensureThreeChannelInsertSlots } from '../../routing/UniversalRoutingEngine';

export type FxDockTarget = 'ch-1' | 'ch-2' | 'ch-3' | 'ch-4' | 'master' | 'sends' | 'inserts';

interface UniversalFxDockProps {
  routing: UniversalRoutingGraphConfig;
  machineProfile: MachineCapabilityProfile;
  selectedTarget: FxDockTarget;
  defaultExpanded?: boolean;
  expandTrigger?: number;
  onSelectTarget: (target: FxDockTarget) => void;
  onChangeRouting: (next: UniversalRoutingGraphConfig) => void;
  onUpdateSlotParams: (
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ) => void;
  onUpdateConnectionParams: (
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: SendInsertTap;
      chainBypassed?: boolean;
    }
  ) => void;
  onUpdateReturnState: (
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ) => void;
  onEditSlot?: (
    slotId: string,
    routeLabel: string,
    routeKind: 'insert' | 'parallel-fx'
  ) => void;
  onOpenAdvancedMatrix: () => void;
}

const MONO_CATEGORY_ORDER: Array<{
  key: UniversalProcessorDescriptor['category'];
  label: string;
}> = [
  { key: 'eq', label: 'Ecualizadores (Mono)' },
  { key: 'filter', label: 'Filtros (Mono)' },
  { key: 'dynamics', label: 'Dinámica (Mono)' },
  { key: 'saturation', label: 'Saturación / Overdrive (Mono)' },
  { key: 'modulation', label: 'Modulación (Mono)' },
  { key: 'time', label: 'Delay (Mono)' },
];

const STEREO_CATEGORY_ORDER: Array<{
  key: UniversalProcessorDescriptor['category'];
  label: string;
}> = [
  { key: 'time', label: 'Delay / Reverb (Estéreo)' },
  { key: 'modulation', label: 'Modulación (Estéreo)' },
  { key: 'spatial', label: 'Imagen Espacial (Estéreo)' },
  { key: 'eq', label: 'Ecualización (Estéreo)' },
  { key: 'filter', label: 'Filtros (Estéreo)' },
  { key: 'dynamics', label: 'Dinámica (Estéreo)' },
  { key: 'saturation', label: 'Saturación / Color (Estéreo)' },
];

let dockUid = 1;
function nextDockId(prefix: string): string {
  dockUid += 1;
  return `${prefix}-${Date.now()}-${dockUid}`;
}

export const UniversalFxDock: React.FC<UniversalFxDockProps> = React.memo(({
  routing,
  machineProfile,
  selectedTarget,
  defaultExpanded = false,
  expandTrigger,
  onSelectTarget,
  onChangeRouting,
  onUpdateSlotParams,
  onUpdateReturnState,
  onEditSlot,
  onOpenAdvancedMatrix,
}) => {
  const [collapsed, setCollapsed] = useState(!defaultExpanded);
  const [masterPendingProc, setMasterPendingProc] = useState<UniversalProcessorType>('studio-compressor');
  const [fxAddProcMap, setFxAddProcMap] = useState<Record<string, UniversalProcessorType>>({});
  const prevTargetRef = useRef<FxDockTarget>(selectedTarget);
  const prevExpandTriggerRef = useRef<number | undefined>(expandTrigger);

  useEffect(() => {
    if (prevTargetRef.current !== selectedTarget) {
      if (selectedTarget.startsWith('ch-') || selectedTarget === 'inserts') {
        setCollapsed(false);
      }
      prevTargetRef.current = selectedTarget;
    }
  }, [selectedTarget]);

  useEffect(() => {
    if (expandTrigger !== undefined && expandTrigger > 0 && prevExpandTriggerRef.current !== expandTrigger) {
      setCollapsed(false);
      prevExpandTriggerRef.current = expandTrigger;
    }
  }, [expandTrigger]);

  const monoCatalog = useMemo(() => getMonoInsertCatalog(), []);
  const monoGroups = useMemo(
    () =>
      MONO_CATEGORY_ORDER.map((cat) => ({
        ...cat,
        items: monoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
      })).filter((g) => g.items.length > 0),
    [monoCatalog]
  );

  const stereoCatalog = useMemo(() => getStereoMasterCatalog(), []);
  const stereoGroups = useMemo(
    () =>
      STEREO_CATEGORY_ORDER.map((cat) => ({
        ...cat,
        items: stereoCatalog.filter((p) => p.category === cat.key && p.type !== 'bypass'),
      })).filter((g) => g.items.length > 0),
    [stereoCatalog]
  );

  const effectiveTab: 'inserts' | 'sends' | 'master' =
    selectedTarget === 'master'
      ? 'master'
      : selectedTarget === 'inserts' || selectedTarget.startsWith('ch-')
      ? 'inserts'
      : 'sends';

  const channelInsertGroups = useMemo(
    () =>
      [1, 2, 3, 4].map((chNum) => {
        const preConn = routing.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-preamp`
        );
        const postConn = routing.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-eq`
        );
        const findSlot = (sid: string | undefined, fallbackLabel: string): ProcessorRackSlotConfig =>
          (sid && routing.processorSlots.find((s) => s.id === sid)) || {
            id: sid ?? `slot-ch${chNum}-${fallbackLabel}`,
            label: fallbackLabel,
            processorType: 'bypass',
            bypassed: false,
            params: {},
          };
        const inputSlot = findSlot(
          preConn?.processorSlotIds?.[0] ?? `slot-ch${chNum}-access`,
          `CH ${chNum} · Insert Input`
        );
        const postEq1 = findSlot(
          postConn?.processorSlotIds?.[0] ?? `slot-ch${chNum}-posteq-1`,
          `CH ${chNum} · Insert Post EQ 1`
        );
        const postEq2 = findSlot(
          postConn?.processorSlotIds?.[1] ?? `slot-ch${chNum}-posteq-2`,
          `CH ${chNum} · Insert Post EQ 2`
        );
        return {
          chNum,
          inputSlot,
          postEq1,
          postEq2,
        };
      }),
    [routing.connections, routing.processorSlots]
  );

  const activeChannelInsertCount = useMemo(() => {
    let n = 0;
    for (const g of channelInsertGroups) {
      if (g.inputSlot.processorType !== 'bypass' && !g.inputSlot.bypassed) n++;
      if (g.postEq1.processorType !== 'bypass' && !g.postEq1.bypassed) n++;
      if (g.postEq2.processorType !== 'bypass' && !g.postEq2.bypassed) n++;
    }
    return n;
  }, [channelInsertGroups]);

  const fxReturnItems = useMemo(() => {
    const primaryIds = ['return-1', 'return-2'];
    const returns = routing.returns.filter((r) => primaryIds.includes(r.id));
    return returns.length > 0 ? returns : routing.returns.slice(0, 2);
  }, [routing.returns]);

  const masterInsertConn: RoutingConnection | undefined = useMemo(
    () =>
      routing.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
      ),
    [routing.connections]
  );

  const masterSlots: ProcessorRackSlotConfig[] = useMemo(() => {
    if (!masterInsertConn?.processorSlotIds) return [];
    return masterInsertConn.processorSlotIds
      .map((id) => routing.processorSlots.find((s) => s.id === id))
      .filter((s): s is ProcessorRackSlotConfig => Boolean(s))
      .filter((s) => s.processorType !== 'bypass');
  }, [masterInsertConn, routing.processorSlots]);

  const activeMasterSlotCount = useMemo(
    () => (masterInsertConn?.chainBypassed ? 0 : masterSlots.filter((s) => !s.bypassed).length),
    [masterInsertConn?.chainBypassed, masterSlots]
  );

  const cloneRouting = (): UniversalRoutingGraphConfig => cloneUniversalRoutingConfig(routing);

  const handleAddMasterProcessor = (procType: UniversalProcessorType) => {
    const next = cloneRouting();
    const desc = getProcessorDescriptor(procType);
    const slotId = nextDockId('slot-master');
    next.processorSlots.push({
      id: slotId,
      label: desc.name,
      processorType: procType,
      bypassed: false,
      params: getDefaultParamsForRoute(procType, 'insert'),
    });
    let conn = next.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
    );
    const pointMeta = machineProfile.insertionPoints.find((p) => p.id === 'master:master-bus');
    if (!conn) {
      conn = {
        id: nextDockId('conn-insert-master'),
        type: 'insert',
        sourceNodeId: 'master:master-bus',
        destinationNodeId: 'master:master-bus',
        signalType: 'insert-chain',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: pointMeta?.virtualExternal ?? true,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [],
      };
      next.connections.push(conn);
    }
    if (!conn.processorSlotIds) conn.processorSlotIds = [];
    conn.processorSlotIds.push(slotId);
    conn.enabled = true;
    onChangeRouting(next);
  };

  const handleReorderMasterSlot = (slotId: string, delta: -1 | 1) => {
    const next = cloneRouting();
    const conn = next.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
    );
    const list = conn?.processorSlotIds;
    if (!list) return;
    const index = list.indexOf(slotId);
    const targetIdx = index + delta;
    if (index < 0 || targetIdx < 0 || targetIdx >= list.length) return;
    const tmp = list[index];
    list[index] = list[targetIdx];
    list[targetIdx] = tmp;
    onChangeRouting(next);
  };

  const handleRemoveMasterSlot = (slotId: string) => {
    const next = cloneRouting();
    const conn = next.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
    );
    if (conn?.processorSlotIds) {
      conn.processorSlotIds = conn.processorSlotIds.filter((id) => id !== slotId);
    }
    const stillUsed =
      next.connections.some((c) => c.processorSlotIds?.includes(slotId)) ||
      next.buses.some((b) => b.insertSlotIds.includes(slotId)) ||
      next.returns.some((r) => r.insertSlotIds.includes(slotId));
    if (!stillUsed) {
      next.processorSlots = next.processorSlots.filter((s) => s.id !== slotId);
    }
    onChangeRouting(next);
  };

  const handleToggleMasterChainBypass = () => {
    const next = cloneRouting();
    const conn = next.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
    );
    if (conn) {
      conn.chainBypassed = !conn.chainBypassed;
      onChangeRouting(next);
    }
  };

  const handleChangeBusSlotType = (
    busId: string,
    slotId: string,
    nextType: UniversalProcessorType
  ) => {
    const next = cloneRouting();
    const slot = next.processorSlots.find((s) => s.id === slotId);
    if (!slot) return;
    const desc = getProcessorDescriptor(nextType);
    const isParallel = busId === 'fx-bus-1' || busId === 'fx-bus-2';
    slot.processorType = nextType;
    slot.label = desc.name;
    slot.bypassed = nextType === 'bypass';
    slot.params =
      nextType === 'bypass'
        ? {}
        : getDefaultParamsForRoute(nextType, isParallel ? 'parallel-fx' : 'insert');
    onChangeRouting(next);
  };

  const handleAddFxBusSlot = (busId: string, procType: UniversalProcessorType) => {
    if (procType === 'bypass') return;
    const next = cloneRouting();
    const desc = getProcessorDescriptor(procType);
    const slotId = nextDockId('slot-bus');
    next.processorSlots.push({
      id: slotId,
      label: desc.name,
      processorType: procType,
      bypassed: false,
      params: getDefaultParamsForRoute(procType, 'parallel-fx'),
    });
    const bus = next.buses.find((b) => b.id === busId);
    if (bus) {
      if (bus.insertSlotIds.length === 1) {
        const onlySlot = next.processorSlots.find((s) => s.id === bus.insertSlotIds[0]);
        if (onlySlot && onlySlot.processorType === 'bypass') {
          onlySlot.processorType = procType;
          onlySlot.label = desc.name;
          onlySlot.bypassed = false;
          onlySlot.params = getDefaultParamsForRoute(procType, 'parallel-fx');
          next.processorSlots.pop();
          onChangeRouting(next);
          return;
        }
      }
      bus.insertSlotIds.push(slotId);
    }
    onChangeRouting(next);
  };

  const handleSelectChannelInsertSlotType = (
    chNum: number,
    pointSuffix: 'post-preamp' | 'post-eq',
    slotId: string,
    nextType: UniversalProcessorType
  ) => {
    if (nextType !== 'bypass' && !isProcessorCompatibleWithFormat(nextType, 'mono')) return;
    const next = ensureThreeChannelInsertSlots(cloneRouting(), machineProfile);
    const desc = getProcessorDescriptor(nextType);
    let slot = next.processorSlots.find((s) => s.id === slotId);
    if (!slot) {
      slot = {
        id: slotId,
        label: desc.name,
        processorType: nextType,
        bypassed: false,
        params: getDefaultParamsForRoute(nextType, 'insert'),
      };
      next.processorSlots.push(slot);
    } else {
      slot.processorType = nextType;
      slot.label = desc.name;
      slot.bypassed = false;
      slot.params = getDefaultParamsForRoute(nextType, 'insert');
    }
    const pointId = `ch-${chNum}:${pointSuffix}`;
    const conn = next.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === pointId
    );
    if (conn) {
      conn.enabled = true;
      conn.chainBypassed = false;
      if (!conn.processorSlotIds) conn.processorSlotIds = [];
      if (!conn.processorSlotIds.includes(slotId)) conn.processorSlotIds.push(slotId);
    }
    onChangeRouting(next);
  };

  const handleSwapChannelPostEq = (chNum: number) => {
    const next = ensureThreeChannelInsertSlots(cloneRouting(), machineProfile);
    const conn = next.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-eq`
    );
    if (!conn?.processorSlotIds || conn.processorSlotIds.length < 2) return;
    const tmp = conn.processorSlotIds[0];
    conn.processorSlotIds[0] = conn.processorSlotIds[1];
    conn.processorSlotIds[1] = tmp;
    onChangeRouting(next);
  };

  const handleRemoveFxBusSlot = (busId: string, slotId: string) => {
    const next = cloneRouting();
    const bus = next.buses.find((b) => b.id === busId);
    if (!bus) return;
    if (bus.insertSlotIds.length <= 1) {
      const slot = next.processorSlots.find((s) => s.id === slotId);
      if (slot) {
        slot.processorType = 'bypass';
        slot.label = 'Bypass (Directo)';
        slot.bypassed = true;
        slot.params = {};
      }
      onChangeRouting(next);
      return;
    }
    bus.insertSlotIds = bus.insertSlotIds.filter((id) => id !== slotId);
    next.processorSlots = next.processorSlots.filter((s) => s.id !== slotId);
    onChangeRouting(next);
  };

  const renderCompactSlotRow = (
    slot: ProcessorRackSlotConfig,
    idx: number,
    routeLabel: string,
    routeKind: 'insert' | 'parallel-fx',
    onTypeChange: (nextType: UniversalProcessorType) => void,
    onDelete?: () => void,
    onUp?: () => void,
    onDown?: () => void
  ) => {
    const desc = getProcessorDescriptor(slot.processorType);
    return (
      <div
        key={slot.id}
        className={`case-panel px-2 py-1 flex items-center justify-between gap-1.5 ${
          slot.bypassed ? 'opacity-65' : ''
        }`}
      >
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <span
            style={{ color: 'var(--case-ink-muted)' }}
            className="text-[9px] font-mono tabular-nums shrink-0"
          >
            {String(idx + 1).padStart(2, '0')}
          </span>
          <select
            aria-label={`Procesador ${routeLabel} ranura ${idx + 1}`}
            value={slot.processorType}
            onChange={(e) => onTypeChange(e.target.value as UniversalProcessorType)}
            className="case-select min-w-0 flex-1 max-w-[210px] px-1.5 py-0 text-[9.5px] font-mono cursor-pointer"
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
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {onUp && (
            <button
              type="button"
              aria-label="Mover procesador arriba"
              onClick={onUp}
              className="case-drawn-btn px-1 py-0 text-[9px] font-mono cursor-pointer"
            >
              ↑
            </button>
          )}
          {onDown && (
            <button
              type="button"
              aria-label="Mover procesador abajo"
              onClick={onDown}
              className="case-drawn-btn px-1 py-0 text-[9px] font-mono cursor-pointer"
            >
              ↓
            </button>
          )}
          {onEditSlot && slot.processorType !== 'bypass' && (
            <button
              type="button"
              onClick={() => onEditSlot(slot.id, routeLabel, routeKind)}
              title={`Abrir ventana de edición de ${desc.name}`}
              className="case-drawn-btn px-1.5 py-0 text-[9px] font-mono font-bold cursor-pointer"
            >
              Editar
            </button>
          )}
          {slot.processorType !== 'bypass' && (
            <button
              type="button"
              onClick={() => onUpdateSlotParams(slot.id, {}, !slot.bypassed)}
              className={`${
                slot.bypassed ? 'case-drawn-btn' : 'case-drawn-btn-accent'
              } px-1.5 py-0 text-[9px] font-mono font-bold cursor-pointer`}
            >
              {slot.bypassed ? 'BYP' : 'ON'}
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              aria-label="Quitar procesador"
              onClick={onDelete}
              style={{ color: 'var(--case-danger)' }}
              className="case-drawn-btn px-1.5 py-0 text-[9px] font-mono font-bold cursor-pointer"
            >
              ×
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <section
      aria-label="Rack FX Estéreo y Retornos Master"
      style={{ borderColor: 'var(--case-border)' }}
      className="machine-bridge rounded-[4px] border-[1.5px] px-2 py-[3px] flex flex-col gap-1"
    >
      {/* Compact Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span
            style={{ color: 'var(--case-ink)' }}
            className="text-[10px] font-display font-bold tracking-wider whitespace-nowrap"
          >
            RACK FX
          </span>

          {/* Quick Summary Chips for FX A & FX B when collapsed or always handy */}
          {fxReturnItems.map((ret, rIdx) => {
            const busId = ret.sourceBusId;
            const label = rIdx === 0 ? 'FX A' : 'FX B';
            const bus = routing.buses.find((b) => b.id === busId);
            const firstSlot = bus?.insertSlotIds
              .map((sid) => routing.processorSlots.find((s) => s.id === sid))
              .find((s): s is ProcessorRackSlotConfig => Boolean(s));
            const active = firstSlot && !firstSlot.bypassed && firstSlot.processorType !== 'bypass';
            const procName = firstSlot ? getProcessorDescriptor(firstSlot.processorType).name : 'Bypass';
            return (
              <div
                key={ret.id}
                className="case-well flex items-center gap-1 px-1.5 py-[1px] text-[9px] font-mono"
              >
                <span style={{ color: 'var(--case-accent)' }} className="font-bold">
                  {label}:
                </span>
                <span
                  style={{ color: active ? 'var(--case-ink)' : 'var(--case-well-muted)' }}
                  className="truncate max-w-[125px]"
                  title={procName}
                >
                  {active ? procName : 'Bypass'}
                </span>
                <span
                  style={{ color: 'var(--case-ink-muted)' }}
                  className="tabular-nums text-[8.5px]"
                >
                  ({Math.round(ret.volume * 100)}%)
                </span>
                {onEditSlot && firstSlot && firstSlot.processorType !== 'bypass' && (
                  <button
                    type="button"
                    data-testid={`rack-${rIdx === 0 ? 'fxa' : 'fxb'}-edit-btn`}
                    onClick={() =>
                      onEditSlot(firstSlot.id, `MASTER · ${label} COMPARTIDO (ESTÉREO)`, 'parallel-fx')
                    }
                    className="case-drawn-btn px-1 py-0 text-[8px] font-bold cursor-pointer leading-tight"
                  >
                    Ed.
                  </button>
                )}
              </div>
            );
          })}

          {!collapsed && (
            <div role="tablist" aria-label="Vistas Rack FX" className="case-well flex items-center gap-0.5 p-0.5">
              <button
                type="button"
                role="tab"
                data-testid="rack-tab-inserts"
                aria-selected={effectiveTab === 'inserts'}
                onClick={() => onSelectTarget('inserts')}
                style={
                  effectiveTab === 'inserts'
                    ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                    : { color: 'var(--case-well-muted)' }
                }
                className="px-1.5 py-0 text-[9px] font-mono font-bold rounded-[2px] cursor-pointer"
              >
                Inserts Mono ({activeChannelInsertCount})
              </button>
              <button
                type="button"
                role="tab"
                data-testid="rack-tab-master-fx"
                aria-selected={effectiveTab === 'sends'}
                onClick={() => onSelectTarget('sends')}
                style={
                  effectiveTab === 'sends'
                    ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                    : { color: 'var(--case-well-muted)' }
                }
                className="px-1.5 py-0 text-[9px] font-mono font-bold rounded-[2px] cursor-pointer"
              >
                Master FX A / B
              </button>
              <button
                type="button"
                role="tab"
                data-testid="rack-tab-master-lr"
                aria-selected={effectiveTab === 'master'}
                onClick={() => onSelectTarget('master')}
                style={
                  effectiveTab === 'master'
                    ? { backgroundColor: 'var(--case-accent)', color: 'var(--case-accent-ink)' }
                    : { color: 'var(--case-well-muted)' }
                }
                className="px-1.5 py-0 text-[9px] font-mono font-bold rounded-[2px] cursor-pointer"
              >
                Master L/R ({activeMasterSlotCount})
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            data-testid="rack-fx-toggle-btn"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((prev) => !prev)}
            className="case-drawn-btn px-2 py-0.5 text-[9.5px] font-mono font-bold cursor-pointer whitespace-nowrap"
          >
            {collapsed ? 'Expandir Rack FX' : 'Compactar'}
          </button>
          <button
            type="button"
            onClick={onOpenAdvancedMatrix}
            className="case-drawn-btn px-2 py-0.5 text-[9.5px] font-mono font-semibold whitespace-nowrap cursor-pointer"
          >
            Matriz Avanzada
          </button>
        </div>
      </div>

      {/* Expanded Body: Per-Channel Mono Inserts | Shared Master Stereo FX A/B | Master Bus L/R Inserts */}
      {!collapsed && (
        <div
          style={{ borderColor: 'var(--case-border-muted)' }}
          className="pt-1 border-t"
        >
          {effectiveTab === 'inserts' ? (
            <div className="flex flex-col gap-1 max-h-[165px] overflow-y-auto pr-0.5">
              <div
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9px] font-mono flex items-center justify-between px-1"
              >
                <span>INSERTS MONO POR CANAL (INDEPENDIENTES: INSERT INPUT + POST EQ 1 / POST EQ 2)</span>
                <span className="font-bold">100% MONO</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-1.5">
                {channelInsertGroups.map(({ chNum, inputSlot, postEq1, postEq2 }) => {
                  const isFocused = selectedTarget === `ch-${chNum}`;
                  const rows: Array<{
                    badge: string;
                    routeBadge: string;
                    pointSuffix: 'post-preamp' | 'post-eq';
                    slot: ProcessorRackSlotConfig;
                    testIdSuffix: string;
                  }> = [
                    { badge: 'IN', routeBadge: 'INSERT INPUT', pointSuffix: 'post-preamp', slot: inputSlot, testIdSuffix: 'input' },
                    { badge: 'POST EQ 1', routeBadge: 'INSERT POST EQ 1', pointSuffix: 'post-eq', slot: postEq1, testIdSuffix: 'posteq1' },
                    { badge: 'POST EQ 2', routeBadge: 'INSERT POST EQ 2', pointSuffix: 'post-eq', slot: postEq2, testIdSuffix: 'posteq2' },
                  ];
                  return (
                    <div
                      key={chNum}
                      data-testid={`rack-ch${chNum}-card`}
                      style={isFocused ? { borderColor: 'var(--case-accent)' } : undefined}
                      className="case-panel p-1.5 flex flex-col gap-1"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          style={{ color: 'var(--case-ink)' }}
                          className="text-[10px] font-display font-bold"
                        >
                          CANAL {chNum} · MONO
                        </span>
                        <button
                          type="button"
                          data-testid={`rack-ch${chNum}-swap-posteq`}
                          onClick={() => handleSwapChannelPostEq(chNum)}
                          title={`Intercambiar orden INSERT POST EQ 1 ↔ INSERT POST EQ 2 en Canal ${chNum}`}
                          className="case-drawn-btn px-1.5 py-0 text-[8.5px] font-mono font-bold cursor-pointer"
                        >
                          Post EQ 1⇄2
                        </button>
                      </div>

                      {rows.map(({ badge, routeBadge, pointSuffix, slot, testIdSuffix }) => {
                        const hasProc = slot.processorType !== 'bypass';
                        const desc = getProcessorDescriptor(slot.processorType);
                        return (
                          <div key={slot.id} className="flex items-center gap-1 text-[8.5px] font-mono">
                            <span
                              style={{ color: 'var(--case-ink-muted)' }}
                              title={`${routeBadge} (Mono)`}
                              className="w-[54px] shrink-0 font-bold text-[8px]"
                            >
                              {badge}
                            </span>
                            <select
                              aria-label={`Rack CH ${chNum} ${routeBadge}`}
                              data-testid={`rack-ch${chNum}-${testIdSuffix}-select`}
                              value={slot.processorType}
                              onChange={(e) =>
                                handleSelectChannelInsertSlotType(
                                  chNum,
                                  pointSuffix,
                                  slot.id,
                                  e.target.value as UniversalProcessorType
                                )
                              }
                              className="case-select flex-1 min-w-0 px-1 py-0 text-[8.5px] font-mono cursor-pointer"
                            >
                              <option value="bypass">Bypass</option>
                              {monoGroups.map((group) => (
                                <optgroup key={group.key} label={group.label}>
                                  {group.items.map((item) => (
                                    <option key={item.type} value={item.type}>
                                      {item.name}
                                    </option>
                                  ))}
                                </optgroup>
                              ))}
                            </select>
                            {hasProc && onEditSlot && (
                              <button
                                type="button"
                                data-testid={`rack-ch${chNum}-${testIdSuffix}-edit`}
                                onClick={() =>
                                  onEditSlot(slot.id, `CANAL ${chNum} · ${routeBadge} (MONO)`, 'insert')
                                }
                                title={`Editar ${desc.name}`}
                                className="case-drawn-btn px-1 py-0 text-[8px] font-bold cursor-pointer"
                              >
                                Ed.
                              </button>
                            )}
                            {hasProc && (
                              <button
                                type="button"
                                data-testid={`rack-ch${chNum}-${testIdSuffix}-bypass`}
                                onClick={() => onUpdateSlotParams(slot.id, {}, !slot.bypassed)}
                                className={`${
                                  slot.bypassed ? 'case-drawn-btn' : 'case-drawn-btn-accent'
                                } px-1 py-0 text-[8px] font-bold cursor-pointer`}
                              >
                                {slot.bypassed ? 'BYP' : 'ON'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : effectiveTab === 'sends' ? (
            <div className="flex flex-col gap-1 max-h-[165px] overflow-y-auto pr-0.5">
              <div
                style={{ color: 'var(--case-ink-muted)' }}
                className="text-[9px] font-mono flex items-center justify-between px-1"
              >
                <span>PROCESADORES ESTÉREO COMPARTIDOS EN MASTER (SUMA ENVÍOS FX A / FX B DE CANALES)</span>
                <span className="font-bold">ESTÉREO · PARALELO</span>
              </div>
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-1.5">
                {fxReturnItems.map((ret, rIdx) => {
                  const fxName = rIdx === 0 ? 'FX A' : 'FX B';
                  const sourceBus = routing.buses.find((b) => b.id === ret.sourceBusId);
                  const busSlots = (sourceBus?.insertSlotIds ?? [])
                    .map((sid) => routing.processorSlots.find((s) => s.id === sid))
                    .filter((s): s is ProcessorRackSlotConfig => Boolean(s));
                  const addProc =
                    fxAddProcMap[ret.id] ??
                    (rIdx === 0 ? 'studio-plate-reverb' : 'digital-pingpong-delay');

                return (
                  <div key={ret.id} data-testid={`rack-master-${rIdx === 0 ? 'fxa' : 'fxb'}-panel`} className="case-panel p-2 flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span style={{ color: 'var(--case-ink)' }} className="text-[10.5px] font-display font-bold">
                        MASTER {fxName} COMPARTIDO · RETORNO ESTÉREO
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onUpdateReturnState(ret.id, { mute: !ret.mute })}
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
                          } px-1.5 py-0 text-[9px] font-mono font-bold cursor-pointer`}
                        >
                          MUTE
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdateReturnState(ret.id, { solo: !ret.solo })}
                          className={`${
                            ret.solo ? 'case-drawn-btn-accent' : 'case-drawn-btn'
                          } px-1.5 py-0 text-[9px] font-mono font-bold cursor-pointer`}
                        >
                          SOLO
                        </button>
                      </div>
                    </div>

                    {/* Return Level & Pan */}
                    <div className="grid grid-cols-2 gap-2 text-[9.5px] font-mono">
                      <label className="flex flex-col gap-0.5">
                        <span className="flex justify-between">
                          <span style={{ color: 'var(--case-ink-muted)' }}>Nivel Retorno</span>
                          <span style={{ color: 'var(--case-accent)' }} className="font-bold tabular-nums">
                            {Math.round(ret.volume * 100)}%
                          </span>
                        </span>
                        <input
                          type="range"
                          aria-label={`Nivel retorno ${fxName}`}
                          min={0}
                          max={1.4}
                          step={0.02}
                          value={ret.volume}
                          onChange={(e) =>
                            onUpdateReturnState(ret.id, { volume: Number(e.target.value) })
                          }
                          className="case-range w-full h-1.5 cursor-pointer"
                        />
                      </label>
                      <label className="flex flex-col gap-0.5">
                        <span className="flex justify-between">
                          <span style={{ color: 'var(--case-ink-muted)' }}>Panorama</span>
                          <span style={{ color: 'var(--case-accent)' }} className="font-bold tabular-nums">
                            {Math.abs(ret.pan) < 0.04
                              ? 'C'
                              : ret.pan < 0
                              ? `L${Math.round(-ret.pan * 10)}`
                              : `R${Math.round(ret.pan * 10)}`}
                          </span>
                        </span>
                        <input
                          type="range"
                          aria-label={`Panorama retorno ${fxName}`}
                          min={-1}
                          max={1}
                          step={0.05}
                          value={ret.pan}
                          onChange={(e) =>
                            onUpdateReturnState(ret.id, { pan: Number(e.target.value) })
                          }
                          className="case-range w-full h-1.5 cursor-pointer"
                        />
                      </label>
                    </div>

                    {/* Stereo Bus FX Chain */}
                    <div className="flex flex-col gap-1">
                      {busSlots.map((slot, idx) =>
                        renderCompactSlotRow(
                          slot,
                          idx,
                          `MASTER · ${fxName} COMPARTIDO (ESTÉREO)`,
                          'parallel-fx',
                          (nextType) =>
                            handleChangeBusSlotType(sourceBus?.id ?? ret.sourceBusId, slot.id, nextType),
                          sourceBus
                            ? () => handleRemoveFxBusSlot(sourceBus.id, slot.id)
                            : undefined
                        )
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label={`Añadir procesador estéreo a ${fxName}`}
                        value={addProc}
                        onChange={(e) =>
                          setFxAddProcMap((prev) => ({
                            ...prev,
                            [ret.id]: e.target.value as UniversalProcessorType,
                          }))
                        }
                        className="case-select flex-1 px-1.5 py-0.5 text-[9.5px] font-mono"
                      >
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
                      <button
                        type="button"
                        onClick={() =>
                          handleAddFxBusSlot(sourceBus?.id ?? ret.sourceBusId, addProc)
                        }
                        className="case-drawn-btn-accent px-2 py-0.5 text-[9.5px] font-mono font-bold whitespace-nowrap cursor-pointer"
                      >
                        + Añadir {fxName}
                      </button>
                    </div>
                  </div>
                );
              })}
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-1.5 max-h-[140px] overflow-y-auto pr-0.5">
              <div className="case-panel flex flex-wrap items-center justify-between gap-1.5 px-2 py-1">
                <span style={{ color: 'var(--case-accent)' }} className="text-[10px] font-mono font-bold">
                  BUS MASTER L/R · CADENA ESTÉREO
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleToggleMasterChainBypass}
                    style={
                      !masterInsertConn?.chainBypassed
                        ? {
                            backgroundColor: 'var(--case-ok)',
                            color: 'var(--case-ok-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`${
                      masterInsertConn?.chainBypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                    } px-1.5 py-0.5 text-[9px] font-mono font-bold cursor-pointer`}
                  >
                    {masterInsertConn?.chainBypassed ? 'BYPASS' : 'ACTIVA'}
                  </button>
                  <select
                    aria-label="Seleccionar procesador estéreo para Bus Master"
                    value={masterPendingProc}
                    onChange={(e) => setMasterPendingProc(e.target.value as UniversalProcessorType)}
                    className="case-select max-w-[205px] px-1.5 py-0.5 text-[9.5px] font-mono cursor-pointer"
                  >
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
                  <button
                    type="button"
                    onClick={() => handleAddMasterProcessor(masterPendingProc)}
                    className="case-drawn-btn-accent px-2 py-0.5 text-[9.5px] font-mono font-bold cursor-pointer whitespace-nowrap"
                  >
                    + Añadir Master FX
                  </button>
                </div>
              </div>

              {masterSlots.length === 0 ? (
                <div style={{ color: 'var(--case-ink-muted)' }} className="case-panel px-2 py-1.5 text-[10px] font-mono">
                  Sin procesadores activos en Bus Master L/R.
                </div>
              ) : (
                masterSlots.map((slot, idx) =>
                  renderCompactSlotRow(
                    slot,
                    idx,
                    'BUS MASTER L/R (ESTÉREO)',
                    'insert',
                    (nextType) => {
                      const next = cloneRouting();
                      const s = next.processorSlots.find((x) => x.id === slot.id);
                      if (!s) return;
                      s.processorType = nextType;
                      s.label = getProcessorDescriptor(nextType).name;
                      s.bypassed = nextType === 'bypass';
                      s.params = getDefaultParamsForRoute(nextType, 'insert');
                      onChangeRouting(next);
                    },
                    () => handleRemoveMasterSlot(slot.id),
                    idx > 0 ? () => handleReorderMasterSlot(slot.id, -1) : undefined,
                    idx < masterSlots.length - 1 ? () => handleReorderMasterSlot(slot.id, 1) : undefined
                  )
                )
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
});
