// In-memory execution core. The host adapter and canvas own authentication,
// persistence, approval UI, and the actual child-session lifecycle.
export function prepareDispatch(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > 8) throw new Error('Expected 1–8 tasks');
  const definitions = new Map();
  for (const task of tasks) {
    const { id, prompt, dependencies = [] } = task ?? {};
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(id) || definitions.has(id)) throw new Error('Invalid or duplicate task id');
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 12000) throw new Error('Invalid task prompt');
    if (!Array.isArray(dependencies) || dependencies.length > 7 || new Set(dependencies).size !== dependencies.length) throw new Error('Invalid dependencies');
    definitions.set(id, { id, prompt: prompt.trim(), dependencies: [...dependencies], ...(typeof task.modelId === "string" ? { modelId: task.modelId } : {}) });
  }
  const checked = new Set();
  const visiting = new Set();
  function check(id) {
    if (checked.has(id)) return;
    if (visiting.has(id)) throw new Error('Cyclic dependencies');
    const task = definitions.get(id);
    if (!task) throw new Error('Unknown dependency');
    visiting.add(id);
    task.dependencies.forEach(check);
    visiting.delete(id);
    checked.add(id);
  }
  definitions.forEach(task => check(task.id));
  return [...definitions.values()];
}

export function stageDispatch(tasks, execute, { concurrency = 2 } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) throw new Error('Invalid concurrency');
  const plan = prepareDispatch(tasks);
  const states = new Map(plan.map(({ id }) => [id, { id, status: 'pending' }]));
  let completion;
  const snapshot = () => plan.map(({ id, dependencies }) => ({ ...states.get(id), dependencies: [...dependencies] }));
  async function run() {
    const live = new Map();
    while (true) {
      for (const task of plan) {
        const state = states.get(task.id);
        if (state.status !== 'pending') continue;
        const parents = task.dependencies.map(id => states.get(id));
        if (parents.some(p => p.status === 'failed' || p.status === 'blocked')) {
          state.status = 'blocked';
          continue;
        }
        if (live.size >= concurrency || !parents.every(p => p.status === 'completed')) continue;
        state.status = 'running';
        live.set(task.id, Promise.resolve().then(() => execute({
          ...task,
          dependencies: [...task.dependencies],
          inputs: parents.map(({ id, output }) => ({ id, output })),
        })).then(result => {
          if (typeof result?.output !== 'string' || !result.output.trim()) throw new Error('Empty task result');
          state.output = result.output;
          state.status = 'completed';
        }).catch(() => {
          state.status = 'failed';
        }).finally(() => live.delete(task.id)));
      }
      if (live.size) await Promise.race(live.values());
      else if (!snapshot().some(s => s.status === 'pending')) return snapshot();
    }
  }
  return { snapshot, confirm: () => completion ??= Promise.resolve().then(run) };
}
