// What waits for the person across the products, as ONE list. Pure, no React, no I/O: the inputs are the raw rows of
// the chats, the terminal sessions, the automation runs and the cards with questions. It is STATE (what is pending now), not the transitions that
// make a sound (utils/chatNotifications.js).
import { AUTOMATIONS_PATH, boardCardPath } from '../modules.js'
import { FAILURE_STATUSES, isActive, needsAttention } from '../modules/automations/runStates.js'
import { isAckedFailure, isUnseenFailure } from '../modules/automations/runsSeen.js'
import { DEFAULT_TITLE } from '../modules/chat/chatLabels.js'
import { parseSessionKey } from '../modules/projects/agentBoard.js'
import { isAutomationChat } from './automationChats.js'
import { chatPath } from './chatPath.js'

// Also the precedence when a conversation and a run are the same thing.
const TYPE_ORDER = { request: 0, problem: 1, done: 2 }
// Keys of the terminals an automation runs ("automation:<attempt>"): they carry no project.
const AUTOMATION_KEY_PREFIX = 'automation:'

// -> 'request' | 'done' | null. `attention_kind` outlives the ack, so it only counts together with `needs_attention`.
function typeOfRow(row) {
  if (row.live_status === 'awaiting_permission' || (row.pending_permissions ?? 0) > 0) return 'request'
  if (row.needs_attention !== true) return null
  if (row.attention_kind === 'question') return 'request'
  return row.attention_kind === 'finished' ? 'done' : null
}

const better = (a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type] || a.id.localeCompare(b.id)

export function compareAttentionItems(a, b) {
  const byType = TYPE_ORDER[a.type] - TYPE_ORDER[b.type]
  if (byType) return byType
  if (a.since !== b.since) {
    if (a.since === null) return 1
    if (b.since === null) return -1
    return a.since - b.since
  }
  return a.id.localeCompare(b.id)
}

// Run lookup by everything that ties a conversation to it. Every run counts, not only the ones that are a problem.
function indexRuns(runs) {
  const byId = new Map()
  const byKey = new Map()
  for (const run of runs) {
    byId.set(run.id, run)
    for (const attempt of run.attempts ?? []) {
      if (attempt.chat_session_key) byKey.set(attempt.chat_session_key, run)
      if (attempt.pty_key) byKey.set(attempt.pty_key, run)
    }
  }
  return { byId, byKey }
}

// One candidate per conversation key, out of the three sources.
function conversationsOf({ chats, hiddenChats, ptyPersisted, openKey }) {
  const found = new Map()
  const add = (key, row, source) => {
    if (!key || key === openKey) return
    const entry = found.get(key) ?? { key, chat: null, terminal: null, sources: new Set(), type: null }
    if (source === 'terminal') entry.terminal = row
    else entry.chat ??= row
    entry.sources.add(source)
    const type = typeOfRow(row)
    if (type && (entry.type === null || TYPE_ORDER[type] < TYPE_ORDER[entry.type])) entry.type = type
    found.set(key, entry)
  }
  for (const chat of chats) add(chat?.session_key, chat, 'chats')
  for (const chat of hiddenChats) add(chat?.session_key, chat, 'hidden')
  for (const [key, row] of Object.entries(ptyPersisted)) add(key, row ?? {}, 'terminal')
  return [...found.values()].filter((entry) => entry.type !== null)
}

// What is still pending, for the module rail: how many requests wait in each product, and the failed or flagged runs with
// the instant of each. `items` must come from a build WITHOUT `openKey`: a request is pending until it is answered,
// whether or not its conversation is on the screen.
export function pendingOf(items, runs) {
  const runsByItemId = new Map(runs.map((run) => [`run:${run.id}`, run]))
  const requests = { projects: 0, automations: 0 }
  const problems = []
  for (const item of items) {
    // The rail counts no request of the board: the assistant is what tells the cards.
    if (item.type === 'request' && Object.hasOwn(requests, item.product)) requests[item.product] += 1
    if (item.type !== 'problem') continue
    const run = runsByItemId.get(item.id)
    // A repeated failure only moves `ended_at`, and an `attention_at` written later is not a new failure.
    problems.push({ runId: run.id, at: run.ended_at ?? run.attention_at ?? 0 })
  }
  return { requests, problems }
}

