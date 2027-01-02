import { useCallback, useEffect, useRef, useState } from 'react'
import { useTabHidden } from '../../hooks/useTabHidden.js'
import { useAttention } from '../../sessions/useAttention.js'
import { REPORT_SETTLE_MS, reportKey } from '../StatusAnnouncer/ScreenReportAnnouncer.jsx'
import { useAnnounce } from '../StatusAnnouncer/StatusAnnouncer.jsx'
import {
  BUBBLE_MS, LEFT_CHAT_GRACE_MS, NOTHING_READ, actOnReport, arrivalTexts, bubbleQueue, cardNoticesOf, cardsBubble, cardsText, closeNotices, ignoreNotices,
  isIgnored, isPending, newestQuestionId, noticesOf, pendingCount, petOwners, pickBubble, reportNotice, syncItems, syncReport, talkLines,
} from './assistantNotices.js'
import { readIgnoredQuestionId, writeIgnoredQuestionId } from './assistantPrefs.js'

// The chats and the runs come from different reads: telling before both answered would tell one thing twice.
export const FIRST_READ_LIMIT_MS = 5000

const signatureOf = (report) => (report
  ? JSON.stringify([reportKey(report), report.bubble ?? null, report.state, report.waiting ?? null, Boolean(report.failed), Boolean(report.loading), (report.actions ?? []).map((action) => action.label)])
  : null)

