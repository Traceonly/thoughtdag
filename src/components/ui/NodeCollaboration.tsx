import { useEffect, useState } from 'react';
import { Markdown } from '../Markdown';
import type { TeamViewSnapshot } from '../../lib/atlas/dsh-team-relationships';

const enabled = !!import.meta.env.VITE_DSH_BRIDGE;
const zh = () => !document.documentElement.lang.startsWith('en');
const tr = (cn: string, en: string) => zh() ? cn : en;

export function AskTogether({ question, submit }: { question: string; submit: () => void }) {
  if (!enabled) return null;
  const empty = !question.trim();
  return <span title={empty ? tr('请先输入问题', 'Enter a question first') : undefined}><button type="button" disabled={empty} className="nodrag nopan rounded border border-line px-2 py-1 text-xs text-accent disabled:opacity-40" onMouseDown={e => { e.preventDefault(); e.stopPropagation(); }} onClick={e => { e.stopPropagation(); submit(); }}>{tr('协作提问', 'Ask with a team')}</button></span>;
}

type Snapshot = TeamViewSnapshot & { delivery?: { ok?: boolean } };

export function NodeCollaboration({ sessionId, runId }: { sessionId: string; runId?: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      try {
        const response = await fetch(`/plugins/dsh-agent-teams/state?session=${encodeURIComponent(sessionId)}&summary=1`, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]) });
        if (!response.ok) throw Error(String(response.status));
        const { teams } = await response.json() as { teams: Snapshot[] };
        if (!controller.signal.aborted) {
          const team = teams.find(team => team.captainSessionId === sessionId) ?? null;
          setSnapshot(team);
          if (runId && team?.phase === 'running' && team.delivery?.ok === true) {
            const url = `${import.meta.env.VITE_DSH_BRIDGE}/sessions/${encodeURIComponent(sessionId)}/collaboration-result?run=${encodeURIComponent(runId)}`;
            const reply = await fetch(url, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]) });
            if (!reply.ok) throw Error(String(reply.status));
            const { result } = await reply.json();
            if (!controller.signal.aborted) setResult(typeof result === 'string' ? result : null);
          } else setResult(null);
          setFailed(false);
        }
      } catch { if (!controller.signal.aborted) setFailed(true); }
      finally { if (!controller.signal.aborted) timer = window.setTimeout(poll, 3000); }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [sessionId, runId]);
  return <details className="nodrag nopan my-2 rounded border border-line px-2 py-1 text-xs text-ink" onClick={e => e.stopPropagation()}>
    <summary className="cursor-pointer">{tr('节点协作', 'Node collaboration')} · {failed ? tr('团队状态暂不可用', 'Team status unavailable') : !snapshot ? tr('尚未取得团队计划', 'No team plan yet') : snapshot.phase === 'staged' ? tr('待原生审批', 'Awaiting approval') : result ? tr('汇总已就绪', 'Result ready') : snapshot.delivery?.ok ? tr('等待 Lead 汇总', 'Awaiting Lead summary') : tr('查看分工', 'View tasks')}</summary>
    {result && <div className="markdown-body max-h-80 overflow-auto nowheel"><Markdown diagrams="placeholder">{result}</Markdown></div>}
    <ul className="my-1 space-y-1">{snapshot?.tasks?.map(task => <li key={task.id}>{task.subject} · {task.assignee || '—'} · {task.state}{task.dependencies.length ? ` ← ${task.dependencies.join(', ')}` : ''}</li>)}</ul>
    <button type="button" className="text-accent underline" onClick={() => window.parent.postMessage({ source: 'dsh-thoughtdag', type: 'td:select-session', session: sessionId }, location.origin)}>{tr('打开 Lead 对话审批或查看结果', 'Open Lead conversation for approval or results')}</button>
  </details>;
}