export function buildAttentionItems({
  chats = [], hiddenChats = [], ptyPersisted = {}, runs = [], cards = [], seen = { at: 0, byId: {} }, openKey = null, agents = [], projectName = () => '',
}) {
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.nome]))
  const agentNameOf = (agentId) => (agentId ? agentNames.get(agentId) || agentId : null)
  const nameOfProject = (projectRef) => (projectRef ? projectName(projectRef) : '')
  const { byId, byKey } = indexRuns(runs)

  function conversationItem({ key, chat, terminal, sources, type }, run) {
    const meta = parseSessionKey(key)
    const agentName = agentNameOf(chat ? chat.agent_id : meta.agentId)
    const displayName = (chat?.display_name ?? terminal?.display_name)?.trim()
    const projectRef = chat ? chat.project_ref : key.startsWith(AUTOMATION_KEY_PREFIX) ? null : meta.projectKey
    const ofAutomation = Boolean(run) || sources.has('hidden') || isAutomationChat(chat)
    return {
      id: `chat:${key}`,
      type,
      product: ofAutomation ? 'automations' : 'projects',
      agentName,
      name: run ? run.automation_name : displayName || agentName || DEFAULT_TITLE,
      projectName: nameOfProject(run ? run.project_ref : projectRef),
      since: chat?.updated_at ?? null,
      target: chatPath(key),
    }
  }

  const runItem = (run) => ({
    id: `run:${run.id}`,
    type: 'problem',
    product: 'automations',
    agentName: agentNameOf(run.attempts?.at(-1)?.agent_id) ?? run.agent_kind ?? null,
    name: run.automation_name,
    projectName: nameOfProject(run.project_ref),
    since: run.attention_at ?? run.ended_at ?? null,
    target: `${AUTOMATIONS_PATH}/runs?run=${encodeURIComponent(run.id)}`,
  })

  // `lastQuestionId` is what tells a new question from one the person already ignored.
  const cardItem = (card) => ({
    id: `card:${card.card_id}`,
    type: 'request',
    product: 'board',
    agentName: null,
    name: card.titulo,
    projectName: nameOfProject(card.projeto_id),
    since: card.since,
    target: boardCardPath(card.card_id),
    lastQuestionId: card.last_question_id,
  })

  const standalone = cards.map(cardItem)
  const byRun = new Map()
  const keepBest = (runId, item) => {
    const current = byRun.get(runId)
    if (!current || better(item, current) < 0) byRun.set(runId, item)
  }

  for (const run of byId.values()) {
    // A seen failure also beats an `attention_at` that the last read still carries.
    if (!isAckedFailure(run, seen) && (needsAttention(run) || isUnseenFailure(run, seen))) keepBest(run.id, runItem(run))
  }
  for (const entry of conversationsOf({ chats, hiddenChats, ptyPersisted, openKey })) {
    const run = byKey.get(entry.key) ?? byId.get(entry.chat?.automation_run_id)
    // A finished turn says nothing while the run goes on or after it failed (the run is the notice), nor of a chat that
    // only the hidden list still carries.
    const hiddenOnly = entry.sources.size === 1 && entry.sources.has('hidden')
    // A run too old to be listed is still known by the mark of its failure.
    const muted = run
      ? isActive(run) || FAILURE_STATUSES.includes(run.status)
      : Object.hasOwn(seen.byId, entry.chat?.automation_run_id ?? '')
    if (entry.type === 'done' && (hiddenOnly || muted)) continue
    const item = conversationItem(entry, run)
    if (run) keepBest(run.id, item)
    else standalone.push(item)
  }

  return [...standalone, ...byRun.values()].sort(compareAttentionItems)
}
