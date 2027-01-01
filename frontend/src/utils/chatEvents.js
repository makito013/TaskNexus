import { parseUsageLimitNotice, parseUsageReport, resolveResetTime } from './usageText.js'

// Pure reducer of the chat: folds the frames of /ws/chat/{key} (contract 4) into the state the
// screen renders. No React, no I/O. `reduceChat(state, event)` never mutates `state` and is
// idempotent per `seq`: an event with an integer `seq <= state.lastSeq` returns the same state.
//
// State
//   messages     ordered thread items (`kind`):
//                  user    { id, clientMsgId, messageId, text, origin, status: 'sending'|'sent'|'failed'|'discarded',
//                            errorCode, discardReason: 'interrupted'|'closed'|'dispatch_failed' }
//                  agent   { id, messageId, text, parts: [{type:'text',text}|{type:'tool',toolUseId}],
//                            model, origin, streaming, interrupted }
//                  notice  { id, noticeKind, text }             system.notice
//                  divider { id, variant, ... }                 'model' | 'reset' | 'new_conversation'
//                                                               | 'history_imported'
//                                                               | 'queue_discarded' { reason, count }
//                  error   { id, text, detail }                 a turn that ended with an error
//   toolsById    { [tool_use_id]: { id, name, input, status, permissionId, result, parentToolUseId } }
//                status: 'running' | 'waiting' | 'done' | 'failed' | 'denied' | 'cancelled'
//                `parentToolUseId`: the tool use that spawned the sub-agent that runs this tool (null for
//                the main agent). A sub-agent's tool is never in `toolOrder` nor in `messages`.
//   toolOrder    tool ids of the main agent in arrival order
//   subagents    { order: [parentToolUseId] (start order), byId: { [parentToolUseId]: { id, taskId,
//                description, type, background, status: 'running'|'completed'|'failed'|'stopped'|'unresponsive',
//                startedAt,
//                endedAt (ms), lastTool (live only), usage, summary, items: [tool_use_id], dropped } } }
//                An entry is born only from `subagent.started` or an event that carries the parent (C17): the
//                Agent/Task tool use of the main agent only enriches it, so an old log keeps an empty list.
//   cards        permission cards: { id, kind: 'tool'|'question'|'plan', toolName, toolUseId, input,
//                allowSession, suggestionsAvailable, connector, status: 'pending'|'allowed'|'denied'
//                |'expired'|'cancelled', scope, by, message, decidedElsewhere, agentId, parentToolUseId,
//                browserName, otherBrowserNames (only of a request with the reason 'browser_action') }
//   pendingCount cards still pending
//   queue        messages sent during a turn that wait for the next one (ADR-06), in send order:
//                  user { id, clientMsgId, messageId, requestId, text, status: 'queued', pending, seq, ts }
//                  `pending`: this client sent it and the server has not echoed it yet
//   turn         { running, startedAt (ms), tool (name of the tool in flight), interrupting }
//                `running` stays true between two turns of the queue (it is never "idle" in between)
//   banner       null | { kind: 'spawn_failed', reason, detail } | { kind: 'resume_failed', detail }
//                | { kind: 'engine_unavailable', detail } | { kind: 'history_import_failed', reason }
//   closedReason null | 'idle' | 'terminated' | 'switched_to_pty' | 'shutdown' | 'capacity'
//   model, mode  last model / permission mode announced (see "model vocabulary")
//   lastSeq      highest persisted seq folded in, or covered by a replay that ended (the `since` of a reconnect)
//   sessionState last `session.state` frame (ephemeral)
//   replayComplete, resyncing (the socket dropped and the next connection's replay has not ended),
//   commandsVersion (bumped by `commands.changed`), lastTurn, rejected, rateLimit
//   usageLimit   null | { window, resets, timeZone, resetsAt (ms | null), exact } while a usage limit is hit; cleared by a
//                turn that ends without error or a rate_limit frame back to "allowed" (the screen hides it at resetsAt)
//
// Model vocabulary: a model change is announced twice, first the alias the user chose
// (`haiku`) and then the name the CLI resolved (`claude-haiku-...`) in the next `init`. Both
// are `model.changed`; the last one wins in `state.model`, and two consecutive announcements
// with no message in between share ONE divider (the divider shows the last name).
//
// Local events (never sent by the server, fed by the session hook):
//   local.send { client_msg_id, request_id, text }   optimistic user message
//   local.decision { id, behavior, scope, message }  this client decided a card
//   local.decision_failed { id }                     the decision request failed: undo local.decision
//   local.interrupt {}                               this client asked to interrupt
//   local.refusal_returned { client_msg_id }         the text of a queue_full refusal went back to the field: its
//                                                    "Não enviada" bubble goes away
//   local.subagent_interior { parent_tool_use_id, events }   the whole log of what one sub-agent did, read over
//                                                    REST (rows { seq, ts, kind, payload }): the replay may leave it out
//   local.connection_lost { keep }                   the socket dropped: a "sending" message whose
//                                                    request id is not in `keep` (still queued) was
//                                                    handed to a socket that may be dead -> "failed"
//
// The queue (ADR-06): `message.user` with `delivery: 'queued'` puts the message in `queue`;
// `message.dequeued` moves it to the end of `messages` (the turn that takes it starts there);
// `message.discarded` turns it into a 'discarded' bubble and adds ONE 'queue_discarded' divider.
// A reconnect is incremental (`since` = lastSeq), so the queue is never rebuilt at `replay.complete`;
// only a server that says it is stopped with nothing queued (a backend that died without telling) makes
// the screen discard what it still holds, and that is undone if the server speaks of the message after all.
const INTERRUPT_REASONS = new Set(['aborted_streaming', 'aborted_tools'])
const ENVELOPE_KEYS = new Set(['type', 'session_key', 'seq', 'ts'])
const FAILED_BANNER_KINDS = new Set(['spawn_failed', 'resume_failed', 'engine_unavailable'])

