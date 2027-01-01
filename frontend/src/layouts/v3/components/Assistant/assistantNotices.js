// What the assistant has to say, in which order, and what the person already did about it. Pure: no React, no clock.
//
// A notice is { key, kind, label, text, ... }, of one of these kinds:
//   request | problem | done   an item of the AttentionProvider (plus { id, product, title, name, target })
//   sticky | brief             the report of the open screen that asks for a bubble (IslandContext.jsx)
//   group                      four or more requests at once, only in the bubble
//   card | cards               a card with a question without an answer, and the ONE bubble of all of them
//
// The cards have no mark of their own: two question ids remember them (see cardsBubble).
//
// The marks are what is remembered of each key while the page lives: { at, closed, ignored } for an item, and
// { closed, moduleId, action, acted } for a report. An item with no mark was not taken in yet: it has no bubble.
import { moduleById } from '../../modules.js'

export const BUBBLE_MS = { done: 8000, brief: 5000 }
// A "finished" that waited longer than this for its turn is old news: it stays only in the conversation.
export const DONE_WAIT_MS = 60_000
// A read in flight when the person leaves a chat may still bring what being there has just settled: that chat is told
// only when it is still in the list after one more read (they come every 7 s).
export const LEFT_CHAT_GRACE_MS = 10_000
export const GROUP_SIZE = 4
export const GROUP_KEY = 'group'
export const CARDS_KEY = 'cards'

const ITEM_KEY = /^(chat|run):/
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

function itemText({ type, agentName, name, projectName }) {
  if (type === 'problem') return `A automação “${name}” precisa de atenção.`
  const place = projectName ? ` em ${projectName}` : ''
  return `${agentName || 'Um chat'} ${type === 'request' ? 'está esperando você' : 'terminou'}${place}.`
}

// The items as notices, in the order of the provider (requests from the oldest, problems, finished). The open chat is
// never one of them, although the provider lists it while the tab is hidden, nor what is `held` (see LEFT_CHAT_GRACE_MS).
export function noticesOf(items, openKey, held = []) {
  return items
    .filter((item) => item.product !== 'board' && (openKey === null || item.id !== `chat:${openKey}`) && !held.includes(`${item.id}|${item.type}`))
    .map((item) => ({
      // A chat goes from finished to asking under the same id.
      key: `${item.id}|${item.type}`,
      id: item.id,
      kind: item.type,
      // Not `moduleId`: that is what tells a report apart (see markBase).
      product: item.product,
      label: moduleById(item.product)?.label ?? '',
      text: itemText(item),
      title: item.name,
      name: [item.name, item.projectName].filter(Boolean).join(', '),
      target: item.target,
    }))
}

export const cardsText = (count) => (count === 1
  ? 'Tem um card que precisa da sua atenção.'
  : `Tem ${count} cards precisando da sua atenção.`)

// The cards among the items, one notice each. `ignoredId`: the newest question the person ignored.
export function cardNoticesOf(items, ignoredId) {
  return items
    .filter((item) => item.product === 'board')
    .map((item) => ({
      key: `${item.id}|card`,
      id: item.id,
      kind: 'card',
      product: item.product,
      label: moduleById(item.product).label,
      text: `Tem pergunta sem resposta${item.projectName ? ` em ${item.projectName}` : ''}.`,
      title: item.name,
      name: [item.name, item.projectName].filter(Boolean).join(', '),
      target: item.target,
      lastQuestionId: item.lastQuestionId,
      ignored: item.lastQuestionId <= ignoredId,
    }))
}

// Question ids only grow: a higher one is a new question.
export const newestQuestionId = (cards) => cards.reduce((newest, card) => Math.max(newest, card.lastQuestionId), 0)

// The one bubble of the cards, or null while no question is newer than what was ignored or closed. It counts every
// card, the ignored ones included.
export function cardsBubble(cards, { ignoredId, closedId }) {
  if (newestQuestionId(cards) <= Math.max(ignoredId, closedId)) return null
  const only = cards.length === 1 ? cards[0] : null
  return {
    key: CARDS_KEY,
    kind: 'cards',
    label: cards[0].label,
    text: cardsText(cards.length),
    members: cards,
    ...(only ? { name: only.name, target: only.target } : null),
  }
}

// Which groups of sources were read at least once: before that, what already finished is not news.
export const NOTHING_READ = Object.freeze({ chats: false, terminals: false })

const isSourceReady = (key, sources) => (key.startsWith('run:')
  ? sources.runs === 'ready'
  : sources.chats === 'ready' && sources.terminals === 'ready')

