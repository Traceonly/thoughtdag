// A result belongs to a collaboration only if the session contains its launch
// marker and a later, closed turn explicitly publishes a matching result.
export function collaborationResult(events, run) {
  const launch = `ThoughtDAG collaboration run: ${run}`
  const start = `<thoughtdag-result run="${run}">`
  const end = '</thoughtdag-result>'
  let active = false
  let launchOpen = false
  let turn = null
  let candidate = null
  for (const event of events) {
    const data = event?.data
    if (event?.type === 'turn/start' && typeof data?.turn === 'number') {
      turn = data.turn
      candidate = null
    } else if (event?.type === 'user/message' && !active && (data?.source?.kind ?? 'user') === 'user') {
      const blocks = data?.content ?? data?.message?.content
      if (Array.isArray(blocks) && blocks.some(block => block?.type === 'text' && block.text?.startsWith(`${launch}\n`))) launchOpen = true
    } else if (event?.type === 'assistant/message' && active && turn !== null && (data?.turn ?? turn) === turn) {
      const blocks = data?.message?.content
      if (!Array.isArray(blocks)) continue
      if (blocks.some(block => block?.type === 'tool-call')) {
        candidate = null
        continue
      }
      const text = blocks.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('').trim()
      if (text.startsWith(start) && text.endsWith(end)) {
        const body = text.slice(start.length, -end.length).trim()
        if (body && body.length <= 100_000) candidate = body
      }
    } else if (event?.type === 'turn/end' && turn !== null && data?.turn === turn) {
      if (active && candidate && data.reason?.kind === 'completed') return candidate
      if (launchOpen) active = true
      launchOpen = false
      turn = null
      candidate = null
    }
  }
  return null
}