export function createChatState() {
  return {
    messages: [],
    toolsById: {},
    toolOrder: [],
    cards: [],
    pendingCount: 0,
    queue: [],
    subagents: { order: [], byId: {} },
    // Card 339: the shells the agent left running in the background, task id -> 'running' | 'ended'.
    shells: {},
    turn: { running: false, startedAt: null, tool: null, interrupting: false },
    banner: null,
    closedReason: null,
    model: null,
    mode: null,
    lastSeq: 0,
    sessionState: null,
    sessionInfo: null,
    replayComplete: false,
    resyncing: false,
    commandsVersion: 0,
    lastTurn: null,
    rejected: null,
    rateLimit: null,
    usageLimit: null,
    localDecisions: {},
  }
}

function nowMs(event) {
  return typeof event.ts === 'number' ? Math.round(event.ts * 1000) : Date.now()
}

function withMessages(state, messages) {
  return { ...state, messages }
}

function replaceAt(list, index, item) {
  return list.map((entry, position) => (position === index ? item : entry))
}

function findAgentIndex(messages, messageId) {
  return messages.findIndex((item) => item.kind === 'agent' && item.messageId === messageId)
}

function joinText(parts) {
  return parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n\n')
}

// -- the queue ---------------------------------------------------------------------------------

function isUser(item, clientMsgId) {
  return item.kind === 'user' && clientMsgId != null && item.clientMsgId === clientMsgId
}

// Turns the matching items of `queue` into discarded bubbles at the end of the thread. A message that already
// left the queue (the server discards it too after a dispatch that failed) is marked where it is, and only when
// the server says so: `local` marks a discard the screen decided on its own (the server may still contradict
// it), and that one never touches the thread.
function discardItems(state, matches, reason, local) {
  const keep = []
  const moved = []
  for (const item of state.queue) (matches(item) ? moved : keep).push(item)
  const asDiscarded = (item) => ({
    ...item,
    status: 'discarded',
    pending: false,
    discardReason: reason,
    localDiscard: local ? true : undefined,
  })
  const messages = local ? state.messages : state.messages.map((item) => (item.kind === 'user' && matches(item) ? asDiscarded(item) : item))
  return { ...state, queue: keep, messages: [...messages, ...moved.map(asDiscarded)] }
}

function discardQueueLocally(state, reason) {
  return state.queue.length === 0 ? state : discardItems(state, () => true, reason, true)
}

// A message of the queue leaves it: it becomes an ordinary user message at the end of the thread.
function enterThread(state, item, patch) {
  const { localDiscard: _local, pending: _pending, ...rest } = item
  return {
    ...state,
    queue: state.queue.filter((entry) => entry.id !== item.id),
    messages: [
      ...state.messages.filter((entry) => entry.id !== item.id),
      { ...rest, status: 'sent', discardReason: undefined, ...patch },
    ],
  }
}

function onMessageDequeued(state, event) {
  const id = event.message_id ?? null
  const waiting = state.queue.find((item) => item.messageId === id)
  const undone = waiting ? null : state.messages.find((item) => item.kind === 'user' && item.messageId === id && item.localDiscard)
  const item = waiting ?? undone
  // A new turn starts here (its clock restarts), whether or not this screen knew the message.
  const turn = { ...state.turn, running: true, startedAt: nowMs(event) }
  if (!id || !item) return { ...state, turn }
  return { ...enterThread(state, item, { seq: event.seq, ts: event.ts }), turn }
}

// 'dispatch_failed': the process is alive but refused the message taken out of the queue.
const DISCARD_REASONS = new Set(['interrupted', 'closed', 'dispatch_failed'])

function onMessageDiscarded(state, event) {
  const ids = new Set(Array.isArray(event.message_ids) ? event.message_ids : [])
  if (ids.size === 0) return state
  const reason = DISCARD_REASONS.has(event.reason) ? event.reason : 'interrupted'
  const next = discardItems(state, (item) => ids.has(item.messageId), reason, false)
  return withMessages(next, [
    ...next.messages,
    { id: `d:${event.seq}`, kind: 'divider', variant: 'queue_discarded', reason, count: ids.size },
  ])
}

// The server says it is stopped with nothing queued while the screen still holds waiting messages: the
// backend died without discarding them (a graceful close discards first, with an event).
function discardOrphans(state) {
  const info = state.sessionState
  if (state.queue.length === 0 || !info || info.process !== 'stopped' || info.queued !== 0) return state
  return discardQueueLocally(state, 'closed')
}

// -- tools -------------------------------------------------------------------------------------

// While `reduceChatEvents` runs: the maps (`toolsById`, `shells`) it made, which no one else has yet. They are changed in
// place, because a copy per event makes a long conversation slow to open (card 423). null outside a batch.
let batchMaps = null

function withEntry(map, id, value) {
  if (batchMaps?.has(map)) {
    map[id] = value
    return map
  }
  const copy = { ...map, [id]: value }
  batchMaps?.add(copy)
  return copy
}

function upsertTool(state, id, patch) {
  if (!id) return state
  const existing = state.toolsById[id]
  const tool = {
    id,
    name: null,
    input: null,
    status: 'running',
    permissionId: null,
    result: null,
    ...existing,
    ...patch,
  }
  return {
    ...state,
    toolsById: withEntry(state.toolsById, id, tool),
    toolOrder: existing ? state.toolOrder : [...state.toolOrder, id],
  }
}

const OPEN_TOOL_STATUSES = new Set(['running', 'waiting'])

function derived(state) {
  const pendingCount = state.cards.filter((card) => card.status === 'pending').length
  let tool = null
  if (state.turn.running) {
    for (let index = state.toolOrder.length - 1; index >= 0; index -= 1) {
      const candidate = state.toolsById[state.toolOrder[index]]
      if (candidate && OPEN_TOOL_STATUSES.has(candidate.status)) {
        tool = candidate.name
        break
      }
    }
  }
  if (pendingCount === state.pendingCount && tool === state.turn.tool) return state
  return { ...state, pendingCount, turn: { ...state.turn, tool } }
}

