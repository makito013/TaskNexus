import { useEffect, useState } from 'react'
import { api } from '../../../services/api.js'
import { createSessionsPoll } from './sessionsPoll.js'

const INITIAL = Object.freeze({ status: 'loading', cards: [] })

// The cards with a question without an answer, every 7 s while the tab is visible. Read only. A failed cycle keeps the
// last good list.
//   -> { status: 'loading' | 'ready' | 'failed', cards }
export function useCardQuestions() {
  const [state, setState] = useState(INITIAL)

  useEffect(() => {
    let cancelled = false
    const poll = createSessionsPoll({
      run: async () => {
        if (document.hidden) return
        try {
          const cards = await api.fetchOpenQuestions()
          if (!Array.isArray(cards)) throw new Error('GET /api/cards/open-questions answered without a list')
          if (!cancelled) setState({ status: 'ready', cards })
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
