import { useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';

/** Plan confirmation is separate from runtime tool approvals. No work is
 * started by mounting this card or by reading the run snapshot. */
export function NativeDispatchApproval({ count, confirm, discard }: {
  count: number;
  confirm: () => Promise<void>;
  discard: () => Promise<void>;
}) {
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const en = document.documentElement.lang.startsWith('en');
  const decide = async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFailed(false);
    try { await action(); }
    catch { setFailed(true); }
    finally { busyRef.current = false; setBusy(false); }
  };
  return <section aria-label={en ? 'Task plan approval' : '任务计划确认'} className="nodrag nopan rounded-xl border border-amber-400/60 bg-amber-50/80 px-3 py-2.5 dark:bg-amber-500/10" onPointerDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}>
    <h3 className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300"><ShieldAlert size={14} aria-hidden />{en ? 'Task plan approval' : '任务计划确认'}</h3>
    <p className="mt-1 text-xs text-ink-muted">{en ? `Review the ${count} tasks on the canvas before starting.` : `请查看画布上的 ${count} 项任务，再确认执行。`}</p>
    <div className="mt-2 flex gap-2">
      <button type="button" disabled={busy} onClick={() => void decide(confirm)} className="rounded-lg bg-accent px-2.5 py-1 text-xs text-white disabled:opacity-50">{en ? 'Confirm dispatch' : '确认执行'}</button>
      <button type="button" disabled={busy} onClick={() => void decide(discard)} className="rounded-lg border border-line px-2.5 py-1 text-xs text-ink disabled:opacity-50">{en ? 'Discard plan' : '放弃计划'}</button>
    </div>
    {failed && <p role="alert" className="mt-1 text-xs text-red-700 dark:text-red-300">{en ? 'Request failed. Check the plan status before retrying.' : '请求失败，请核对计划状态后重试。'}</p>}
  </section>;
}
