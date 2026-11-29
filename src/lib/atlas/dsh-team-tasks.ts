export interface TeamViewTask {
  id: string;
  subject: string;
  state: string;
  assignee: string;
  dependencies: readonly string[];
}

export function layoutTeamTasks(tasks: readonly TeamViewTask[]) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const prerequisites = (task: TeamViewTask) => [...new Set(task.dependencies)].filter(id => id !== task.id && byId.has(id));
  const depths = new Map<string, number>();
  const unresolved = new Map(byId);
  while (unresolved.size) {
    let progressed = false;
    for (const [id, task] of unresolved) {
      const parents = prerequisites(task);
      if (!parents.every(parent => depths.has(parent))) continue;
      depths.set(id, Math.max(-1, ...parents.map(parent => depths.get(parent)!)) + 1);
      unresolved.delete(id);
      progressed = true;
    }
    if (!progressed) break;
  }
  const fallbackDepth = Math.max(-1, ...depths.values()) + 1;
  const rows = new Map<number, number>();
  const nodes = [...byId.values()].map(task => {
    const column = depths.get(task.id) ?? fallbackDepth;
    const row = rows.get(column) ?? 0;
    rows.set(column, row + 1);
    return { ...task, x: column * 290, y: row * 88 + 40 };
  });
  const edges = [...byId.values()].flatMap(task => prerequisites(task).map(from => ({ from, to: task.id })));
  return { nodes, edges, width: (Math.max(0, ...rows.keys()) + 1) * 290 - 60, height: 40 + Math.max(1, ...rows.values()) * 88 };
}