// Takes the current notices in. Returns the new marks and `arrived`, the notices the person was not told about yet.
//   held: the keys kept out of `notices` for a moment
//   open: the chat on the screen, which is not in `notices`: { key, type: what it still waits for or null, waiting: what
//         its own socket says, undefined while not known }
export function syncItems(marks, { notices, held = [], sources, read, open = { key: null, type: null }, now, talkOpen }) {
  const next = { ...marks }
  const arrived = []
  const firstRead = !read.chats && !read.terminals
    || (sources.chats === 'ready' && !read.chats)
    || (sources.terminals === 'ready' && !read.terminals)
  for (const notice of notices) {
    if (next[notice.key]) continue
    const quiet = notice.kind === 'done' && firstRead
    next[notice.key] = { at: now, closed: quiet || talkOpen, ignored: false }
    if (!quiet) arrived.push(notice)
  }
  const present = new Set([...notices.map((notice) => notice.key), ...held])
  // Visiting a chat undoes nothing while its request is the same. Once answered, the next one is another request.
  const openRequest = `chat:${open.key}|request`
  if (open.key !== null && open.type !== null) present.add(`chat:${open.key}|${open.type}`)
  if (open.waiting === false) {
    present.delete(openRequest)
    delete next[openRequest]
  }
  for (const key of Object.keys(next)) {
    // Gone for real only when its source answered: a failed read must not undo an "Ignorar".
    if (ITEM_KEY.test(key) && !present.has(key) && isSourceReady(key, sources)) delete next[key]
  }
  return {
    marks: next,
    arrived,
    read: { chats: read.chats || sources.chats === 'ready', terminals: read.terminals || sources.terminals === 'ready' },
  }
}

// What a screen reader hears of what arrived. On the first read it is one summary: the names of the agents may not be
// here yet, and a long list says nothing.
export function arrivalTexts(arrived, first) {
  if (!first) return arrived.map((notice) => notice.text)
  const count = arrived.filter(isPending).length
  return count > 0 ? [`${plural(count, 'aviso', 'avisos')} esperando você.`] : []
}

const actionLabels = (report) => (report.actions ?? []).map((action) => action.label)

// The report of the screen as a notice of the bubble, or null when it asks for none.
export function reportNotice(report) {
  if (!report?.bubble) return null
  const action = actionLabels(report)[0] ?? ''
  return {
    key: report.bubble === 'brief' ? `brief:${report.scope ?? ''}:${report.turnKey ?? ''}` : `screen:${report.moduleId}:${action}`,
    kind: report.bubble,
    label: moduleById(report.moduleId)?.label ?? '',
    text: report.message,
    actions: report.actions ?? [],
    moduleId: report.moduleId,
    action,
    failed: Boolean(report.failed),
  }
}

// Forgets the reports that were settled, so that the same situation is told again when it comes back. `settled` is
// false while the report may still be a passing one.
export function syncReport(marks, report, settled) {
  let next = marks
  const change = (key, mark) => {
    if (next === marks) next = { ...marks }
    if (mark) next[key] = mark
    else delete next[key]
  }
  for (const [key, mark] of Object.entries(marks)) {
    if (!key.startsWith('screen:')) continue
    if (report?.moduleId !== mark.moduleId) {
      // Another screen: what was done here is over, and the bubble stays closed on the way back.
      if (mark.acted) change(key, { ...mark, acted: false })
      continue
    }
    // The chat reports under the module of Projetos too, but tells nothing about it.
    if (report.scope) continue
    // Reading is no answer yet, but the read the person asked for must be able to fail aloud.
    if (report.loading || report.state === 'thinking') {
      if (mark.acted) change(key, null)
    } else if (settled && !actionLabels(report).includes(mark.action)) change(key, null)
  }
  return next
}

const reportMark = ({ moduleId, action }, marks, key) => ({ at: marks[key]?.at ?? null, moduleId, action, acted: false })

// The mark of a report keeps its module and action: without them syncReport could never forget it.
const markBase = (marks, notice) => ('moduleId' in notice ? reportMark(notice, marks, notice.key) : marks[notice.key])

export function closeNotices(marks, notices) {
  const next = { ...marks }
  for (const notice of notices) next[notice.key] = { ...markBase(marks, notice), closed: true }
  return next
}

// The person used the action of a report.
export function actOnReport(marks, notice) {
  const closed = closeNotices(marks, [notice])
  return { ...closed, [notice.key]: { ...closed[notice.key], acted: true } }
}

export function ignoreNotices(marks, notices) {
  const next = { ...marks }
  for (const notice of notices) next[notice.key] = { ...markBase(marks, notice), closed: true, ignored: true }
  return next
}

export const isIgnored = (marks, notice) => Boolean(marks[notice.key]?.ignored)
export const isPending = (notice) => notice.kind === 'request' || notice.kind === 'problem'
export const pendingCount = (notices, marks) => notices.filter((notice) => isPending(notice) && !isIgnored(marks, notice)).length

