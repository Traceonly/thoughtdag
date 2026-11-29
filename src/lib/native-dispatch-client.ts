import { API_BASE } from './constants';
import type { DispatchTask, DispatchTaskState } from './native-dispatch-graph';

export type DispatchSnapshot = {
  id: string;
  phase: 'staged' | 'running' | 'completed' | 'failed';
  tasks: (DispatchTask & DispatchTaskState)[];
};

const base = `${API_BASE}/api/native-dispatch`;
const pathOf = (id: string) => `${base}/${encodeURIComponent(id)}`;

export class DispatchRequestError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Task dispatch request failed (${status})`);
    this.status = status;
  }
}

async function request<T>(path: string, method: string, signal?: AbortSignal, body?: object): Promise<T> {
  const deadline = AbortSignal.timeout(45_000);
  const response = await fetch(path, {
    method, cache: 'no-store', credentials: 'same-origin',
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new DispatchRequestError(response.status);
  return response.json() as Promise<T>;
}

export const stageTaskPlan = (goal: string, signal?: AbortSignal) => request<DispatchSnapshot>(base, 'POST', signal, { goal });
export const readTaskPlan = (id: string, signal?: AbortSignal) => request<DispatchSnapshot>(pathOf(id), 'GET', signal);
export const confirmTaskPlan = (id: string, signal?: AbortSignal) => request<DispatchSnapshot>(`${pathOf(id)}/confirm`, 'POST', signal);
export const discardTaskPlan = (id: string, signal?: AbortSignal) => request<{ discarded: true }>(pathOf(id), 'DELETE', signal);
