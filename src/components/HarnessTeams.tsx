import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useReactFlow, ViewportPortal } from '@xyflow/react';
import { layoutTeamTasks } from '../lib/atlas/dsh-team-tasks';
import { projectTeamRelationships, type DirectChildAddress, type TeamViewSnapshot } from '../lib/atlas/dsh-team-relationships';

const source = 'dsh-thoughtdag';
const stateRoute = '/plugins/dsh-agent-teams/state';
const send = (type: string, payload: Record<string, unknown> = {}) => window.parent.postMessage({ source, type, ...payload }, location.origin);

export default function HarnessTeams({ toolbar, x, onFocusChange }: { toolbar: HTMLElement; x: number; onFocusChange: (focused: boolean) => void }) {
  const flow = useReactFlow();
  const [focused, setFocused] = useState(false);
  useEffect(() => { onFocusChange(focused); return () => onFocusChange(false); }, [focused, onFocusChange]);
  const [session, setSession] = useState<string | null>(null);
  const [shown, setShown] = useState(true);
  const [open, setOpen] = useState(false);
  const [task, setTask] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [readError, setReadError] = useState(false);
  const [ready, setReady] = useState(false);
  const [teams, setTeams] = useState<TeamViewSnapshot[]>([]);
  const [children, setChildren] = useState<DirectChildAddress[]>([]);
  const addressRequest = useRef('');
  const navigationRequest = useRef('');
  const active = useRef<string | null>(null);
  const launch = useRef<AbortController | null>(null);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.source !== window.parent || event.origin !== location.origin || event.data?.source !== source) return;
      const message = event.data;
      if (message.type === 'td:view') setShown(message.shown !== false);
      if (message.type === 'td:current-session') {
        const id = typeof message.session?.id === 'string' ? message.session.id : null;
        if (active.current !== id) {
          active.current = id;
          setFocused(false);
          launch.current?.abort();
          setBusy(false); setError(''); setTask(''); setTeams([]); setChildren([]); setReadError(false); setReady(false); setPending(null);
          setSession(id);
        }
      }
      if (message.parentSessionId !== active.current) return;
      if (message.type === 'td:team-children-result' && message.requestId === addressRequest.current && Array.isArray(message.addresses)) setChildren(message.addresses);
      if (message.type === 'td:team-error' && message.requestId === navigationRequest.current) setError('子会话暂不可打开，请稍后重试。');
    };
    window.addEventListener('message', receive);
    send('td:request-current');
    // The embedded frame stays mounted when the user returns to conversation.
    const timer = window.setInterval(() => send('td:team-current'), 1500);
    return () => { window.clearInterval(timer); window.removeEventListener('message', receive); launch.current?.abort(); };
  }, []);

  useEffect(() => {
    if ((!open && !focused) || !shown || !session) return;
    const controller = new AbortController();
    let timer: number;
    const load = async () => {
      try {
        const response = await fetch(`${stateRoute}?session=${encodeURIComponent(session)}&summary=1`, { cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]) });
        if (!response.ok) throw new Error(String(response.status));
        const data = await response.json() as { teams: TeamViewSnapshot[] };
        if (!Array.isArray(data.teams)) throw new Error('Invalid team response');
        if (controller.signal.aborted || active.current !== session) return;
        const scoped = data.teams.filter((team) => team.captainSessionId === session && Array.isArray(team.members));
        setTeams(scoped); setReadError(false); setReady(true);
        if (scoped.length) setPending(null);
        const ids = scoped.flatMap((team) => team.phase === 'running' ? team.members.map((member) => member.id).filter(Boolean) : []);
        const requestId = crypto.randomUUID();
        addressRequest.current = requestId;
        if (ids.length) send('td:team-children', { parentSessionId: session, childSessionIds: ids, requestId });
        else setChildren([]);
      } catch {
        if (!controller.signal.aborted) setReadError(true);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(load, 2000);
      }
    };
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); addressRequest.current = ''; };
  }, [open, focused, session, shown]);

  if (!session) return null;
  const graph = projectTeamRelationships(session, teams, children);
  const start = async () => {
    const api = import.meta.env.VITE_DSH_BRIDGE as string | undefined;
    if (!api || !task.trim() || launch.current || pending || readError || graph.length || active.current !== session) return;
    const controller = new AbortController();
    launch.current = controller;
    setBusy(true); setError('');
    try {
      const text = `请在当前会话作为 Lead 使用 agent_teams_create，设 approval 为 required，只暂存计划，等待我在原生团队面板审批。若当前会话已有团队，报告其状态，不重复创建。以下是本次团队任务：\n\n${task.trim()}`;
      const response = await fetch(`${api}/sessions/${encodeURIComponent(session)}/followup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, mode: 'queue' }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) });
      if (!response.ok) throw new Error(String(response.status));
      if (active.current === session) setPending(session);
    } catch {
      if (active.current === session && !controller.signal.aborted) setError('提交未确认，请在原对话检查，再决定是否重试。');
    } finally {
      if (launch.current === controller) launch.current = null;
      if (active.current === session) setBusy(false);
    }
  };

  const openMember = (edge: DirectChildAddress) => {
    const requestId = crypto.randomUUID();
    navigationRequest.current = requestId;
    setError('');
    send('td:team-open', { ...edge, requestId });
  };
  const statusOf = (member: { status?: string; activity: string }) => member.status === 'removed' ? '已移除' : member.activity === 'working' ? '工作中' : member.activity === 'idle' ? '空闲' : '状态未知';
  let top = 0;
  const layer = graph.filter((team) => team.edges.length).map((team) => {
    const y = top;
    const height = 70 * team.edges.length;
    top += height + 48;
    return <div key={team.teamId} className="absolute" style={{ left: x, top: y, width: 505, height }}>
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 text-accent" width="505" height={height}>
        {team.edges.map((edge, i) => <path key={edge.childSessionId} d={`M 140 ${height / 2} H 190 V ${i * 70 + 35} H 245`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />)}
      </svg>
      <div className="absolute left-0 w-[140px] -translate-y-1/2 rounded-xl border border-accent bg-card p-3 text-sm text-ink shadow-sm" style={{ top: height / 2 }}>Lead · 团队</div>
      {team.edges.map((edge, i) => <button type="button" key={edge.childSessionId} className="nodrag nopan pointer-events-auto absolute left-[245px] w-[250px] -translate-y-1/2 truncate rounded-xl border border-accent bg-card p-3 text-left text-sm text-ink shadow-sm hover:underline" style={{ top: i * 70 + 35 }} title={edge.name} onClick={() => openMember(edge)}>{edge.name} · {statusOf(edge)}</button>)}
    </div>;
  });
  const taskGraphs = graph.map(team => ({ teamId: team.teamId, layout: layoutTeamTasks(Array.isArray(team.tasks) ? team.tasks : []) })).filter(team => team.layout.nodes.length);
  const taskX = x + (layer.length ? 585 : 0);
  let taskTop = 0;
  const labels: Record<string, string> = { blocked: '等待前置任务', open: '待领取', claimed: '已领取', running: '执行中', completed: '已完成', failed: '失败', cancelled: '已取消' };
  const taskLayer = taskGraphs.map(({ teamId, layout }) => {
    const y = taskTop;
    taskTop += layout.height + 48;
    const nodes = new Map(layout.nodes.map(node => [node.id, node]));
    return <section key={teamId} aria-label="任务依赖图" className="absolute text-ink" style={{ left: taskX, top: y, width: layout.width, height: layout.height }}>
      <h3 className="text-sm font-semibold">任务依赖 · 前置任务 → 后续任务</h3>
      <svg aria-hidden="true" className="pointer-events-none absolute inset-0 text-ink-muted" width={layout.width} height={layout.height}>
        {layout.edges.map(({ from, to }) => {
          const a = nodes.get(from)!;
          const b = nodes.get(to)!;
          const end = b.x;
          const mid = a.x + 260;
          return <g key={JSON.stringify([from, to])} data-dependency={`${from}:${to}`}>
            <path d={`M ${a.x + 230} ${a.y + 30} H ${mid} V ${b.y + 30} H ${end - 2}`} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="5 3" />
            <path d={`M ${end - 9} ${b.y + 25} L ${end} ${b.y + 30} L ${end - 9} ${b.y + 35} Z`} fill="currentColor" />
          </g>;
        })}
      </svg>
      {layout.nodes.map(node => <article key={node.id} className="absolute h-[60px] w-[230px] rounded-lg border border-line bg-card px-2 py-1 text-xs shadow-sm" style={{ left: node.x, top: node.y }} title={node.subject}>
        <div className="truncate font-semibold">{node.id} · {node.subject}</div>
        <div className="truncate text-ink-muted">{Object.hasOwn(labels, node.state) ? labels[node.state] : node.state}{node.assignee ? ` · ${node.assignee}` : ''}</div>
        <div className="truncate text-ink-muted">{node.dependencies.length ? `依赖：${node.dependencies.join('、')}` : '无前置任务'}</div>
      </article>)}
    </section>;
  });
  return <>
    {(open || focused) && shown && <ViewportPortal>{layer}{taskLayer}</ViewportPortal>}
    {createPortal(<div className="relative">
    <button type="button" aria-expanded={open} onClick={() => { if (focused) { setFocused(false); setOpen(true); } else setOpen(!open); }} className="h-8 rounded-lg border border-line bg-card px-3 text-xs text-ink shadow-sm">{focused ? '返回团队面板' : '团队'}</button>
    {open && <section aria-label="当前会话的团队" className="absolute right-0 mt-2 w-80 max-w-[80vw] max-h-[65vh] overflow-auto rounded-xl border border-line bg-card p-3 text-xs text-ink shadow-lg">
      <h2 className="mb-2 font-semibold">当前会话 · 团队</h2>
      {readError && <p role="status">团队状态暂不可用，请检查宿主插件和登录状态。</p>}
      {!ready && !readError && <p role="status">正在读取团队状态…</p>}
      {graph.length === 0 && ready && !readError && <>
        <textarea aria-label="团队任务" value={task} onChange={(event) => setTask(event.target.value)} maxLength={12000} disabled={busy || !!pending} className="w-full rounded border border-line bg-card p-2" placeholder="输入希望 Lead 分派的任务" />
        <button type="button" disabled={!task.trim() || busy || !!pending} onClick={() => void start()} className="mt-2 rounded border border-line px-2 py-1 disabled:opacity-50">{busy ? '提交中…' : '交给 Lead 拟定计划'}</button>
        {pending && <p role="status" className="mt-2">请求已提交，等待 Lead 拟定计划。可回原对话查看进度。</p>}
      </>}
      {error && <p role="alert" className="mt-2">{error}</p>}
      {layer.length > 0 && <button type="button" className="mt-2 rounded border border-line px-2 py-1" onClick={() => { setOpen(false); setFocused(true); void flow.setCenter(x + 252, top / 2, { zoom: 0.8, duration: 300 }); }}>定位团队关系图</button>}
      {taskGraphs.length > 0 && <button type="button" className="mt-2 rounded border border-line px-2 py-1" onClick={() => { const first = taskGraphs[0].layout; setOpen(false); setFocused(true); void flow.setCenter(taskX + Math.min(first.width / 2, 380), Math.min(first.height / 2, 240), { zoom: 0.8, duration: 300 }); }}>定位任务依赖图</button>}
      {graph.map((team) => <div key={team.teamId} className="my-2 rounded border border-line p-2">
        <div className="font-medium">Lead · {team.phase === 'staged' ? '待审批' : '运行阶段'}</div>
        {team.phase === 'staged' && <p>请在原生团队面板审批。计划成员还没有子会话。</p>}
        {team.members.map((member, index) => {
          const edge = team.edges.find((item) => item.childSessionId === member.id);
          if (!edge) return <div key={`${member.name}:${index}`} className="mt-1 text-ink-faint">{member.name} · {team.phase === 'staged' ? '计划成员' : '子会话待确认'}</div>;
          return <button key={`${edge.childSessionId}:${index}`} type="button" className="ml-2 mt-1 block border-l border-line pl-2 text-left hover:underline" onClick={() => {
            const requestId = crypto.randomUUID();
            navigationRequest.current = requestId;
            setError('');
            send('td:team-open', { ...edge, requestId });
          }}>↳ {member.name} · {member.status === 'removed' ? '已移除' : member.activity === 'working' ? '工作中' : member.activity === 'idle' ? '空闲' : '状态未知'}</button>;
        })}
      </div>)}
    </section>}
  </div>, toolbar)}
  </>;
}