function cancelOpenTools(state) {
  let toolsById = state.toolsById
  for (const id of state.toolOrder) {
    const tool = toolsById[id]
    if (OPEN_TOOL_STATUSES.has(tool.status)) {
      toolsById = withEntry(toolsById, id, { ...tool, status: 'cancelled' })
    }
  }
  return toolsById === state.toolsById ? state : { ...state, toolsById }
}

// -- sub-agents (fatia 4) -----------------------------------------------------------------------

export const SPAWNING_TOOLS = new Set(['Agent', 'Task'])

// What the Agent/Task tool use, of the main agent or of another sub-agent, says about the sub-agent it spawns.
function spawnInfo(state, parent) {
  const tool = state.toolsById[parent]
  const input = tool && SPAWNING_TOOLS.has(tool.name) && tool.input && typeof tool.input === 'object' ? tool.input : {}
  return {
    description: typeof input.description === 'string' ? input.description : '',
    type: typeof input.subagent_type === 'string' ? input.subagent_type : null,
    background: input.run_in_background === true,
  }
}

function patchSubagent(state, parent, event, patch) {
  if (!parent) return state
  const existing = state.subagents.byId[parent]
  const base = existing ?? {
    id: parent,
    taskId: null,
    ...spawnInfo(state, parent),
    status: 'running',
    startedAt: nowMs(event),
    endedAt: null,
    lastTool: null,
    usage: null,
    summary: '',
    items: [],
    dropped: 0,
  }
  const entry = { ...base, ...(typeof patch === 'function' ? patch(base) : patch) }
  return {
    ...state,
    subagents: {
      order: existing ? state.subagents.order : [...state.subagents.order, parent],
      byId: { ...state.subagents.byId, [parent]: entry },
    },
  }
}

function withItem(toolUseId) {
  return (entry) => (entry.items.includes(toolUseId) ? {} : { items: [...entry.items, toolUseId] })
}

// A tool of a sub-agent: in `toolsById` with its parent, out of `toolOrder` (C18: it may have entered there
// through a permission card that came before its call).
function upsertSubagentTool(state, id, parent, patch) {
  const next = upsertTool(state, id, { ...patch, parentToolUseId: parent })
  return { ...next, toolOrder: next.toolOrder.filter((entry) => entry !== id) }
}

// A start after an end is a new run of the same sub-agent (the main agent wrote to it again, card 423): it is running
// once more, with the clock of this run, the description it always had and what this start says about the background.
function onSubagentStarted(state, event) {
  return patchSubagent(state, event.parent_tool_use_id, event, (entry) => {
    const resumed = entry.endedAt !== null
    return {
      taskId: event.task_id ?? entry.taskId,
      description: (resumed ? entry.description || event.description : event.description || entry.description) || '',
      type: event.subagent_type ?? entry.type,
      background: Boolean(event.background) || (!resumed && entry.background),
      status: 'running',
      startedAt: nowMs(event),
      endedAt: null,
      lastTool: null,
    }
  })
}

// `unresponsive`: a background sub-agent the server gave up on after a long silence (how it ended is not known).
const SUBAGENT_END_STATUSES = new Set(['completed', 'failed', 'stopped', 'unresponsive'])

function onSubagentEnded(state, event) {
  return patchSubagent(state, event.parent_tool_use_id, event, (entry) => ({
    status: SUBAGENT_END_STATUSES.has(event.status) ? event.status : 'failed',
    endedAt: nowMs(event),
    lastTool: null,
    summary: event.summary ?? entry.summary,
    usage: event.usage ?? entry.usage,
    dropped: typeof event.dropped === 'number' ? Math.max(event.dropped, entry.dropped) : entry.dropped,
  }))
}

function onSubagentProgress(state, event) {
  const entry = state.subagents.byId[event.parent_tool_use_id]
  if (!entry || entry.status !== 'running') return state
  return patchSubagent(state, entry.id, event, { lastTool: event.last_tool_name ?? entry.lastTool, usage: event.usage ?? entry.usage })
}

function onSubagentTruncated(state, event) {
  return patchSubagent(state, event.parent_tool_use_id, event, (entry) => ({
    dropped: Math.max(typeof event.dropped === 'number' ? event.dropped : 0, entry.dropped),
  }))
}

function onSubagentAssistant(state, event) {
  const parent = event.parent_tool_use_id
  let next = patchSubagent(state, parent, event, {})
  for (const block of Array.isArray(event.blocks) ? event.blocks : []) {
    if (block.type !== 'tool_use' || !block.id) continue
    next = upsertSubagentTool(next, block.id, parent, {
      name: block.name ?? null,
      input: block.input ?? null,
      ...(next.toolsById[block.id] ? {} : { status: 'running' }),
    })
    next = patchSubagent(next, parent, event, withItem(block.id))
  }
  return next
}

// Without a lifecycle (a CLI that sends no task messages) the result of the spawning tool ends a sub-agent
// that runs in the foreground. A background one gets that result at once, so it never ends there.
function endedBySpawningResult(state, event) {
  const entry = state.subagents.byId[event.tool_use_id]
  if (!entry || entry.taskId || entry.background || entry.status !== 'running') return state
  return patchSubagent(state, entry.id, event, { status: event.is_error ? 'failed' : 'completed', endedAt: nowMs(event) })
}

// Ended for sure. Not `unresponsive`: that one may still be working.
const SUBAGENT_OVER_STATUSES = new Set(['completed', 'failed', 'stopped'])

// A tool with no result of a sub-agent that is over will never have one.
export function isAbandonedTool(tool, subagentStatus) {
  return SUBAGENT_OVER_STATUSES.has(subagentStatus) && !tool.result && OPEN_TOOL_STATUSES.has(tool.status)
}

