import type { ThoughtData, ThoughtEdge, ThoughtNode } from '../types';
import { COLORS } from './constants';
import { placeNewNodes } from './layout';

export type DispatchTask = { id: string; prompt: string; dependencies: string[]; modelId?: string };
export type DispatchStatus = 'pending' | 'running' | 'completed' | 'failed' | 'blocked';
export type DispatchTaskState = { id: string; status: DispatchStatus; output?: string; childId?: string };
type TaskBinding = NonNullable<ThoughtData['nativeDispatch']>;
const bindingOf = (node: ThoughtNode) => node.data.nativeDispatch;

/** Append native cards and structural wires without repositioning the existing canvas.
 * These are normal thought nodes, not paradigm prompt steps: planning never auto-runs them. */
export function appendDispatchGraph(nodes: ThoughtNode[], edges: ThoughtEdge[], rootId: string, runId: string, tasks: DispatchTask[]) {
  const root = nodes.find(n => n.id === rootId);
  if (!root) throw new Error('Dispatch source node missing');
  if (tasks.length < 1 || tasks.length > 8) throw new Error('Invalid dispatch task count');
  const pending = new Map(tasks.map(task => [task.id, task]));
  if (pending.size !== tasks.length) throw new Error('Duplicate dispatch task');
  const ordered: DispatchTask[] = [];
  const posted = new Set<string>();
  while (pending.size) {
    const ready = [...pending.values()].filter(task => task.dependencies.every(id => posted.has(id)));
    if (!ready.length) throw new Error('Invalid dispatch dependencies');
    for (const task of ready) {
      ordered.push(task);
      posted.add(task.id);
      pending.delete(task.id);
    }
  }
  const idOf = (id: string) => `dispatch:${runId}:${id}`;
  const existing = new Set(nodes.map(n => n.id));
  if (ordered.some(t => existing.has(idOf(t.id)))) throw new Error('Dispatch already exists');
  const cards: ThoughtNode[] = ordered.map(task => {
    const data: ThoughtData = {
      question: task.prompt, response: '', responses: [], responseIndex: -1,
      isCollapsed: false, isEditing: false, isEditingResponse: false, isLoading: false,
      tokenCount: 0, highlights: [], highlightMode: 'tag', roleMode: 'inherit',
      attachments: [], excludedAttachmentIds: [], includedAttachmentIds: [],
      isRoot: false, isBranch: false,
      nativeDispatch: { runId, taskId: task.id, status: 'pending', modelId: task.modelId } satisfies TaskBinding,
    };
    return { id: idOf(task.id), type: 'thought', position: { ...root.position }, dragHandle: '.drag-handle', data };
  });
  const wires: ThoughtEdge[] = ordered.flatMap(task => {
    const target = idOf(task.id);
    const sources = task.dependencies.length ? task.dependencies.map(idOf) : [rootId];
    return [...new Set(sources)].map(source => ({
      id: `edge-${source}-${target}`, source, target, sourceHandle: 'continue', targetHandle: 'top',
      type: 'smoothstep', style: { stroke: COLORS.accent, strokeWidth: 2 },
      markerEnd: { type: 'arrowclosed', color: COLORS.accent, width: 18, height: 18 }, data: {},
    }));
  });
  const nextEdges = [...edges, ...wires];
  return { nodes: placeNewNodes([...nodes, ...cards], nextEdges, cards.map(n => n.id)), edges: nextEdges };
}

/** Project snapshots only onto cards belonging to this exact run. */
export function applyDispatchSnapshot(nodes: ThoughtNode[], runId: string, snapshot: DispatchTaskState[]): ThoughtNode[] {
  const updates = new Map(snapshot.map(s => [s.id, s]));
  return nodes.map(node => {
    const binding = bindingOf(node);
    if (!binding || binding.runId !== runId) return node;
    const task = updates.get(binding.taskId);
    if (!task || ['completed', 'failed', 'blocked'].includes(binding.status)) return node;
    if (binding.status === 'running' && task.status === 'pending') return node;
    if (binding.childId && task.childId && binding.childId !== task.childId) return node;
    const childId = task.childId ?? binding.childId;
    const response = task.status === 'completed' ? task.output?.trim() : undefined;
    if (task.status === 'completed' && !response) return node;
    return {
      ...node,
      data: {
        ...node.data, nativeDispatch: { ...binding, status: task.status, childId } satisfies TaskBinding,
        isLoading: task.status === 'running',
        ...(response ? { response, responses: [response], responseIndex: 0 } : {}),
      },
    };
  });
}
