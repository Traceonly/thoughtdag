import { randomUUID } from 'node:crypto';
import { prepareDispatch, stageDispatch } from './native-dispatch.js';

/** Process-local run registry. Route ownership must come from the host, never the request body. */
export function createDispatchRuns({ makeExecutor, capacity = 16, retentionMs = 30 * 60_000, now = Date.now }) {
  const runs = new Map();
  function prune() {
    for (const [id, run] of runs) {
      if (run.phase !== 'running' && now() - run.updatedAt >= retentionMs) runs.delete(id);
    }
  }
  const view = run => ({
    id: run.id, phase: run.phase,
    tasks: run.dispatch.snapshot().map(task => ({ ...task, ...run.prompts.get(task.id), ...run.bindings.get(task.id) })),
  });
  const lookup = (owner, id) => {
    prune();
    const run = runs.get(id);
    return owner && run?.owner === owner ? run : undefined;
  };
  return {
    stage(owner, tasks, goal) {
      if (!owner) throw new Error('Missing dispatch owner');
      prune();
      if (runs.size >= capacity) throw new Error('Dispatch capacity reached');
      const id = randomUUID();
      const plan = prepareDispatch(tasks);
      const run = { id, owner, phase: 'staged', updatedAt: now(), bindings: new Map(), prompts: new Map(plan.map(task => [task.id, { prompt: task.prompt, modelId: task.modelId }])) };
      let executor;
      run.dispatch = stageDispatch(plan, async task => {
        executor ??= Promise.resolve().then(() => makeExecutor({ owner, runId: id, goal, onChild: ({ id: taskId, childId, messageId }) => {
          if (run.phase === 'running') run.bindings.set(taskId, { childId, messageId });
        } }));
        return (await executor)(task);
      });
      runs.set(id, run);
      return view(run);
    },
    get(owner, id) {
      const run = lookup(owner, id);
      return run && view(run);
    },
    confirm(owner, id) {
      const run = lookup(owner, id);
      if (!run) return undefined;
      if (run.phase === 'staged') {
        run.phase = 'running';
        const settle = phase => { run.phase = phase; run.updatedAt = now(); };
        void run.dispatch.confirm().then(tasks => settle(tasks.every(task => task.status === 'completed') ? 'completed' : 'failed'), () => settle('failed'));
      }
      return view(run);
    },
    discard(owner, id) {
      const run = lookup(owner, id);
      return run?.phase === 'staged' ? runs.delete(id) : false;
    },
  };
}