// The calls and results of the fetched rows by tool use id, in log order.
function readInterior(rows) {
  const tools = new Map()
  const patch = (id, fields) => tools.set(id, { name: null, input: null, result: null, ...tools.get(id), ...fields })
  for (const { kind, payload } of rows) {
    if (kind === 'message.assistant') {
      for (const block of Array.isArray(payload.blocks) ? payload.blocks : []) {
        if (block.type === 'tool_use' && block.id) patch(block.id, { name: block.name ?? null, input: block.input ?? null })
      }
    } else if (kind === 'tool.result' && payload.tool_use_id) {
      patch(payload.tool_use_id, { result: toolResultOf(payload) })
    }
  }
  return tools
}

// What the server read of one sub-agent joins what this screen already has of it. It is older than what came live, so
// a result that is here stays; and it is the whole log, so its order comes first. Not an event of the conversation:
// `lastSeq` does not move.
//
// The status of a tool gives way to a result only the log had: an open one always, and a cancelled one when it was
// cancelled here for having no result (its turn was interrupted). A cancelled approval stays: that tool never ran.
function onSubagentInterior(state, event) {
  const parent = event.parent_tool_use_id
  const entry = state.subagents.byId[parent]
  if (!entry) return state
  const fetched = readInterior(event.events ?? [])
  const items = [...fetched.keys(), ...entry.items.filter((id) => !fetched.has(id))]
  const refused = new Set(state.cards.filter((card) => card.status === 'cancelled' || card.status === 'expired').map((card) => card.toolUseId))
  const toolsById = { ...state.toolsById }
  for (const id of items) {
    const known = toolsById[id]
    const read = fetched.get(id)
    const result = known?.result ?? read?.result ?? null
    let status = known?.status ?? 'running'
    const assumedOver = status === 'cancelled' && !known.result && !refused.has(id)
    if (result && (OPEN_TOOL_STATUSES.has(status) || assumedOver)) status = result.isError ? 'failed' : 'done'
    const tool = {
      permissionId: null,
      ...known,
      id,
      name: read?.name ?? known?.name ?? null,
      input: read?.input ?? known?.input ?? null,
      status,
      result,
      parentToolUseId: parent,
    }
    toolsById[id] = isAbandonedTool(tool, entry.status) ? { ...tool, status: 'cancelled' } : tool
  }
  return {
    ...state,
    toolsById,
    toolOrder: state.toolOrder.filter((id) => !fetched.has(id)),
    subagents: { ...state.subagents, byId: { ...state.subagents.byId, [parent]: { ...entry, items } } },
  }
}

// The turn was interrupted or the process is gone: the sub-agents it ran in the foreground stop, and their
// open tools are cancelled. `everything` (the process closed) also stops the background ones.
function stopSubagents(state, event, everything) {
  let next = state
  for (const id of state.subagents.order) {
    const entry = next.subagents.byId[id]
    if (entry.status !== 'running' || (entry.background && !everything)) continue
    let toolsById = next.toolsById
    for (const toolId of entry.items) {
      const tool = toolsById[toolId]
      if (tool && OPEN_TOOL_STATUSES.has(tool.status)) toolsById = withEntry(toolsById, toolId, { ...tool, status: 'cancelled' })
    }
    next = patchSubagent({ ...next, toolsById }, id, event, { status: 'stopped', endedAt: nowMs(event), lastTool: null })
  }
  return next
}

// -- background shells (card 339) ------------------------------------------------------------------

export function runningShellCount(state) {
  return Object.values(state.shells ?? {}).filter((status) => status === 'running').length
}

function onShellStarted(state, event) {
  if (!event.task_id || state.shells[event.task_id]) return state
  return { ...state, shells: withEntry(state.shells, event.task_id, 'running') }
}

function onShellEnded(state, event) {
  if (state.shells[event.task_id] !== 'running') return state
  return { ...state, shells: withEntry(state.shells, event.task_id, 'ended') }
}

// The process is gone (closed, or a new one started): no shell of it runs on.
function endShells(state) {
  if (runningShellCount(state) === 0) return state
  return { ...state, shells: Object.fromEntries(Object.keys(state.shells).map((id) => [id, 'ended'])) }
}

// -- handlers ----------------------------------------------------------------------------------

// A new process: whatever sub-agent an earlier one still had running died with it (a backend killed without closing
// leaves no end in the log; the server writes one at boot and at the next start, this covers an older log and an
// entry born without `subagent.started`). Read the same way on every replay, so no page keeps one running.
function onSessionStarted(state, event) {
  const banner = state.banner && FAILED_BANNER_KINDS.has(state.banner.kind) ? null : state.banner
  return {
    ...endShells(stopSubagents(state, event, true)),
    banner,
    closedReason: null,
    model: event.model || state.model,
    mode: event.permission_mode || state.mode,
    sessionInfo: {
      claudeSessionId: event.claude_session_id ?? null,
      cwd: event.cwd ?? null,
      additionalDirectories: event.additional_directories ?? [],
      claudeCodeVersion: event.claude_code_version ?? null,
      mcpServers: event.mcp_servers ?? [],
    },
  }
}

function onSessionIdChanged(state, event) {
  if (state.messages.length === 0) return state
  return withMessages(state, [
    ...state.messages,
    { id: `d:${event.seq}`, kind: 'divider', variant: 'new_conversation' },
  ])
}

function onSessionReset(state, event) {
  const cards = state.cards.map((card) => (card.status === 'pending' ? { ...card, status: 'cancelled', by: 'system' } : card))
  // The conversation starts over: no sub-agent of the old one is still working (card 334 reads `running` entries).
  return cancelOpenTools({
    ...stopSubagents(state, event, true),
    cards,
    banner: null,
    closedReason: null,
    turn: { running: false, startedAt: null, tool: null, interrupting: false },
    messages: [
      ...state.messages.map((item) => (item.kind === 'agent' && item.streaming ? { ...item, streaming: false } : item)),
      { id: `d:${event.seq}`, kind: 'divider', variant: 'reset' },
    ],
  })
}

