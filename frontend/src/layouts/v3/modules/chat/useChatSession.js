import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { connect } from '../../../../services/chatSocket.js'
import { createChatState, reduceChat, reduceChatEvents } from '../../../../utils/chatEvents.js'
import { shouldAckChat, shouldAckTerminal } from '../../../../utils/chatNotifications.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { discardChatDrafts, restoredChatDrafts, saveChatDrafts } from './chatDraftStorage.js'

// Owner of the WebSocket of ONE conversation: opens /ws/chat/{key}, folds every frame into the chat
// state (utils/chatEvents.js) and exposes the actions the screen needs. It is one of the five
// writers of chatApi (chatWriteGuard): decide, open and reset live here.
//
// It is mounted by ChatSessionHost, ABOVE the screen area of the shell, so switching to another
// module and coming back keeps the same socket (CA38). The effect is keyed by the session key only:
// the cleanup closes the socket (idempotent), so the StrictMode mount -> cleanup -> mount leaves
// exactly one live socket, and a late callback of a closed socket is ignored.
//
// Local events fed to the reducer BEFORE the matching command leaves (the reducer needs them):
//   local.send        optimistic user bubble (client_msg_id + request_id)
//   local.decision    "decided by me" (so another device is told apart)
//   local.decision_failed   the decision request failed: the card is not "decided by me"
//   local.connection_lost   the socket dropped: messages handed to it become "Não enviada"
//   local.interrupt   an interruption is the user's, not an error
const RESET_VIEW = { type: 'hook.reset' }
const IDLE_CONNECTION = { state: 'idle' }
const LIVE_STATES = new Set(['connecting', 'open'])
const RETRYING_STATES = new Set(['reconnecting', 'offline'])
// Frames folded in one go (`events`): the opening of a conversation is one render, however long its log is (card 423).
const BATCH = 'hook.batch'

function sessionReducer(state, action) {
  if (action.type === RESET_VIEW.type) return createChatState()
  if (action.type === BATCH) return reduceChatEvents(state, action.events)
  return reduceChat(state, action)
}

let idCounter = 0
function newClientId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  idCounter += 1
  return `c${Date.now().toString(36)}-${idCounter}`
}

