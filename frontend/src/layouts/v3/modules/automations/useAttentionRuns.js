import { useEffect, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { createSessionsPoll } from '../../sessions/sessionsPoll.js'
import { isActive, needsAttention } from './runStates.js'

const PAGE = 50
const ATTENTION_LIMIT = 200
const INITIAL = Object.freeze({ status: 'loading', runs: [] })

async function readRuns(params) {
  const body = await automationsApi.fetchRuns(params)
  if (!Array.isArray(body?.runs)) throw new Error('GET /api/automations/runs answered without runs')
  return body
}

// The newest runs (the same read as useRuns, so the badges and the list of notices agree), plus the queue of attention
// and the active ones when the server counts more of them than those hold. A run paused for weeks is old and still
// active: unread, its chat would be announced as finished.
async function readAttentionRuns() {
  const head = await readRuns({ limit: PAGE, summary: 1 })
  const views = []
  if ((head.summary?.active ?? 0) > head.runs.filter(isActive).length) views.push('active')
  if ((head.summary?.attention ?? 0) > head.runs.filter(needsAttention).length) views.push('attention')
  if (views.length === 0) return head.runs
  const queues = await Promise.all(views.map((view) => readRuns({ view, limit: ATTENTION_LIMIT })))
  // The queues are read last: their copy of a run wins.
  return [...new Map([head, ...queues].flatMap((body) => body.runs).map((run) => [run.id, run])).values()]
}

// The runs the shell watches to warn about, every 7 s while the tab is visible. Read only. A failed cycle keeps the last
// good runs whole.
//   -> { status: 'loading' | 'ready' | 'failed', runs }
export function useAttentionRuns() {
  const [state, setState] = useState(INITIAL)

  useEffect(() => {
    let cancelled = false
    const poll = createSessionsPoll({
      run: async () => {
        if (document.hidden) return
        try {
          const runs = await readAttentionRuns()
          if (!cancelled) setState({ status: 'ready', runs })
        } catch {
          // Told by `status`; the next cycle tries again.
          if (!cancelled) setState((current) => (current.status === 'failed' ? current : { ...current, status: 'failed' }))
        }
      },
    })
    poll.start()
    return () => {
      cancelled = true
      poll.stop()
    }
  }, [])

  return state
}