function onSessionResetWithQueue(state, event) {
  return onSessionReset(discardQueueLocally(state, 'closed'), event)
}

function onMessageUser(state, event) {
  const clientMsgId = event.client_msg_id ?? null
  const queued = event.delivery === 'queued'
  const item = {
    id: `u:${clientMsgId ?? event.seq}`,
    kind: 'user',
    clientMsgId,
    messageId: event.message_id ?? null,
    text: event.text ?? '',
    origin: event.origin ?? 'ui',
    status: queued ? 'queued' : 'sent',
    errorCode: null,
    seq: event.seq,
    ts: event.ts,
  }
  const waiting = state.queue.findIndex((entry) => isUser(entry, clientMsgId))
  const inThread = state.messages.findIndex((entry) => isUser(entry, clientMsgId))
  // A bubble the screen discarded on its own that the server speaks of after all comes back, at the event.
  const undone = inThread >= 0 && Boolean(state.messages[inThread].localDiscard)
  const withoutThreadCopy = inThread >= 0 ? state.messages.filter((_entry, position) => position !== inThread) : state.messages
  if (queued) {
    // The screen may have thought the chat idle and shown it as sent: it waits, as the server says.
    const queue = waiting >= 0 ? replaceAt(state.queue, waiting, item) : [...state.queue, item]
    return { ...state, queue, messages: withoutThreadCopy }
  }
  const queue = waiting >= 0 ? state.queue.filter((_entry, position) => position !== waiting) : state.queue
  let messages
  if (waiting >= 0 || undone) messages = [...withoutThreadCopy, item]
  else if (inThread >= 0) messages = replaceAt(state.messages, inThread, item)
  else messages = [...state.messages, item]
  const starts = item.origin !== 'import'
  return {
    ...state,
    queue,
    messages,
    turn: starts
      ? { ...state.turn, running: true, startedAt: state.turn.running ? state.turn.startedAt : nowMs(event) }
      : state.turn,
  }
}

function onMessageDelta(state, event) {
  const messageId = event.message_id
  const text = event.text ?? ''
  const index = findAgentIndex(state.messages, messageId)
  if (index < 0) {
    return withMessages(state, [
      ...state.messages,
      {
        id: `a:${messageId}`,
        kind: 'agent',
        messageId,
        text,
        parts: [{ type: 'text', text }],
        model: null,
        origin: 'live',
        streaming: true,
        interrupted: false,
        seq: null,
        ts: event.ts,
      },
    ])
  }
  const current = state.messages[index]
  if (!current.streaming) return state // a late delta of a message that is already final
  const merged = current.text + text
  return withMessages(state, replaceAt(state.messages, index, {
    ...current,
    text: merged,
    parts: [{ type: 'text', text: merged }],
  }))
}

function onMessageAssistant(state, event) {
  if (event.parent_tool_use_id) return onSubagentAssistant(state, event)
  const blocks = Array.isArray(event.blocks) ? event.blocks : []
  let next = state
  const parts = []
  for (const block of blocks) {
    if (block.type === 'text') {
      parts.push({ type: 'text', text: block.text ?? '' })
    } else if (block.type === 'tool_use') {
      parts.push({ type: 'tool', toolUseId: block.id })
      next = upsertTool(next, block.id, {
        name: block.name ?? null,
        input: block.input ?? null,
        ...(next.toolsById[block.id] ? {} : { status: 'running' }),
      })
    }
  }
  const index = findAgentIndex(next.messages, event.message_id)
  const existing = index >= 0 ? next.messages[index] : null
  // A streamed bubble is replaced by the final one; a second final event of the same message
  // (the SDK can split one message into several) extends it.
  const keptParts = existing && !existing.streaming
    ? [
        ...existing.parts,
        ...parts.filter((part) => part.type === 'text' || !existing.parts.some((old) => old.type === 'tool' && old.toolUseId === part.toolUseId)),
      ]
    : parts
  const item = {
    id: existing?.id ?? `a:${event.message_id ?? event.seq}`,
    kind: 'agent',
    messageId: event.message_id ?? null,
    text: joinText(keptParts),
    parts: keptParts,
    model: event.model ?? existing?.model ?? null,
    origin: event.origin ?? 'live',
    streaming: false,
    interrupted: false,
    seq: event.seq,
    ts: event.ts,
  }
  return withMessages(next, index >= 0 ? replaceAt(next.messages, index, item) : [...next.messages, item])
}

function toolResultOf(event) {
  return {
    summary: event.summary ?? '',
    content: event.content ?? '',
    truncated: Boolean(event.truncated),
    isError: Boolean(event.is_error),
  }
}

function onToolResult(state, event) {
  const existing = state.toolsById[event.tool_use_id]
  const keepsStatus = existing && (existing.status === 'denied' || existing.status === 'cancelled')
  const patch = {
    status: keepsStatus ? existing.status : event.is_error ? 'failed' : 'done',
    result: toolResultOf(event),
  }
  const parent = event.parent_tool_use_id
  if (!parent || !event.tool_use_id) return endedBySpawningResult(upsertTool(state, event.tool_use_id, patch), event)
  const next = upsertSubagentTool(state, event.tool_use_id, parent, patch)
  return patchSubagent(next, parent, event, withItem(event.tool_use_id))
}

// The CLI says a usage limit was hit with a `<synthetic>` notice ("You've hit your 5-hour limit · resets 2:10am
// (America/Sao_Paulo)") right before the turn ends with api_error; /usage answers with another one. Both are read
// here: the limit goes to `usageLimit` (the screen shows it over the composer) and the report to a `usage` item.
function onSyntheticNotice(state, event) {
  const limit = parseUsageLimitNotice(event.text)
  if (limit) {
    const previous = state.usageLimit
    // The exact instant of a live rate_limit frame wins, unless it belongs to a limit that already reset.
    const exact = Boolean(previous?.exact) && previous.resetsAt > nowMs(event)
    const resetsAt = exact ? previous.resetsAt : resolveResetTime(limit.resets, limit.timeZone, nowMs(event))
    return withMessages(
      { ...state, usageLimit: { ...limit, resetsAt, exact } },
      [...state.messages, { id: `d:${event.seq}`, kind: 'divider', variant: 'usage_limit' }],
    )
  }
  const report = parseUsageReport(event.text)
  if (report) {
    return withMessages(state, [
      ...state.messages,
      { id: `n:${event.seq}`, kind: 'usage', seq: event.seq, ts: nowMs(event), report, text: event.text },
    ])
  }
  return null
}

