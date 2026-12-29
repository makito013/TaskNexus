import { useEffect, useRef, useState } from 'react'
import { copyTextToClipboard } from '../../../../../utils/clipboard.js'
import { COPIED_LABEL, COPY_FAILED_LABEL, COPY_FEEDBACK_MS } from '../codeCopy.js'

// Copies the whole reply of one agent message. The visible text is the accessible name, feedback included.
export default function CopyReplyButton({ text }) {
  const [feedback, setFeedback] = useState(null)
  const timerRef = useRef(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(timerRef.current)
    }
  }, [])

  const copy = async () => {
    const ok = await copyTextToClipboard(text)
    if (!mountedRef.current) return
    setFeedback(ok ? COPIED_LABEL : COPY_FAILED_LABEL)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => setFeedback(null), COPY_FEEDBACK_MS)
  }

  return (
    <button type="button" className="v3-chat-copy v3-chat-copy--reply" onClick={copy}>
      {feedback ?? 'Copiar resposta'}
    </button>
  )
}