function isDocumentVisible() {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

// Everything one sub-agent did, page by page. It joins the state at once: half of it would show a call whose result is
// on the next page as one that never had any.
async function fetchInterior(sessionKey, parent) {
  const events = []
  let page
  do {
    page = await chatApi.fetchSubagentEvents(sessionKey, parent, { since: events.at(-1)?.seq ?? 0 })
    events.push(...page.events)
  } while (page.has_more && page.events.length > 0)
  return events
}

function decisionKind({ behavior, scope, interrupt }) {
  if (behavior === 'allow') return scope === 'session' ? 'allowSession' : 'allow'
  return interrupt ? 'denyStop' : 'deny'
}

// `enabled: false` keeps the key (state, draft) but opens no socket: the screen shows the terminal for
// this key, and a chat reader left open behind it would be a second motor on the conversation.
// `terminal: true` says the screen shows this key as the terminal: its `ack` then goes over REST
// (`api.ackSession`), since the chat socket is closed.
//
// `interior`: { [parent tool use]: 'loading' | 'loaded' | 'error' }, what was asked of the log of each sub-agent since
// the conversation was loaded; `loadInterior(parent)` asks for it once, and again only after an error (card 423).
//
// The opening: the frames wait until the replay ends and enter the state together, so `state` stays empty meanwhile. A
// drop does not lose them (the next connection goes on from there). They enter earlier, still incomplete, when the
// connection stops for good, or right before something this client does, which must come after them.
export function useChatSession(sessionKey, { enabled = true, terminal = false } = {}) {
  const [state, dispatch] = useReducer(sessionReducer, undefined, createChatState)
  const [connection, setConnection] = useState(IDLE_CONNECTION)
  // { [permissionId]: { phase: 'sending' | 'sent' | 'error', kind } } for the decisions this client made.
  const [decisions, setDecisions] = useState({})
  const [actionError, setActionError] = useState(null)
  const [interior, setInterior] = useState({})
  const [draft, setDraftState] = useState('')
  const socketRef = useRef(null)
  // Folds the frames of the opening received so far into the state.
  const flushOpeningRef = useRef(() => {})
  const draftsRef = useRef(null)
  if (draftsRef.current === null) draftsRef.current = restoredChatDrafts()
  const handedBackRef = useRef(null)
  // The sub-agents asked for since the conversation was loaded: a new set each time, so an answer that comes after it
  // was loaded again, or changed, finds another one and is dropped.
  const interiorAskedRef = useRef(new Set())
  const forgetInterior = useCallback(() => {
    interiorAskedRef.current = new Set()
    setInterior({})
  }, [])

  useEffect(() => {
    dispatch(RESET_VIEW)
    setDecisions({})
    setActionError(null)
    forgetInterior()
    setDraftState(sessionKey ? draftsRef.current.get(sessionKey) ?? '' : '')
    if (!sessionKey || !enabled) {
      setConnection(IDLE_CONNECTION)
      return undefined
    }
    let active = true
    let opening = true
    let received = []
    const flushOpening = () => {
      if (received.length === 0) return
      const events = received
      received = [] // a new array: the reducer reads `events` later, and more than once
      dispatch({ type: BATCH, events })
    }
    flushOpeningRef.current = flushOpening
    const socket = connect(sessionKey, {
      since: 0,
      subagentDetail: 'active',
      onEvent: (frame) => {
        if (!active) return
        if (!opening) {
          dispatch(frame)
          return
        }
        received.push(frame)
        if (frame.type !== 'replay.complete') return
        opening = false
        flushOpening()
        // What was read of a sub-agent while the opening was cut short may be old by now, and this replay left out
        // what it did since.
        forgetInterior()
      },
      onStatus: (status) => {
        if (!active) return
        setConnection(status)
        if (LIVE_STATES.has(status.state)) return
        const retrying = RETRYING_STATES.has(status.state)
        if (!retrying) flushOpening()
        // A refusal never reconnects, so nothing queued will leave either.
        dispatch({ type: 'local.connection_lost', keep: retrying ? socketRef.current?.pendingRequestIds() ?? [] : [] })
      },
    })
    socketRef.current = socket
    return () => {
      active = false
      flushOpeningRef.current = () => {}
      socket.close()
      if (socketRef.current === socket) socketRef.current = null
    }
  }, [sessionKey, enabled, forgetInterior])

  // `ack`: the user is looking at this conversation (it is the open one of the screen, the tab is
  // visible, the socket is open) and the server still marks it "needs attention" (the "Turno
  // concluído" mark). The server clears it; the shell drops its local mark at once. If the ack is
  // lost the next poll flips the mark back on and the effect sends it again.
  //
  // In the terminal view (`terminal`) there is no socket: the same rule acks over REST, and the row can
  // also be a terminal session that has no chat row (codex, agy, the plain terminal).
  const { chats, ptyPersisted, focusedKey, clearAttention } = useProjectsSessions()
  const [documentVisible, setDocumentVisible] = useState(isDocumentVisible)
  useEffect(() => {
    const sync = () => setDocumentVisible(isDocumentVisible())
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
    }
  }, [])
  const chat = sessionKey ? chats.find((candidate) => candidate?.session_key === sessionKey) : null
  const focused = sessionKey != null && focusedKey === sessionKey
  const mustAck = shouldAckChat({ chat, focused, documentVisible, socketOpen: connection.state === 'open' })
  useEffect(() => {
    if (!mustAck) return
    socketRef.current?.send({ type: 'ack' })
    clearAttention?.(sessionKey)
  }, [mustAck, sessionKey, clearAttention])
  const mustAckOverRest = Boolean(terminal) && shouldAckTerminal({
    row: chat ?? (sessionKey ? ptyPersisted?.[sessionKey] : null) ?? null,
    focused,
    documentVisible,
  })
  useEffect(() => {
    if (!mustAckOverRest) return
    api.ackSession(sessionKey).catch(() => { /* the next poll restores the mark and this effect runs again */ })
    clearAttention?.(sessionKey)
  }, [mustAckOverRest, sessionKey, clearAttention])

  const send = useCallback((text) => {
    const socket = socketRef.current
    const value = String(text ?? '')
    if (!socket || value.trim() === '') return false
    const clientMsgId = newClientId()
    const requestId = `q-${clientMsgId}`
    flushOpeningRef.current()
    dispatch({ type: 'local.send', client_msg_id: clientMsgId, request_id: requestId, text: value })
    socket.send({ type: 'send', text: value, client_msg_id: clientMsgId, request_id: requestId })
    return true
  }, [])

  const interrupt = useCallback(() => {
    const socket = socketRef.current
    if (!socket) return
    flushOpeningRef.current()
    dispatch({ type: 'local.interrupt' })
    socket.send({ type: 'interrupt' })
  }, [])

  // Returns the request id of the frame (the ModelCard matches a command.rejected with it), or null.
  const setModel = useCallback((model) => socketRef.current?.send({ type: 'set_model', model }) ?? null, [])

  // Same shape as setModel: the request id (the mode control matches a command.rejected with it), or null.
  const setPermissionMode = useCallback((mode) => socketRef.current?.send({ type: 'set_permission_mode', mode }) ?? null, [])

  // The caller declared a request refused before it left (the socket was not open): it must never be sent.
  const cancelRequest = useCallback((requestId) => socketRef.current?.cancel(requestId) ?? false, [])

  // choice: { behavior: 'allow' | 'deny', scope = 'once', message, interrupt, answers, note }
  // `note` never leaves the browser: it is what the user typed (a denial reason, a comment on a plan)
  // and the card shows it back on its resolved line; `message` is what the server relays to the model.
  const decide = useCallback(async (card, choice) => {
    const scope = choice.scope ?? 'once'
    const { note, ...payload } = choice
    const base = {
      kind: decisionKind({ ...choice, scope }),
      ...(choice.answers ? { answers: choice.answers } : {}),
      ...(note ? { note } : {}),
    }
    flushOpeningRef.current()
    dispatch({ type: 'local.decision', id: card.id, behavior: choice.behavior, scope, message: choice.message })
    setDecisions((current) => ({ ...current, [card.id]: { phase: 'sending', ...base } }))
    try {
      await chatApi.decidePermission(card.id, { ...payload, scope })
      setDecisions((current) => ({ ...current, [card.id]: { phase: 'sent', ...base } }))
    } catch {
      dispatch({ type: 'local.decision_failed', id: card.id })
      setDecisions((current) => ({ ...current, [card.id]: { phase: 'error', ...base } }))
    }
  }, [])

  const loadInterior = useCallback(async (parent) => {
    const asked = interiorAskedRef.current
    if (asked.has(parent)) return
    asked.add(parent)
    const settle = (phase) => setInterior((current) => ({ ...current, [parent]: phase }))
    settle('loading')
    try {
      const events = await fetchInterior(sessionKey, parent)
      if (interiorAskedRef.current !== asked) return
      dispatch({ type: 'local.subagent_interior', parent_tool_use_id: parent, events })
      settle('loaded')
    } catch {
      if (interiorAskedRef.current !== asked) return
      asked.delete(parent)
      settle('error')
    }
  }, [sessionKey])

  // "Tentar de novo" / "Abrir de novo": reconnect the socket if it is down and ask the server to
  // start the conversation again. The outcome arrives as events (session.started or status), except
  // when the chat is simply idle again: no event comes before the next message, which a failed start
  // banner blocks, so the banner is closed here.
  const open = useCallback(async () => {
    setActionError(null)
    const socket = socketRef.current
    socket?.retryNow()
    try {
      const result = await chatApi.openSession(sessionKey)
      // Another conversation may have taken the hook while the request was in flight.
      if (result?.status === 'idle' && socketRef.current === socket) {
        dispatch({ type: 'local.banner_dismissed', kind: 'spawn_failed' })
        dispatch({ type: 'local.banner_dismissed', kind: 'resume_failed' })
      }
    } catch (error) {
      setActionError({ action: 'open', error })
    }
  }, [sessionKey])

  // "Iniciar nova conversa": the server publishes session.reset, which clears the banner.
  const reset = useCallback(async () => {
    setActionError(null)
    try {
      await chatApi.resetSession(sessionKey)
    } catch (error) {
      setActionError({ action: 'reset', error })
    }
  }, [sessionKey])

  const retryNow = useCallback(() => {
    socketRef.current?.retryNow()
  }, [])

  // "Fechar aviso": local only, the server is not told (the banner it reported changes nothing it does).
  const dismissBanner = useCallback((kind) => {
    dispatch({ type: 'local.banner_dismissed', kind })
  }, [])

  const setDraft = useCallback((text) => {
    const value = String(text ?? '')
    if (value === '') draftsRef.current.delete(sessionKey)
    else draftsRef.current.set(sessionKey, value)
    setDraftState(value)
  }, [sessionKey])

  // A full queue refused a message this client had shown as waiting: when the field is empty the text goes back
  // to it and the bubble leaves; with something typed meanwhile nothing is touched and the bubble stays "Não
  // enviada". Done here, not in the screen: this hook outlives the screen (CA38), so each refusal is handled once
  // even if the screen is mounted again.
  useEffect(() => {
    const refused = state.rejected
    if (refused?.code !== 'queue_full' || !refused.text || handedBackRef.current === refused) return
    handedBackRef.current = refused
    if (draft !== '') return
    setDraft(refused.text)
    dispatch({ type: 'local.refusal_returned', client_msg_id: refused.clientMsgId })
    // Only a new refusal runs this; the draft it reads is the one of the render that brought it.
  }, [state.rejected])

  // "Citar no chat": puts text at the END of the draft of ANY conversation, separated by one space and
  // followed by one (so a POSIX path never ends up as a "/" command). Memory only; it never sends.
  const queueDraft = useCallback((targetKey, text) => {
    const addition = String(text ?? '')
    if (!targetKey || addition === '') return
    const current = draftsRef.current.get(targetKey) ?? ''
    const base = current === '' || /\s$/.test(current) ? current : `${current} `
    const next = `${base}${addition} `
    draftsRef.current.set(targetKey, next)
    if (targetKey === sessionKey) setDraftState(next)
  }, [sessionKey])

  // Right before the page reloads by the choice of the person: keeps the drafts of every conversation for the next boot, and
  // says what would be lost: { draftsSaved, unsent } (`unsent`: something has not left the browser yet; what already left
  // goes on in the server). `cancelReload` is for a reload that in the end does not happen.
  const prepareReload = useCallback(() => ({
    draftsSaved: saveChatDrafts(draftsRef.current),
    unsent: (socketRef.current?.pendingRequestIds() ?? []).length > 0,
  }), [])

  return useMemo(
    () => ({
      sessionKey: sessionKey ?? null,
      state,
      connection,
      decisions,
      actionError,
      draft,
      setDraft,
      queueDraft,
      send,
      interrupt,
      setModel,
      setPermissionMode,
      cancelRequest,
      decide,
      open,
      reset,
      retryNow,
      dismissBanner,
      interior,
      loadInterior,
      prepareReload,
      cancelReload: discardChatDrafts,
    }),
    [sessionKey, state, connection, decisions, actionError, draft, setDraft, queueDraft, send, interrupt, setModel, setPermissionMode, cancelRequest, decide, open, reset, retryNow, dismissBanner, interior, loadInterior, prepareReload],
  )
}