// A live `rate_limit` frame carries the exact reset instant (unix seconds) of a rejected window; "allowed" again
// means the limit is over.
function onRateLimit(state, event) {
  const info = event.detail?.rate_limit_info ?? null
  const next = { ...state, rateLimit: event.detail ?? null }
  if (info?.status === 'allowed') return { ...next, usageLimit: null }
  if (info?.status !== 'rejected' || typeof info.resets_at !== 'number') return next
  const previous = state.usageLimit
  return {
    ...next,
    usageLimit: {
      window: previous?.window ?? info.rate_limit_type ?? null,
      resets: previous?.resets ?? null,
      timeZone: previous?.timeZone ?? null,
      resetsAt: info.resets_at * 1000,
      exact: true,
    },
  }
}

function onSystemNotice(state, event) {
  if (event.kind === 'synthetic') {
    const read = onSyntheticNotice(state, event)
    if (read) return read
  }
  return withMessages(state, [
    ...state.messages,
    { id: `n:${event.seq}`, kind: 'notice', noticeKind: event.kind ?? null, text: event.text ?? '' },
  ])
}

// The sub-agent that asks, when the request does not name its parent and its call is not here (the replay left it out):
// the asking agent is the task. The first entry, which is where a resumed one of an older log has its actions.
function parentOfTask(state, taskId) {
  if (!taskId) return null
  return state.subagents.order.find((id) => state.subagents.byId[id].taskId === taskId) ?? null
}

function onPermissionRequest(state, event) {
  if (state.cards.some((card) => card.id === event.id)) return state
  const card = {
    id: event.id,
    kind: event.kind ?? 'tool',
    toolName: event.tool_name ?? null,
    toolUseId: event.tool_use_id ?? null,
    input: event.input ?? null,
    allowSession: Boolean(event.allow_session),
    suggestionsAvailable: Boolean(event.suggestions_available),
    connector: event.connector ?? null,
    // Why a gate of the product turned the request into an ask: 'outside_folders' | 'protected_path' |
    // 'shell_in_accept_edits' | 'protected_tool' | 'browser_action' | null (an older server sends none); the sub-agent that asks, null for the main agent.
    reason: event.reason ?? null,
    agentId: event.agent_id ?? null,
    // The tool use that spawned the sub-agent asking (null: the main agent, or a server that does not say).
    parentToolUseId: event.parent_tool_use_id ?? null,
    // The browser to select, or the one in use for an action (null: not known), and the other connected ones.
    browserName: event.browser_name ?? null,
    otherBrowserNames: Array.isArray(event.other_browser_names) ? event.other_browser_names : [],
    status: 'pending',
    scope: null,
    by: null,
    message: null,
    decidedElsewhere: false,
    seq: event.seq,
    ts: event.ts,
  }
  let next = { ...state, cards: [...state.cards, card] }
  const tool = next.toolsById[card.toolUseId]
  if (card.toolUseId && !(tool && tool.result)) {
    const patch = {
      name: tool?.name ?? card.toolName,
      input: tool?.input ?? card.input,
      status: 'waiting',
      permissionId: card.id,
    }
    const parent = card.parentToolUseId ?? tool?.parentToolUseId ?? parentOfTask(state, card.agentId)
    next = parent
      ? patchSubagent(upsertSubagentTool(next, card.toolUseId, parent, patch), parent, event, withItem(card.toolUseId))
      : upsertTool(next, card.toolUseId, patch)
  }
  return next
}

function onPermissionResolved(state, event) {
  const index = state.cards.findIndex((card) => card.id === event.id)
  if (index < 0) return state
  const card = state.cards[index]
  const decided = event.status === 'allowed' || event.status === 'denied'
  const resolved = {
    ...card,
    status: event.status,
    scope: event.scope ?? 'once',
    by: event.by ?? null,
    message: event.message ?? null,
    decidedElsewhere: decided && event.by !== 'system' && !state.localDecisions[card.id],
  }
  let next = { ...state, cards: replaceAt(state.cards, index, resolved) }
  const tool = card.toolUseId ? next.toolsById[card.toolUseId] : null
  if (tool && tool.status === 'waiting') {
    const status = event.status === 'allowed' ? 'running' : event.status === 'denied' ? 'denied' : 'cancelled'
    next = upsertTool(next, tool.id, { status })
  }
  return next
}

