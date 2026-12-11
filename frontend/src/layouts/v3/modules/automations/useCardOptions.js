import { useEffect, useRef, useState } from 'react'
import { automationsApi } from '../../../../services/automationsApi.js'

export const CARD_SEARCH_DEBOUNCE_MS = 250
export const CARD_OPTIONS_EMPTY_LIMIT = 10
export const CARD_OPTIONS_SEARCH_LIMIT = 20

// The cards of the "Rodar agora" picker. It never asks for every card: no text asks for the 10 most recent, text
// asks (after 250 ms of quiet) for at most 20 that match, and the answer of an older text is dropped.
// Only an answer to the CURRENT text is handed out: from the moment the text changes (inside the debounce too) the
// status is 'loading' and `options` is empty, so nothing from the previous text can be picked as its result.
//   -> { status: 'idle' | 'loading' | 'ready' | 'failed', options, retry }
const NO_OPTIONS = Object.freeze([])

export function useCardOptions({ query, enabled }) {
  const [state, setState] = useState({ status: 'idle', options: NO_OPTIONS, q: null })
  const [attempt, setAttempt] = useState(0)
  const text = query.trim()
  const firstRef = useRef(true)

  useEffect(() => {
    if (!enabled) {
      firstRef.current = true
      return undefined
    }
    const controller = new AbortController()
    // The empty query is read at once; typing waits for a pause.
    const wait = text === '' || firstRef.current ? 0 : CARD_SEARCH_DEBOUNCE_MS
    firstRef.current = false
    const timer = window.setTimeout(() => {
      setState({ status: 'loading', options: NO_OPTIONS, q: text })
      automationsApi
        .fetchCardOptions({ q: text, limit: text === '' ? CARD_OPTIONS_EMPTY_LIMIT : CARD_OPTIONS_SEARCH_LIMIT }, { signal: controller.signal })
        .then(
          (options) => setState({ status: 'ready', options, q: text }),
          (error) => {
            if (error?.name === 'AbortError') return
            setState({ status: 'failed', options: NO_OPTIONS, q: text })
          },
        )
    }, wait)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [text, enabled, attempt])

  const retry = () => setAttempt((value) => value + 1)
  if (!enabled) return { status: state.status, options: NO_OPTIONS, retry }
  if (state.q !== text) return { status: 'loading', options: NO_OPTIONS, retry }
  return { status: state.status, options: state.options, retry }
}
