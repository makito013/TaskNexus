import { useEffect, useRef, useState } from 'react'
import { continuesAt, formatClock, reasonText, waitKind } from './runReasons.js'
import { serverNow } from './serverClock.js'

export const ANNOUNCE_EVERY_MS = 2000
// A run skipped by a limit is born skipped, with a new id: it is news only while it is fresh (an old one that came with
// "load more" is not).
const FRESH_SECONDS = 600
const isFresh = (run) => {
  const at = run.ended_at ?? run.started_at ?? run.queued_at
  // The server's clock: a device two hours ahead must not make every new skipped run look old.
  return typeof at !== 'number' || serverNow() - at <= FRESH_SECONDS
}

function sentenceOf(run) {
  const subject = `A execução de ${run.automation_name}${run.card_id != null ? ` (card #${run.card_id})` : ''}`
  if (run.status === 'waiting_answers') return `${subject} está esperando respostas no card.`
  if (run.status === 'waiting_retry') {
    if (waitKind(run) === 'limit') {
      const when = continuesAt(run)
      return `${subject} entrou em espera pelo limite de uso do Claude.${when ? ` ${when}.` : ''}`
    }
    const at = formatClock(run.next_attempt_at)
    return `${subject} entrou em espera.${at ? ` Nova tentativa às ${at}.` : ''}`
  }
  return `${subject} foi pulada: ${reasonText(run.failure_kind, { attemptCount: run.attempt_count }).replace(/\.$/, '').toLocaleLowerCase('pt-BR')}.`
}

// What the ONE status region says when a run enters a wait or a pause, or is skipped: at most one sentence every 2 s, the newest
// wins. A run already waiting or skipped when the list first arrives is not news. Never a live region per row.
export function useRunAnnouncer(runs, ready) {
  const [text, setText] = useState('')
  const previousRef = useRef(null)
  const lastRef = useRef(0)
  const pendingRef = useRef(null)
  const timerRef = useRef(null)

  useEffect(() => {
    if (!ready) return
    const previous = previousRef.current
    previousRef.current = new Map(runs.map((run) => [run.id, run.status]))
    if (!previous) return
    // A run that waits for a busy conversation goes back to the queue and to the wait every minute: never news.
    const news = runs.filter((run) => ((run.status === 'waiting_retry' && waitKind(run) !== 'chat') || run.status === 'skipped' || run.status === 'waiting_answers')
      && (previous.has(run.id) ? previous.get(run.id) !== run.status : isFresh(run)))
    if (news.length === 0) return
    pendingRef.current = sentenceOf(news.at(-1))
    const flush = () => {
      timerRef.current = null
      lastRef.current = Date.now()
      setText(pendingRef.current)
    }
    const wait = ANNOUNCE_EVERY_MS - (Date.now() - lastRef.current)
    if (wait <= 0) flush()
    else if (!timerRef.current) timerRef.current = window.setTimeout(flush, wait)
  }, [runs, ready])
  useEffect(() => () => window.clearTimeout(timerRef.current), [])
  return text
}