// What still wants a bubble, in order. The cards come after the items (their bubble stays until answered) and the
// report of the screen goes last: an error that stays would hold the ones that go away by themselves.
export function bubbleQueue({ notices, marks, cards = null, report, shownKey, now }) {
  const open = notices.filter((notice) => {
    const mark = marks[notice.key]
    if (!mark || mark.closed) return false
    return notice.kind !== 'done' || notice.key === shownKey || now - mark.at <= DONE_WAIT_MS
  })
  const items = cards ? [...open, cards] : open
  return report && !marks[report.key]?.closed ? [...items, report] : items
}

// The one notice of the bubble. `held`: the focus is inside the bubble of `shownKey`, which then stays while it can.
export function pickBubble({ queue, waiting, shownKey, held }) {
  if (queue.length === 0) return null
  const requests = queue.filter((notice) => notice.kind === 'request')
  const kept = held ? queue.find((notice) => notice.key === shownKey) : null
  const grouped = held && shownKey === GROUP_KEY ? requests.length > 1 : !kept && requests.length >= GROUP_SIZE
  if (grouped) {
    return { key: GROUP_KEY, kind: 'group', label: 'Perguntas', text: `${waiting} chats esperando você.`, members: requests, total: 1 }
  }
  return { ...(kept ?? queue[0]), total: queue.length }
}

// Whose pets the assistant shows, and why: one `{ moduleId, kind }` per module, the first reason in this order winning.
// What waits or failed in the open chat counts too, though it is never a notice. A "working" report has an owner only
// while its bubble is on the screen, after every other reason.
//   queue:    what still wants a bubble (bubbleQueue)
//   bubble:   the one on the screen (pickBubble), or null
//   openChat: { moduleId, waiting, failed }
export function petOwners({ notices, cards = [], marks, queue, bubble = null, openChat }) {
  const pending = notices.filter((notice) => isPending(notice) && !isIgnored(marks, notice))
  const owned = (list, kind) => list.filter((notice) => notice.kind === kind).map((notice) => ({ moduleId: notice.product, kind }))
  const reasons = [
    ...(openChat.waiting ? [{ moduleId: openChat.moduleId, kind: 'request' }] : []),
    ...owned(pending, 'request'),
    ...cards.filter((card) => !card.ignored).map((card) => ({ moduleId: card.product, kind: 'request' })),
    ...owned(pending, 'problem'),
    ...owned(queue, 'done'),
    ...(openChat.failed ? [{ moduleId: openChat.moduleId, kind: 'failure' }] : []),
    ...queue.filter((notice) => notice.kind === 'sticky').map(({ moduleId, failed }) => ({ moduleId, kind: failed ? 'failure' : 'alert' })),
    ...(bubble?.kind === 'brief' ? [{ moduleId: bubble.moduleId, kind: 'talking' }] : []),
  ]
  return reasons.filter((reason, index) => reasons.findIndex((other) => other.moduleId === reason.moduleId) === index)
}

const NOTICE_STATES = { request: 'doubt', problem: 'error', failure: 'error', done: 'happy', alert: 'alert' }

// Whether a state calls for attention: its movement stops once it was noticed.
export const isNoticeState = (state) => Object.values(NOTICE_STATES).includes(state)

// The state of one pet. `notice`: the kind of its owner (petOwners), or undefined with nothing to tell.
export function robotState({ busy, notice, talking, working, asleep }) {
  if (busy) return 'listening'
  if (notice) return NOTICE_STATES[notice]
  if (talking) return 'talking'
  if (working) return 'thinking'
  return asleep ? 'sleeping' : 'idle'
}

export function robotLabel({ robots, count }) {
  const pets = robots.map(({ name, stateLabel }) => `${name}, ${stateLabel}`).join('; ')
  return `Assistente ${pets}. ${plural(count, 'aviso', 'avisos')}. Abrir`
}

const FAILED_READ = 'Não consegui conferir todos os avisos agora.'

// The lines the robot says around the list. `openChatWaits`: the chat on the screen is asking, and it is not listed.
export function talkLines({ requests, others, cards = 0, sources, openChatWaits }) {
  const states = Object.values(sources)
  const failed = states.includes('failed')
  const sure = !failed && !states.includes('loading')
  const intro = () => {
    if (requests === 1) return 'Um chat está esperando você. Quer ir até lá?'
    if (requests > 1) return `${requests} chats estão esperando você. Quer ir até algum deles?`
    // The cards have a message of their own.
    if (cards > 0) return null
    if (sure) return openChatWaits ? 'Nenhum outro chat está esperando você agora.' : 'Ninguém está esperando você agora.'
    if (others > 0) return null
    return failed ? FAILED_READ : 'Ainda estou conferindo os avisos.'
  }
  const heading = () => {
    if (others === 0) return null
    if (requests > 0 || cards > 0) return 'Também tenho isto para contar:'
    return sure ? 'Mas tenho isto para contar:' : 'Tenho isto para contar:'
  }
  return { intro: intro(), heading: heading(), warning: failed && requests + others + cards > 0 ? FAILED_READ : null }
}
