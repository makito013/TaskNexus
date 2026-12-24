import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import './StatusAnnouncer.css'

export const ANNOUNCEMENT_HOLD_MS = 1000
// The empty beat between two texts: without it an equal text would not change the region and would not be read again.
export const ANNOUNCEMENT_GAP_MS = 50

const noop = () => {}
const AnnounceContext = createContext(noop)

// announce(text): a stable function that says `text` politely, in turn. Outside the provider it does nothing.
export const useAnnounce = () => useContext(AnnounceContext)

// The one status region of the shell and its assistant. It lives here, not in the assistant, so it is on the page
// before the first text (a region born with its text is not read) and stays if the assistant goes away. What is said
// in the same tick is read as one text; anything later waits its turn.
export default function StatusAnnouncer({ children }) {
  const [text, setText] = useState('')
  const queueRef = useRef([])
  const batchRef = useRef([])
  const batchTimerRef = useRef(null)
  const regionTimerRef = useRef(null)

  const showNext = useCallback(() => {
    regionTimerRef.current = null
    if (queueRef.current.length === 0) return
    setText(queueRef.current.shift())
    regionTimerRef.current = setTimeout(() => {
      setText('')
      regionTimerRef.current = setTimeout(showNext, ANNOUNCEMENT_GAP_MS)
    }, ANNOUNCEMENT_HOLD_MS)
  }, [])

  const closeBatch = useCallback(() => {
    batchTimerRef.current = null
    queueRef.current.push(batchRef.current.join(' '))
    batchRef.current = []
    if (regionTimerRef.current === null) showNext()
  }, [showNext])

  const announce = useCallback((message) => {
    if (!message) return
    batchRef.current.push(message)
    if (batchTimerRef.current === null) batchTimerRef.current = setTimeout(closeBatch, 0)
  }, [closeBatch])

  useEffect(() => {
    // StrictMode runs the cleanup below once after the children already spoke: what they said is still waiting.
    if (batchRef.current.length > 0 && batchTimerRef.current === null) batchTimerRef.current = setTimeout(closeBatch, 0)
    return () => {
      clearTimeout(batchTimerRef.current)
      clearTimeout(regionTimerRef.current)
      batchTimerRef.current = null
      regionTimerRef.current = null
    }
  }, [closeBatch])

  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div className="v3-status-announcer" role="status">{text}</div>
    </AnnounceContext.Provider>
  )
}
