import { useEffect, useState } from 'react'
import { api } from '../../../../services/api.js'

// The questions of the card of a paused run (card 465). `cardId` null reads nothing; `version` changes when the run says
// something changed, and the list is read again while the previous one stays on screen.
//   -> { status: 'loading' | 'ready' | 'failed', open: the ones without an answer, or null while unknown }
export function useHeldQuestions(cardId, version) {
  const [answer, setAnswer] = useState({ cardId: null, status: 'loading', open: null })

  useEffect(() => {
    if (cardId == null) return undefined
    let cancelled = false
    api.fetchCardQuestions(cardId).then(
      (questions) => {
        if (!cancelled) setAnswer({ cardId, status: 'ready', open: questions.filter((question) => !question.answer) })
      },
      () => {
        if (!cancelled) setAnswer({ cardId, status: 'failed', open: null })
      },
    )
    return () => { cancelled = true }
  }, [cardId, version])

  return answer.cardId === cardId ? answer : { cardId, status: 'loading', open: null }
}
