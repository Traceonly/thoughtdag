import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../store';
import { useProjects } from '../../store/projects';
import { flushPendingWrites } from '../../lib/persistence';
import { appendDispatchGraph, applyDispatchSnapshot } from '../../lib/native-dispatch-graph';
import { confirmTaskPlan, discardTaskPlan, DispatchRequestError, readTaskPlan, stageTaskPlan, type DispatchSnapshot } from '../../lib/native-dispatch-client';
import { NativeDispatchApproval } from './NativeDispatchApproval';

export const nativeDispatchPreview = import.meta.env.VITE_TD_NATIVE_DISPATCH === '1' && !!import.meta.env.VITE_DSH_BRIDGE;

export function NativeDispatchControl({ nodeId, goal }: { nodeId: string; goal: string }) {
  const run = useStore(s => s.nodes.find(n => n.id === nodeId)?.data.nativeDispatchPlan);
  const canvas = useProjects(s => s.activeId);
  const stageLock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const en = document.documentElement.lang.startsWith('en');
  const tr = (zh: string, english: string) => en ? english : zh;
  const active = () => useProjects.getState().activeId === canvas && !useProjects.getState().switching;
  const update = (id: string, snapshot: DispatchSnapshot) => {
    if (!active() || snapshot.id !== id) return;
    useStore.setState(s => {
      const root = s.nodes.find(n => n.id === nodeId);
      if (root?.data.nativeDispatchPlan?.id !== id) return s;
      const phase = root.data.nativeDispatchPlan.phase;
      if (phase === 'completed' || phase === 'failed' || (phase === 'running' && snapshot.phase === 'staged')) return s;
      return { nodes: applyDispatchSnapshot(s.nodes, id, snapshot.tasks).map(n => n.id === nodeId ? {
        ...n, data: { ...n.data, nativeDispatchPlan: { ...root.data.nativeDispatchPlan!, phase: snapshot.phase } },
      } : n) };
    });
  };
  useEffect(() => {
    if (!run || (run.phase !== 'staged' && run.phase !== 'running')) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let missing = false;
    async function poll() {
      try {
        const snapshot = await readTaskPlan(run!.id, controller.signal);
        if (!controller.signal.aborted) { update(run!.id, snapshot); setError(false); }
      } catch (err) {
        if (!controller.signal.aborted) {
          missing = err instanceof DispatchRequestError && err.status === 404;
          setError(true);
          if (missing) {
            const tasks = useStore.getState().nodes.flatMap(n => n.data.nativeDispatch?.runId === run!.id
              ? [{ id: n.data.nativeDispatch.taskId, status: 'failed' as const }] : []);
            update(run!.id, { id: run!.id, phase: 'failed', tasks: tasks.map(task => ({ ...task, prompt: '', dependencies: [] })) });
          }
        }
      } finally { if (!controller.signal.aborted && !missing) timer = setTimeout(poll, 2000); }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
    // Scope polling to one persisted run and the canvas that owns it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvas, nodeId, run?.id, run?.phase]);

  const stage = async () => {
    if (stageLock.current || !goal.trim() || !active()) return;
    stageLock.current = true;
    setBusy(true);
    setError(false);
    try {
      const before = useStore.getState().nodes.find(n => n.id === nodeId);
      if (!before || before.data.isLoading || before.data.nativeDispatchPlan) return;
      const snapshot = await stageTaskPlan(goal);
      const current = useStore.getState();
      const root = current.nodes.find(n => n.id === nodeId);
      if (!active() || !root || root.data.isLoading || root.data.nativeDispatchPlan || root.data.question !== before.data.question) {
        await discardTaskPlan(snapshot.id);
        return;
      }
      const next = appendDispatchGraph(current.nodes, current.edges, nodeId, snapshot.id, snapshot.tasks);
      current.pushHistory();
      useStore.setState({ ...next, nodes: next.nodes.map(n => n.id === nodeId ? { ...n, data: {
        ...n.data, question: n.data.question || goal.trim(), isEditing: false,
        nativeDispatchPlan: { id: snapshot.id, phase: snapshot.phase, count: snapshot.tasks.length },
      } } : n) });
      useStore.getState().pushHistory();
    } catch { setError(true); }
    finally { stageLock.current = false; setBusy(false); }
  };
  const discard = async (id: string) => {
    await discardTaskPlan(id);
    if (!active()) return;
    useStore.setState(s => {
      if (s.nodes.find(n => n.id === nodeId)?.data.nativeDispatchPlan?.id !== id) return s;
      const removed = new Set(s.nodes.filter(n => n.data.nativeDispatch?.runId === id).map(n => n.id));
      return { nodes: s.nodes.filter(n => !removed.has(n.id)).map(n => n.id === nodeId ? { ...n, data: { ...n.data, nativeDispatchPlan: undefined } } : n),
        edges: s.edges.filter(e => !removed.has(e.source) && !removed.has(e.target)) };
    });
  };
  return <div className="nodrag nopan" onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.preventDefault()} onClick={e => e.stopPropagation()}>
    {!run && <button type="button" disabled={busy || !goal.trim()} className="rounded border border-line px-2 py-1 text-xs text-accent disabled:opacity-40" onClick={() => void stage()}>{busy ? tr('正在拆分…', 'Planning…') : tr('拆成任务', 'Plan tasks')}</button>}
    {run?.phase === 'staged' && <NativeDispatchApproval count={run.count} confirm={async () => {
      await flushPendingWrites();
      if (!active() || useStore.getState().nodes.find(n => n.id === nodeId)?.data.nativeDispatchPlan?.id !== run.id) return;
      update(run.id, await confirmTaskPlan(run.id));
      await flushPendingWrites();
    }} discard={() => discard(run.id)} />}
    {run && run.phase !== 'staged' && <p role="status" className="text-xs text-ink-muted">{run.phase === 'running' ? tr('任务执行中', 'Tasks running') : run.phase === 'completed' ? tr('任务已完成', 'Tasks complete') : tr('任务未完成', 'Tasks incomplete')}</p>}
    {error && <p role="alert" className="text-xs text-red-700">{tr('暂时无法获取任务计划。', 'Task plan unavailable.')}</p>}
  </div>;
}