// True once every source answered, or after the limit.
function useSourcesAnswered(sources) {
  const [answered, setAnswered] = useState(false)
  const loading = Object.values(sources).includes('loading')

  useEffect(() => {
    if (answered) return undefined
    if (!loading) {
      setAnswered(true)
      return undefined
    }
    const timer = setTimeout(() => setAnswered(true), FIRST_READ_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [answered, loading])

  return answered
}

const NOTHING_HELD = Object.freeze([])
const isCardTarget = (notice) => notice.kind === 'card' || notice.kind === 'cards'

// The keys of the chats left a moment ago that may only be a stale read: "finished", which opening the chat clears, and
// the request, when the chat said that it was not waiting any more.
function useJustLeft(openKey, waiting) {
  const [state, setState] = useState({ openKey, waiting, held: NOTHING_HELD })
  if (openKey !== state.openKey || waiting !== state.waiting) {
    let { held } = state
    if (openKey !== state.openKey && state.openKey !== null) {
      held = [...held, `chat:${state.openKey}|done`]
      if (state.waiting === false) held.push(`chat:${state.openKey}|request`)
    }
    setState({ openKey, waiting, held })
  }
  const { held } = state

  useEffect(() => {
    if (held.length === 0) return undefined
    const timer = setTimeout(() => setState((current) => ({ ...current, held: NOTHING_HELD })), LEFT_CHAT_GRACE_MS)
    return () => clearTimeout(timer)
  }, [held])

  return held
}

// The cards with questions: what was ignored (kept on the device) and closed (while the page lives), each as the newest
// question id it covered, and the one sentence said when a newer question shows up.
function useCardNotices({ items, answered, talkOpen, announce }) {
  const [marks, setMarks] = useState(() => ({ ignoredId: readIgnoredQuestionId(), closedId: 0 }))
  const marksRef = useRef(marks)
  const raise = useCallback((name, id) => {
    if (id <= marksRef.current[name]) return
    marksRef.current = { ...marksRef.current, [name]: id }
    setMarks(marksRef.current)
  }, [])
  const toldRef = useRef(0)
  const cards = cardNoticesOf(items, marks.ignoredId)
  const newest = newestQuestionId(cards)
  const count = cards.length

  useEffect(() => {
    if (!answered) return
    if (newest > Math.max(toldRef.current, marksRef.current.ignoredId)) {
      toldRef.current = newest
      announce(cardsText(count))
    }
    // Said with the conversation open or the robot off: it needs no bubble later.
    if (talkOpen) raise('closedId', newest)
  }, [answered, newest, count, talkOpen, announce, raise])

  return {
    cards,
    bubble: cardsBubble(cards, marks),
    close: () => raise('closedId', newest),
    ignore: () => {
      writeIgnoredQuestionId(newest)
      raise('ignoredId', newest)
    },
  }
}

// The notices of the assistant: the items of the AttentionProvider and the report of the open screen, what the person
// did about each one, the bubble of the moment and its time.
//   talkOpen: the conversation is open, or the robot is off: what arrives is said, with no bubble
//   heldKey:  the bubble that has the focus inside (it is not replaced meanwhile)
//   hovered:  the pointer is over the window
//   paused:   the bubble cannot be seen: its time does not run (nor while it is held, hovered or in a hidden tab)
export function useAssistantNotices({ report, openKey, talkOpen, heldKey, hovered, paused }) {
  const { items, openType, sources } = useAttention()
  const announce = useAnnounce()
  const tabHidden = useTabHidden()
  const answered = useSourcesAnswered(sources)
  // A report counts after a moment without changing (see REPORT_SETTLE_MS).
  const signature = signatureOf(report)
  const [settledSignature, setSettledSignature] = useState(null)
  useEffect(() => {
    const timer = setTimeout(() => setSettledSignature(signature), REPORT_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [signature])
  const settled = signature === settledSignature

  // The first report of a chat may still be about the one that was open before it: only a settled one is believed.
  const waiting = settled && report && report.scope === openKey ? report.waiting : undefined
  const held = useJustLeft(openKey, waiting)

  // Also in a ref: an effect that StrictMode runs twice must see what its first run already took in.
  const [marks, setMarks] = useState({})
  const marksRef = useRef(marks)
  const update = useCallback((next) => {
    marksRef.current = next
    setMarks(next)
  }, [])

  const ofCards = useCardNotices({ items, answered, talkOpen, announce })
  const { cards } = ofCards

  const readRef = useRef(NOTHING_READ)
  const timeLeftRef = useRef(new Map())

  useEffect(() => {
    // While the tab is hidden the provider lists the open chat too, sometimes in the place of its run: nothing is taken
    // in, nor forgotten, until that is over.
    if (!answered || (openKey !== null && items.some((item) => item.id === `chat:${openKey}`))) return
    const result = syncItems(marksRef.current, {
      notices: noticesOf(items, openKey, held),
      held,
      sources,
      read: readRef.current,
      open: { key: openKey, type: openType, waiting },
      now: Date.now(),
      talkOpen,
    })
    // Before any chat was read, what comes is not news: it was already waiting (see arrivalTexts).
    const first = !readRef.current.chats && !readRef.current.terminals
    readRef.current = result.read
    for (const { key } of result.arrived) timeLeftRef.current.delete(key)
    for (const text of arrivalTexts(result.arrived, first)) announce(text)
    update(result.marks)
  }, [items, openType, sources, openKey, waiting, held, answered, talkOpen, announce, update])

  const reportRef = useRef(report)
  reportRef.current = report
  useEffect(() => {
    const next = syncReport(marksRef.current, reportRef.current, settled)
    if (next !== marksRef.current) update(next)
  }, [signature, settled, update])

  const shownKeyRef = useRef(null)
  const notices = noticesOf(items, openKey, held)
  const ofScreen = reportNotice(report)
  // The bubble already on the screen follows its report at once, so that a new count does not make it blink.
  const screenNotice = ofScreen && (settled || ofScreen.key === shownKeyRef.current) ? ofScreen : null
  const queue = bubbleQueue({ notices, marks, cards: ofCards.bubble, report: screenNotice, shownKey: shownKeyRef.current, now: Date.now() })
  const bubble = talkOpen ? null : pickBubble({
    queue,
    waiting: notices.filter((notice) => notice.kind === 'request').length,
    shownKey: heldKey,
    held: heldKey !== null,
  })
  const bubbleKey = bubble?.key ?? null
  const bubbleMs = BUBBLE_MS[bubble?.kind]

  useEffect(() => {
    const previous = shownKeyRef.current
    shownKeyRef.current = bubbleKey
    // "Working" is told once per turn, even when something more important took its place.
    if (previous !== bubbleKey && previous?.startsWith('brief:')) update({ ...marksRef.current, [previous]: { closed: true } })
  }, [bubbleKey, update])

  const screenKey = screenNotice?.key ?? null
  const screenNoticeRef = useRef(screenNotice)
  screenNoticeRef.current = screenNotice
  useEffect(() => {
    if (talkOpen && screenKey !== null) update(closeNotices(marksRef.current, [screenNoticeRef.current]))
  }, [talkOpen, screenKey, update])

  const stopped = paused || tabHidden || heldKey === bubbleKey || hovered
  useEffect(() => {
    if (!bubbleMs || stopped) return undefined
    const times = timeLeftRef.current
    const left = times.get(bubbleKey) ?? bubbleMs
    const startedAt = Date.now()
    const timer = setTimeout(() => {
      const mark = marksRef.current[bubbleKey]
      update({ ...marksRef.current, [bubbleKey]: { ...mark, closed: true } })
    }, left)
    return () => {
      clearTimeout(timer)
      times.set(bubbleKey, Math.max(0, left - (Date.now() - startedAt)))
    }
  }, [bubbleKey, bubbleMs, stopped, update])

  const requests = notices.filter((notice) => notice.kind === 'request')
  const others = notices.filter((notice) => notice.kind !== 'request' && !isIgnored(marks, notice))
  // The cards are closed and ignored all together; the other notices, one by one.
  const settleTargets = (targets, settleCards, settle) => {
    if (targets.some(isCardTarget)) settleCards()
    const rest = targets.filter((notice) => !isCardTarget(notice))
    if (rest.length > 0) update(settle(marksRef.current, rest))
  }
  const close = (targets) => settleTargets(targets, ofCards.close, closeNotices)

  const openChatWaits = waiting === true
  const owners = petOwners({
    notices,
    cards,
    marks,
    queue,
    bubble,
    openChat: {
      moduleId: report?.moduleId,
      waiting: openChatWaits,
      // A failure with a bubble counts through the queue, so that "Ignorar" also calms the pet.
      failed: settled && openKey !== null && report?.scope === openKey && Boolean(report.failed) && !report.bubble,
    },
  })
  // Changes with whatever the pets tell, so that they move again. A pet that is only talking tells nothing new.
  const noticeKey = [
    ...owners.filter(({ kind }) => kind !== 'talking').map(({ moduleId, kind }) => `${moduleId}:${kind}`),
    ...notices.filter((notice) => isPending(notice) && !isIgnored(marks, notice)).map((notice) => notice.key),
    ...cards.filter((card) => !card.ignored).map((card) => card.key),
    ...queue.filter((notice) => notice.kind === 'done' || notice.kind === 'sticky').map((notice) => notice.key),
  ].join(' ')

  return {
    bubble,
    owners,
    noticeKey,
    openChatWaits,
    // The conversation lists an ignored request (it still waits), but not an ignored problem or end.
    requests: requests.map((notice) => ({ ...notice, ignored: isIgnored(marks, notice) })),
    others,
    cards,
    lines: talkLines({
      requests: requests.length,
      others: others.length,
      cards: cards.length,
      sources,
      openChatWaits: Boolean(report?.waiting),
    }),
    count: pendingCount(notices, marks) + cards.filter((card) => !card.ignored).length,
    close,
    // Everything that has or would have a bubble now.
    closeAll: () => close(ofScreen ? [...notices, ...cards, ofScreen] : [...notices, ...cards]),
    ignore: (targets) => settleTargets(targets, ofCards.ignore, ignoreNotices),
    actOnScreen: () => {
      if (ofScreen) update(actOnReport(marksRef.current, ofScreen))
    },
  }
}