function onTurnEnded(state, event) {
  const interrupted = Boolean(event.is_error) && (state.turn.interrupting || INTERRUPT_REASONS.has(event.terminal_reason))
  const failed = Boolean(event.is_error) && !interrupted
  let messages = state.messages.map((item) => (
    item.kind === 'agent' && item.streaming ? { ...item, streaming: false, interrupted } : item
  ))
  // "Turno interrompido. N mensagens da fila foram descartadas." already says it: no second divider.
  const last = messages[messages.length - 1]
  const saidAlready = last && last.kind === 'divider' && last.variant === 'queue_discarded' && last.reason === 'interrupted'
  if (interrupted && !saidAlready) messages = [...messages, { id: `d:${event.seq}`, kind: 'divider', variant: 'interrupted' }]
  // A turn that failed because a usage limit was hit: the notice over the composer says it (and when it resets).
  // A limit whose reset already passed explains nothing any more: that failure gets the generic error.
  const limit = state.usageLimit
  const limitActive = Boolean(limit) && (limit.resetsAt === null || limit.resetsAt > nowMs(event))
  if (failed && !limitActive) {
    messages = [...messages, {
      id: `e:${event.seq}`,
      kind: 'error',
      text: 'A resposta foi interrompida por um erro. Você pode enviar a mensagem de novo.',
      detail: [event.subtype, event.terminal_reason].filter(Boolean).join(' · '),
    }]
  }
  const ended = {
    ...state,
    messages,
    // A turn that ends without error proves the limit is over (the reset time is the other way out, on screen). Not a
    // local command (/usage, /context): it ends without error with num_turns 0, the model was never asked.
    usageLimit: limitActive && (event.is_error || event.num_turns === 0) ? limit : null,
    // The next message of the queue starts at once: the chat never turns "idle" between two turns.
    turn: { running: state.queue.length > 0, startedAt: state.queue.length > 0 ? nowMs(event) : null, tool: null, interrupting: false },
    lastTurn: {
      subtype: event.subtype ?? null,
      isError: Boolean(event.is_error),
      interrupted,
      terminalReason: event.terminal_reason ?? null,
      costUsd: event.cost_usd ?? null,
      durationMs: event.duration_ms ?? null,
      numTurns: event.num_turns ?? null,
      permissionDenials: event.permission_denials ?? [],
    },
  }
  return event.is_error ? stopSubagents(cancelOpenTools(ended), event, false) : ended
}

function onModelChanged(state, event) {
  const last = state.messages[state.messages.length - 1]
  const messages = last && last.kind === 'divider' && last.variant === 'model'
    ? replaceAt(state.messages, state.messages.length - 1, { ...last, model: event.model })
    : [...state.messages, { id: `d:${event.seq}`, kind: 'divider', variant: 'model', model: event.model }]
  return { ...state, model: event.model, messages }
}

// The process never took the messages that were still "Enviando…" when it failed to start: they are
// "Não enviada" (the user can send them again), not "sending" for ever.
function failPendingSends(state, code) {
  const pendingQueued = state.queue.filter((item) => item.pending)
  if (pendingQueued.length === 0 && !state.messages.some((item) => item.kind === 'user' && item.status === 'sending')) return state
  const failed = (item) => ({ ...item, status: 'failed', errorCode: code, pending: false })
  return {
    ...state,
    queue: state.queue.filter((item) => !item.pending),
    messages: [
      ...state.messages.map((item) => (item.kind === 'user' && item.status === 'sending' ? failed(item) : item)),
      ...pendingQueued.map(failed),
    ],
  }
}

function onStatus(state, event) {
  switch (event.code) {
    case 'spawn_failed':
      return failPendingSends({ ...state, banner: { kind: 'spawn_failed', reason: event.reason ?? null, detail: event.detail ?? null } }, event.code)
    case 'resume_failed':
      return failPendingSends({ ...state, banner: { kind: 'resume_failed', detail: event.detail ?? null } }, event.code)
    case 'engine_unavailable':
      return failPendingSends({ ...state, banner: { kind: 'engine_unavailable', detail: event.detail ?? null } }, event.code)
    case 'closed':
      return {
        ...endShells(stopSubagents(discardQueueLocally(state, 'closed'), event, true)),
        closedReason: event.reason ?? null,
        turn: { running: false, startedAt: null, tool: null, interrupting: false },
      }
    default:
      return state
  }
}

function onHistoryImported(state, event) {
  const messages = state.messages
  let start = messages.length
  while (start > 0 && messages[start - 1].origin === 'import') start -= 1
  const divider = { id: `d:${event.seq}`, kind: 'divider', variant: 'history_imported', count: event.count ?? 0 }
  return withMessages(state, [...messages.slice(0, start), divider, ...messages.slice(start)])
}

// The turn as the server's `session.state` says it: an interrupt belongs to the turn that was running, so it is
// forgotten with it (an old one must not disable "Interromper" for the next turn).
function settledTurn(state, running) {
  return { ...state.turn, running, startedAt: running ? state.turn.startedAt ?? Date.now() : null, interrupting: running ? state.turn.interrupting : false }
}

function onSessionState(state, event) {
  const info = Object.fromEntries(Object.entries(event).filter(([key]) => !ENVELOPE_KEYS.has(key)))
  const next = {
    ...state,
    sessionState: info,
    model: info.model || state.model,
    mode: info.permission_mode || state.mode,
  }
  if (!state.replayComplete) return next
  const running = info.turn === 'running'
  return discardOrphans({
    ...next,
    turn: running === state.turn.running ? state.turn : settledTurn(state, running),
  })
}

// `last_seq`: the end of the log this replay covered. Its last events may have been left out, so none brought that seq.
function onReplayComplete(state, event) {
  const running = state.sessionState ? state.sessionState.turn === 'running' : state.turn.running
  return discardOrphans({
    ...state,
    lastSeq: Math.max(state.lastSeq, event.last_seq ?? 0),
    replayComplete: true,
    resyncing: false,
    turn: running === state.turn.running ? state.turn : settledTurn(state, running),
  })
}

function onCommandRejected(state, event) {
  const rejected = { requestId: event.request_id ?? null, code: event.code ?? null, message: event.message ?? '' }
  const sameRequest = (item) => item.kind === 'user' && item.requestId != null && item.requestId === event.request_id
  const waiting = state.queue.findIndex((item) => item.pending && sameRequest(item))
  const sending = state.messages.findIndex((item) => item.status === 'sending' && sameRequest(item))
  const found = waiting >= 0 ? state.queue[waiting] : sending >= 0 ? state.messages[sending] : null
  if (!found) return { ...state, rejected }
  const queue = waiting >= 0 ? state.queue.filter((_item, position) => position !== waiting) : state.queue
  const failed = { ...found, status: 'failed', errorCode: rejected.code, pending: false }
  return {
    ...state,
    queue,
    // A full queue refuses the text, not the user: `text` lets the session hand it back to an empty field
    // (`local.refusal_returned` then takes the bubble away); otherwise the bubble stays "Não enviada".
    rejected: rejected.code === 'queue_full' ? { ...rejected, text: found.text, clientMsgId: found.clientMsgId } : rejected,
    messages: sending >= 0 ? replaceAt(state.messages, sending, failed) : [...state.messages, failed],
  }
}

