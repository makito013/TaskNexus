import { useEffect, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { createSessionsPoll } from '../../sessions/sessionsPoll.js'
import { needsAttention } from './runStates.js'

const PAGE = 50
const ATTENTION_LIMIT = 200
const INITIAL = Object.freeze({ status: 'loading', runs: [] })

async function readRuns(params) {
  const body = await automationsApi.fetchRuns(params)
  if (!Array.isArray(body?.runs)) throw new Error('GET /api/automations/runs answered without runs')
  return body
}

// The newest runs (the same read as useRuns, so the badges and the list of notices agree), plus the queue of attention
// when the server counts more of it than those hold.
async function readAttentionRuns() {
  const head = await readRuns({ limit: PAGE, summary: 1 })
  if ((head.summary?.attention ?? 0) <= head.runs.filter(needsAttention).length) return head.runs
  const queue = await readRuns({ view: 'attention', limit: ATTENTION_LIMIT })
  // The queue is read last: its copy of a run wins.
  return [...new Map([...head.runs, ...queue.runs].map((run) => [run.id, run])).values()]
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