function onRefusalReturned(state, event) {
  const returned = (item) => item.kind === 'user' && item.status === 'failed' && item.errorCode === 'queue_full' && item.clientMsgId === event.client_msg_id
  return state.messages.some(returned) ? withMessages(state, state.messages.filter((item) => !returned(item))) : state
}

function onLocalSend(state, event) {
  const known = (item) => isUser(item, event.client_msg_id)
  if (state.messages.some(known) || state.queue.some(known)) return state
  const item = {
    id: `u:${event.client_msg_id}`,
    kind: 'user',
    clientMsgId: event.client_msg_id,
    messageId: null,
    requestId: event.request_id ?? null,
    text: event.text ?? '',
    origin: 'ui',
    status: 'sending',
    errorCode: null,
    seq: null,
    ts: null,
  }
  // While a turn runs (or messages already wait) the server will queue it: it shows as waiting at once.
  if (state.turn.running || state.queue.length > 0) {
    return { ...state, queue: [...state.queue, { ...item, status: 'queued', pending: true }] }
  }
  return withMessages(state, [...state.messages, item])
}

// The frame of a "sending" message that was already handed to a socket may have died with it: the
// message is "Não enviada" (the user can send it again). One that is still queued leaves on the next
// connection and stays "sending". If the server did take it, the replay brings the echo
// (message.user with the same client_msg_id) and the bubble becomes "sent" again.
function onConnectionLost(state, event) {
  const keep = new Set(event.keep ?? [])
  const isLost = (item) => item.kind === 'user' && item.status === 'sending' && !keep.has(item.requestId)
  const isLostQueued = (item) => item.pending && !keep.has(item.requestId)
  // resyncing: from the drop until the next replay.complete (one per connection) a lost message may still
  // be echoed back, so the screen does not offer "Enviar de novo" yet.
  const base = state.resyncing ? state : { ...state, resyncing: true }
  const lostQueued = state.queue.filter(isLostQueued)
  if (!state.messages.some(isLost) && lostQueued.length === 0) return base
  const failed = (item) => ({ ...item, status: 'failed', errorCode: 'connection_lost', pending: false })
  return {
    ...base,
    queue: lostQueued.length > 0 ? state.queue.filter((item) => !isLostQueued(item)) : state.queue,
    messages: [...state.messages.map((item) => (isLost(item) ? failed(item) : item)), ...lostQueued.map(failed)],
  }
}

function onDecisionFailed(state, event) {
  if (!state.localDecisions[event.id]) return state
  const { [event.id]: _undone, ...rest } = state.localDecisions
  return { ...state, localDecisions: rest }
}

const HANDLERS = {
  'session.started': onSessionStarted,
  'session.resumed': onSessionStarted,
  'session.id_changed': onSessionIdChanged,
  'session.reset': onSessionResetWithQueue,
  'session.state': onSessionState,
  'message.user': onMessageUser,
  'message.dequeued': onMessageDequeued,
  'message.discarded': onMessageDiscarded,
  'message.delta': onMessageDelta,
  'message.assistant': onMessageAssistant,
  'tool.result': onToolResult,
  'subagent.started': onSubagentStarted,
  'subagent.progress': onSubagentProgress,
  'subagent.truncated': onSubagentTruncated,
  'subagent.ended': onSubagentEnded,
  'shell.started': onShellStarted,
  'shell.ended': onShellEnded,
  'system.notice': onSystemNotice,
  'permission.request': onPermissionRequest,
  'permission.resolved': onPermissionResolved,
  'turn.ended': onTurnEnded,
  'model.changed': onModelChanged,
  'mode.changed': (state, event) => ({ ...state, mode: event.permission_mode ?? state.mode }),
  'commands.changed': (state) => ({ ...state, commandsVersion: state.commandsVersion + 1 }),
  status: onStatus,
  'history.imported': onHistoryImported,
  'history.import_failed': (state, event) => ({ ...state, banner: { kind: 'history_import_failed', reason: event.reason ?? null } }),
  'replay.complete': onReplayComplete,
  rate_limit: onRateLimit,
  'command.rejected': onCommandRejected,
  'local.send': onLocalSend,
  'local.decision': (state, event) => ({
    ...state,
    localDecisions: { ...state.localDecisions, [event.id]: { behavior: event.behavior, scope: event.scope ?? 'once', message: event.message ?? null } },
  }),
  'local.decision_failed': onDecisionFailed,
  'local.connection_lost': onConnectionLost,
  'local.subagent_interior': onSubagentInterior,
  'local.refusal_returned': onRefusalReturned,
  'local.interrupt': (state) => ({ ...state, turn: { ...state.turn, interrupting: true } }),
  // The user closed a banner that offers it ("Fechar aviso"). The kind guards against closing a newer banner.
  'local.banner_dismissed': (state, event) => (state.banner?.kind === event.kind ? { ...state, banner: null } : state),
}

export function reduceChat(state, event) {
  if (!event || typeof event.type !== 'string') return state
  const persisted = typeof event.seq === 'number'
  if (persisted && event.seq <= state.lastSeq) return state
  const handler = HANDLERS[event.type]
  let next = handler ? handler(state, event) : state
  // `seq: null` events (commands.changed, deltas, session.state...) never move lastSeq.
  if (persisted) next = { ...next, lastSeq: event.seq }
  return derived(next)
}

// Same result as `reduceChat` event by event, and `state` is not touched either.
export function reduceChatEvents(state, events) {
  batchMaps = new Set()
  try {
    return events.reduce(reduceChat, state)
  } finally {
    batchMaps = null
  }
}
