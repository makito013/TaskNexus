import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import NoticesButton from '../../components/NoticesButton/NoticesButton.jsx'
import { useAnnounce } from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { useMediaQuery } from '../../../../hooks/useMediaQuery.js'
import { api } from '../../../../services/api.js'
import { runningShellCount } from '../../../../utils/chatEvents.js'
import { useIslandReport } from '../../IslandContext.jsx'
import { useProjectsView } from '../../ProjectsViewContext.jsx'
import { withoutKeys } from '../../sessions/automationChats.js'
import { chatPath } from '../../sessions/chatPath.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { parseSessionKey } from '../projects/agentBoard.js'
import { agentInitials } from '../projects/AgentCard.jsx'
import ChatFilterBar from '../projects/ChatFilterBar.jsx'
import { routeForPath } from '../../modules.js'
import { NO_WORKSPACE_VALUE } from '../projects/registryIndex.js'
import { consumePickedInPanel, markPickedInPanel } from './panelArrival.js'
import { dropSeed, ownFilter, panelSeedFrom } from './panelSeed.js'
import { MODE_COMPOSER_NOTE, MODE_STATUS, PERMISSION_MODES, activeSubagents, chatStateOf, chatTitle, islandFor, islandNoticeOf, orderSubagents, subagentsAsShown } from './chatLabels.js'
import { resolveChatPlace } from './chatPlace.js'
import { chatColumnScope, groupChatsByProject, singleProjectColumn, withExtraChat } from './groupChatsByProject.js'
import { useChatSessionContext } from './ChatSessionHost.jsx'
import ModelCard from './cards/ModelCard.jsx'
import ChatBreadcrumb from './ChatBreadcrumb.jsx'
import { chatBackTarget, hasScreenBehind } from './chatBackTarget.js'
import ChatHeader, { BackButton, ExitArrow, chatsPanelAttributes } from './ChatHeader.jsx'
import ChatList, { CHAT_LIST_ID, listScroller } from './ChatList.jsx'
import { useChatPanelOpen } from './chatPanelStorage.js'
import Composer from './Composer.jsx'
import ConnectorsDialog from './ConnectorsDialog.jsx'
import EndChatDialog from './EndChatDialog.jsx'
import MessageList from './MessageList.jsx'
import UsageLimitNotice from './UsageLimitNotice.jsx'
import { UsageAutoOpenContext } from './UsageReport.jsx'
import NewChatDialog from './NewChatDialog.jsx'
import PendingStrip from './PendingStrip.jsx'
import PermissionCard from './PermissionCard.jsx'
import PermissionModeControl from './PermissionModeControl.jsx'
import { UI_COMMAND_CARDS } from './slashCommands.js'
import StatusBanner, { FAILURE_BANNER_ID, FAILURE_BANNER_KINDS } from './StatusBanner.jsx'
import SubagentDetail from './SubagentDetail.jsx'
import { SubagentLinkContext } from './subagentLinks.js'
import SubagentsPanel, { SubagentsAnnouncer, SubagentsButton, SubagentsWorking } from './SubagentsPanel.jsx'
import SwitchEngineDialog from './SwitchEngineDialog.jsx'
import { useChatCommands } from './useChatCommands.js'
import { useChatListActions } from './useChatListActions.js'
import { useFirstMessages, useFirstMessagesStore } from './useFirstMessages.js'
import { resolveProjectName } from './useProjectName.js'
import { useWorkspaceRegistry } from '../projects/useWorkspaceRegistry.js'
import { useStickToEnd } from './useStickToEnd.js'
import TerminalView from './terminal/TerminalView.jsx'
import ConversationsDialog from '../viewer/ConversationsDialog.jsx'
import FileLinkScope from '../viewer/FileLinkScope.jsx'
import FloatingFilesButton from '../viewer/FloatingFilesButton.jsx'
import ViewerSurface, { useChatViewerLayout } from '../viewer/ViewerSurface.jsx'
import { useViewerShell } from '../viewer/ViewerShell.jsx'
import { sessionScope } from '../../../../services/viewerApi.js'
import { NARROW_SHELL_QUERY, PHONE_QUERY } from './viewport.js'
import './ChatScreen.css'

// A mode change is declared refused when the server has not answered within this time: above the 30 s the backend
// gives a command (`config.DEFAULT_COMMAND_TIMEOUT`), so its own `process_error` always arrives first.
export const MODE_CHANGE_TIMEOUT_MS = 35000
const REFUSED_STATES = ['not_found']
// The controls that go away when a sub-agent ends: its row, and with the last one the header's button and the button
// of the "working" line.
const AGENT_CONTROLS = '[data-agent-id], .v3-chat-agents-button, .v3-chat-working__open'
const AGENTS_TITLE = '.v3-chat-agents__title'
// Where the focus stays when the opened chat is ready: the person is already doing something there.
const FOCUS_IN_USE = '.v3-chat, .v3-assistant__window'
const HEADER_MENU_BUTTON = '.v3-chat-header .v3-chat-menu__button'
const agentRow = (root, id) => [...(root?.querySelectorAll('[data-agent-id]') ?? [])].find((node) => node.getAttribute('data-agent-id') === id) ?? null
const AGENTS_CLOSED = { level: 'closed', id: null, back: 'closed', from: null }
// No way to read the conversation for now: the network banner says why (and offers what can be done about it).
const UNREACHABLE_STATES = ['offline', 'too_many_readers', 'forbidden']

function ThreadSkeleton() {
  return (
    <div className="v3-chat-skeleton" role="status" aria-busy="true">
      <span className="v3-chat-sr-only">Abrindo a conversa…</span>
      <span className="v3-chat-skeleton__bubble v3-chat-skeleton__bubble--short" aria-hidden="true" />
      <span className="v3-chat-skeleton__bubble" aria-hidden="true" />
      <span className="v3-chat-skeleton__bubble v3-chat-skeleton__bubble--short" aria-hidden="true" />
    </div>
  )
}

// The connection gave up before anything of the conversation arrived; the banner above it has the way out.
function NotLoaded() {
  return (
    <div className="v3-chat-state">
      <p className="v3-chat-state__text v3-type-body-sm">A conversa ainda não foi carregada.</p>
    </div>
  )
}

function EmptyThread({ agentName }) {
  return (
    <div className="v3-chat-empty">
      <span className="v3-chat-avatar v3-chat-avatar--large" aria-hidden="true">{agentInitials(agentName)}</span>
      <h2 className="v3-chat-empty__title">Converse com {agentName}</h2>
      <p className="v3-chat-empty__text v3-type-body-sm">Escreva uma mensagem ou digite / para ver os comandos.</p>
    </div>
  )
}

// The bar that gives a way out to the states that have no header (the agent list failed, the key is a terminal
// conversation, not found, the opening skeleton): the same path as the header, with "Conversa" as the current
// item (the title of the chat is not known here). On a phone it is the "Chats" button (back to the list view,
// which has its own way out) instead of the path; with no list view to go back to (`onBack` absent) the path
// stays. `chatsPanel` is the "Chats" button of the panel beside the chat (see ChatHeader); a phone has none.
// `showNotices` is the "Avisos" button of the phone (see ChatHeader).
function ChatExitBar({ place, goTo, onBack, chatsPanel = null, exit = null, showNotices = false }) {
  return (
    <div className="v3-chat-exit" data-has-back={onBack ? 'true' : undefined}>
      {onBack ? <BackButton onBack={onBack} /> : null}
      {exit ? <ExitArrow label={exit.label} onExit={exit.onExit} /> : null}
      <ChatBreadcrumb place={place} goTo={goTo} current="Conversa" />
      {chatsPanel ? (
        <Button size="sm" className="v3-chat-conversations-button" {...chatsPanelAttributes(chatsPanel)}>Chats</Button>
      ) : null}
      {showNotices ? <NoticesButton /> : null}
    </div>
  )
}

// The "‹" arrow's props: tablet and desktop only (the phone has the "Chats" button), to the last screen that is not a chat.
function exitArrowOf({ place, registry, backTo, goTo, phone }) {
  if (phone) return null
  const target = chatBackTarget({ from: backTo, place, registry })
  return { label: target.label, onExit: () => goTo(target.path) }
}

// The agent list failed and nothing else says which motor shows this key: asking again is the only way out.
function AgentsFailed({ onRetry }) {
  return (
    <div className="v3-chat-state">
      <h1 className="v3-chat-state__title" tabIndex={-1}>Não foi possível abrir esta conversa.</h1>
      <p className="v3-chat-state__text v3-type-body-sm" role="alert">Não conseguimos carregar a lista de agentes.</p>
      <Button onClick={onRetry}>Tentar de novo</Button>
    </div>
  )
}

function NotFound({ onBack }) {
  return (
    <div className="v3-chat-state">
      <h1 className="v3-chat-state__title" tabIndex={-1}>Não encontramos esta conversa.</h1>
      <p className="v3-chat-state__text v3-type-body-sm">Ela pode ter sido encerrada.</p>
      <Button onClick={onBack}>Voltar para Projetos</Button>
    </div>
  )
}

// The key is a conversation of the terminal (V2): the R-AV dialog over this placeholder is what the
// user answers; Cancelar goes back to Projetos (L12, recommendation A) without touching the backend.
function InTerminal() {
  return (
    <div className="v3-chat-state">
      <h1 className="v3-chat-state__title" tabIndex={-1}>Esta conversa está no terminal.</h1>
      <p className="v3-chat-state__text v3-type-body-sm">Abra no chat para continuar daqui.</p>
    </div>
  )
}

const hasOwn = (object, key) => object != null && Object.prototype.hasOwnProperty.call(object, key)

// Where the panel's search, chips and folds are kept in the view context: entries of its own ("panel:"), never the ones of
// Projetos, so folding everything on arrival does not fold the Projetos screen too (C42 kept: no shared "Todos" key).
const columnKeyOf = (scope) => {
  if (scope.kind === 'all') return 'panel:@all'
  return scope.kind === 'workspace' ? `panel:${scope.workspaceKey}` : `panel:project:${scope.projectRef}`
}

// The scope of the panel: the Projetos screen the chat was opened from (`backTo`), when the chat belongs to it; else the
// project of the chat (chatColumnScope). Needs the registry: while it loads, the chat's project.
function panelScopeOf({ backTo, place, projectRef }) {
  const own = chatColumnScope({ place, projectRef })
  if (place.status !== 'ready' || !backTo) return own
  const from = routeForPath(backTo.split('?')[0])
  if (from?.view !== 'workspace') return own
  if (from.workspaceKey === '') return { kind: 'all' }
  const chatWorkspace = place.workspace ? place.workspace.key : NO_WORKSPACE_VALUE
  return from.workspaceKey === chatWorkspace ? { kind: 'workspace', workspaceKey: from.workspaceKey } : own
}

// The scope of the Projetos screen at `backTo` ('' = "Todos"); null when the chat was opened from anywhere else.
function projectsScopeKeyOf(backTo) {
  const from = backTo ? routeForPath(backTo.split('?')[0]) : null
  return from?.view === 'workspace' ? from.workspaceKey : null
}

// Whether the panel shows the scope that screen was on (it does not when the chat belongs to another project).
const scopeIs = (scope, scopeKey) => (scopeKey === ''
  ? scope.kind === 'all'
  : scope.kind === 'workspace' && scope.workspaceKey === scopeKey)

// Which motor shows this key (CA46, CA47; a key is never both). Only ONE of the two views is ever mounted:
//   'terminal'  an agent that is not Claude (codex, agy, the plain terminal), a Claude conversation the user sent
//               to the terminal (its chat row says engine 'pty', or the switch just answered)
//   'chat'      everything else; a Claude conversation of the V2 terminal (no chat row) takes the C4 path: the
//               chat socket is refused and the screen offers the R-AV dialog
//   'pending'   nothing trustworthy says which yet: the key has no chat row and the agent list is still loading,
//               FAILED to load, or the sessions poll has not answered once. The chat's frame shows its opening
//               skeleton (or, after a failed list, an error with "Tentar de novo") and never "not found", so a
//               terminal key does not flash a refusal. It NEVER falls to 'chat' on an unreliable input.
// `override` is what the last switch answered ('chat' | 'terminal'): it beats the poll, which lags behind.
// `agentsLoaded` is true only when the list ARRIVED (a failure is not a loaded list: the screen keeps the failure
// apart, in `agentsStatus`). `providerLoaded` is the sessions poll's first answer (defaults to true for callers
// that do not care): without a chat row, 'chat' is decided only with both.
export function visionOf({ override, meta, agent, agentsLoaded, providerLoaded = true }) {
  if (override === 'terminal') return 'terminal'
  if (override === 'chat') return 'chat'
  if (meta?.engine === 'pty') return 'terminal'
  if (agent && agent.ia !== 'claude') return 'terminal'
  if (meta) return 'chat'
  if (!agentsLoaded || !providerLoaded) return 'pending'
  return 'chat'
}

// Tells a conversation that lives in the terminal apart from one that does not exist, once the chat
// socket refused the key (close 4404): a live PTY is in the sessions poll (`engine: 'pty'`); a saved one
// is in GET /api/sessions/persisted (no parameter: only the PTY conversations).
//   -> 'idle' (nothing refused) | 'checking' | 'pty' | 'none'
function usePtyLookup(sessionKey, refused, livePty) {
  const [lookup, setLookup] = useState('idle')
  useEffect(() => {
    if (!refused) {
      setLookup('idle')
      return undefined
    }
    if (livePty) {
      setLookup('pty')
      return undefined
    }
    let cancelled = false
    setLookup('checking')
    api.fetchPersistedSessions().then(
      (saved) => {
        if (!cancelled) setLookup(hasOwn(saved, sessionKey) ? 'pty' : 'none')
      },
      () => {
        if (!cancelled) setLookup('none')
      },
    )
    return () => {
      cancelled = true
    }
  }, [refused, livePty, sessionKey])
  return refused && lookup === 'idle' ? 'checking' : lookup
}

// The chat route: list of the project's chats | the open conversation. The conversation state comes
// from ChatSessionHost (above <main>, so the socket survives a module switch); this component only
// shows it.
//
// On a phone (<= 767) the two are two VIEWS of one screen (Designer 10): the conversation, and the list
// (reached by "Voltar"). Both stay mounted and the stylesheet shows one: switching views never touches
// the socket (it lives in the host) nor the thread's scroll. The view is plain local state: it needs no
// provider because nothing outside this screen reads it.
function ChatView({ sessionKey, session, registry, engineOverrides, setEngineOverride, backTo, replace, visitRef, firstMessageStore }) {
  const sessions = useProjectsSessions()
  const { chats, hiddenChats, hiddenKeys, liveByKey, graceKeys, loaded, liveAvailable, refresh, openChat, registerCreated, setFocusedKey, goTo } = sessions
  const { state, connection } = session
  const { getColumnState, setColumnState, getChatsFilters, getProjectsRead, showArchived } = useProjectsView()
  // What Projetos read names the agents at once; `agentsStatus` still waits for this screen's own read.
  const [agents, setAgents] = useState(() => getProjectsRead().agents ?? [])
  // 'loading' | 'ok' | 'failed': a failed list is NOT a loaded one (it decides the motor of a key with no chat row).
  const [agentsStatus, setAgentsStatus] = useState('loading')
  const [agentsAttempt, setAgentsAttempt] = useState(0)
  const [endTarget, setEndTarget] = useState(null)
  const [modelOpen, setModelOpen] = useState(false)
  // null | { requestId, baseline, target }: a permission-mode change the server has not answered yet. `modeRefusal`
  // counts the refusals (the button shakes once per one) and `modeFailed` shows the sentence.
  const [modeChange, setModeChange] = useState(null)
  const [modeRefusal, setModeRefusal] = useState(0)
  const [modeFailed, setModeFailed] = useState(false)
  const modeButtonRef = useRef(null)
  // null | { origin: 'menu' | 'banner' }: where the connectors dialog was opened from.
  const [connectors, setConnectors] = useState(null)
  // null | { key, direction: 'pty' | 'chat' }: the engine switch the user is confirming (Designer 8).
  const [switchDialog, setSwitchDialog] = useState(null)
  // Bumped when a switch to the chat answered: the effect below asks for a fresh chat socket AFTER the commit
  // that unmounted the terminal, so the two sockets are never alive at once (CA47).
  const [chatResume, setChatResume] = useState(0)
  const threadRef = useRef(null)
  const composerRef = useRef(null)
  const screenRef = useRef(null)
  // Which "Novo chat" dialog is open: a token per opening (null = none). A creation that answers after its
  // dialog was cancelled carries the OLD token, so it can never navigate nor close a later dialog.
  const [newChatToken, setNewChatToken] = useState(null)
  const activeNewChatRef = useRef(null)
  const newChatSeqRef = useRef(0)
  // Leaving the screen cancels the opening in flight, like useNewChatLauncher: a late answer is listed, never
  // navigated to (the token is only set in openNewChat, after mount: StrictMode-safe).
  useEffect(() => () => { activeNewChatRef.current = null }, [])
  const previousViewRef = useRef('chat')
  const phone = useMediaQuery(PHONE_QUERY)
  const [view, setView] = useState('chat') // phone only: 'chat' | 'list'
  // Both views stay mounted: only the one on screen has the "Avisos" button. Null where the module rail has it.
  const noticesIn = phone ? view : null
  const actions = useChatListActions({ onChanged: refresh })

  // The list names the agents AND says which motor a key with no chat row uses (`ia`): a failure leaves the key
  // undecided (never the chat) until "Tentar de novo" asks again. The key's agent id is never a stand-in for `ia`.
  useEffect(() => {
    let cancelled = false
    api.fetchAgents().then(
      (list) => {
        if (cancelled) return
        setAgents(Array.isArray(list) ? list : [])
        setAgentsStatus('ok')
      },
      () => {
        if (!cancelled) setAgentsStatus('failed')
      },
    )
    return () => {
      cancelled = true
    }
  }, [agentsAttempt])
  const retryAgents = useCallback(() => {
    setAgentsStatus('loading')
    setAgentsAttempt((count) => count + 1)
  }, [])

  useEffect(() => {
    setFocusedKey(sessionKey)
    return () => setFocusedKey(null)
  }, [sessionKey, setFocusedKey])

  // The viewer opens a file by itself only while the conversation is on screen: on a phone the list is
  // the other view of this screen.
  const viewerShell = useViewerShell()
  const tablet = useTabletWindow()
  // Whether the chats panel is shown beside the chat, remembered on this device; only a click on the button writes it.
  const [chatPanelOpen, setChatPanelOpen] = useChatPanelOpen()
  // The grid has room for the list unless the person hid it: the dock then does not count the list's width, so it does
  // not flip between dock and drawer for a list that is not there. A phone and a tablet keep the list out of the grid.
  const listWanted = phone || tablet || chatPanelOpen
  const viewerLayout = useChatViewerLayout(screenRef, { listWanted })
  const [drawerOpen, setDrawerOpen] = useState(false)
  // The sub-agents in three levels (05-design-layout-t3 1.2): the strip 'closed', its 'list', or the 'detail' of one
  // (`id`), which hides the strip and the thread without unmounting them. `back` is where the detail returns ('list'
  // when it was opened from a row, else 'closed'), and `from` the element of the thread (a "Ver subagente" or the
  // chip of a card) that gets the focus back in that case. `agentsFocusRef` is the focus to move after the render.
  const [agentsView, setAgentsView] = useState(AGENTS_CLOSED)
  const agentsFocusRef = useRef(null)
  const agentsButtonRef = useRef(null)
  const agentsHeadingRef = useRef(null)
  // Where the list of chats is, and the one place that says so (C41):
  //   'phone'   the other view of the screen (the preference is neither read nor written)
  //   'drawer'  a side drawer: the window is a tablet (768-1279, the shell narrower than 1280 and not a phone), or the
  //             viewer dock folded the list away. "Chats" opens it; the preference is not applied (a modal that opens
  //             by itself would steal the focus)
  //   'inline'  a column of the grid, shown while the preference says so; "Chats" shows and hides it
  const listFolded = Boolean(viewerLayout?.collapseList)
  const panelMode = phone ? 'phone' : tablet || listFolded ? 'drawer' : 'inline'
  const listAsDrawer = panelMode === 'drawer'
  const listInGrid = panelMode === 'phone' || (panelMode === 'inline' && chatPanelOpen)
  useEffect(() => {
    if (!listAsDrawer) setDrawerOpen(false)
  }, [listAsDrawer])
  const chatsButton = () => screenRef.current?.querySelector('.v3-chat-conversations-button')
  // Closing with the focus inside the panel would drop it on <body>: it goes to the button, which stays where it is.
  const toggleChatPanel = () => {
    chatsButton()?.focus()
    openRequestedRef.current = !chatPanelOpen
    setChatPanelOpen(!chatPanelOpen)
  }
  // Showing the panel can make the viewer dock fold the list away (the list now counts in its width): the click that asked
  // for the chats then opens the drawer, so it is never a click with no visible effect.
  const openRequestedRef = useRef(false)
  useEffect(() => {
    if (openRequestedRef.current && listAsDrawer) setDrawerOpen(true)
    openRequestedRef.current = false
  }, [chatPanelOpen, listAsDrawer])
  const chatsPanel = panelMode === 'phone'
    ? null
    : panelMode === 'drawer'
      ? { mode: 'drawer', expanded: drawerOpen, controls: null, onToggle: () => setDrawerOpen(true) }
      : { mode: 'inline', expanded: chatPanelOpen, controls: chatPanelOpen ? CHAT_LIST_ID : null, onToggle: toggleChatPanel }
  const setChatContentVisible = viewerShell?.setChatContentVisible
  useEffect(() => {
    if (!setChatContentVisible) return undefined
    setChatContentVisible(!phone || view === 'chat')
    return () => setChatContentVisible(true)
  }, [setChatContentVisible, phone, view])

  // "Ver" of a toast (the viewer shell raises the number): a phone that was showing the list goes back to the
  // conversation. The value at mount is not a request, only a later change is.
  const chatViewRequest = viewerShell?.chatViewRequest ?? 0
  const handledChatViewRef = useRef(chatViewRequest)
  useEffect(() => {
    if (handledChatViewRef.current === chatViewRequest) return
    handledChatViewRef.current = chatViewRequest
    if (phone) setView('chat')
  }, [chatViewRequest, phone])

  // The view that disappears takes the focus with it: land on the heading of the one that appears.
  useEffect(() => {
    if (previousViewRef.current === view) return
    previousViewRef.current = view
    const target = view === 'list' ? '.v3-chat-list__title' : '.v3-chat-header__title'
    screenRef.current?.querySelector(target)?.focus()
  }, [view])

  const meta = chats.find((chat) => chat.session_key === sessionKey) ?? null
  // A hidden automation chat is not in `chats`: its row is drawn in the panel while it is open (card 413).
  const extraChat = meta ? null : hiddenChats.find((chat) => chat.session_key === sessionKey) ?? null
  // The row of this chat, listed or hidden: it says where the conversation lives.
  const row = meta ?? extraChat
  const parsed = parseSessionKey(sessionKey)
  const agentId = meta?.agent_id ?? parsed.agentId
  const agent = agents.find((candidate) => candidate.id === agentId) ?? null
  const agentName = agent?.nome ?? agentId ?? 'Agente'
  const engineOverride = engineOverrides[sessionKey] ?? null
  const vision = visionOf({
    override: engineOverride,
    meta: row,
    agent,
    agentsLoaded: agentsStatus === 'ok',
    providerLoaded: loaded,
  })
  const inTerminal = vision === 'terminal'
  // 'shell': codex, agy, the plain terminal. 'claude': a Claude conversation that lives in the terminal.
  const terminalKind = agent && agent.ia !== 'claude' ? 'shell' : 'claude'
  const projectRef = meta?.project_ref ?? parsed.projectKey
  const projectName = resolveProjectName(projectRef, registry.index)
  const place = useMemo(() => resolveChatPlace(projectRef, registry), [projectRef, registry])
  const firstMessage = state.messages.find((item) => item.kind === 'user')?.text ?? ''
  const title = inTerminal ? row?.display_name?.trim() || agentName : chatTitle(row, firstMessage)

  const failureBanner = state.banner && FAILURE_BANNER_KINDS.includes(state.banner.kind) ? state.banner : null
  const visionPending = vision === 'pending'
  const notFound = !visionPending && REFUSED_STATES.includes(connection.state) && !graceKeys.includes(sessionKey)
  const nothingToShow = state.messages.length === 0 && state.queue.length === 0 && state.cards.length === 0 && !failureBanner
  // The opening has not ended. It can have brought a part of the conversation (the connection stopped halfway): that part
  // stays on screen, and only the composer waits for the rest.
  const opening = visionPending || (!state.replayComplete && !failureBanner)
  const notLoaded = !visionPending && !notFound && opening && nothingToShow && UNREACHABLE_STATES.includes(connection.state)
  const loading = visionPending || (opening && nothingToShow && !notLoaded)
  const ptyLookup = usePtyLookup(sessionKey, notFound, liveByKey?.[sessionKey]?.engine === 'pty')
  const running = state.turn.running
  const currentModel = state.model ?? meta?.model ?? null
  // A spawn or resume that failed can still be fixed by another model; with no engine there is nothing to switch.
  const modelBlocked = failureBanner?.kind === 'engine_unavailable'
  const pending = state.cards.filter((card) => card.status === 'pending')
  const commands = useChatCommands(sessionKey, state.commandsVersion)
  // "Enviar de novo" only while nothing else is in flight: during the opening replay, with no live socket
  // (reconnecting, offline), while a turn runs, or while the reducer is resyncing (`resyncing`: from the
  // lost connection until the replay of the next one completes, the window in which the replay may still
  // echo the message back). In any of those a second send could duplicate the message the server already
  // has (C4 review, ressalva 3 and L2#4; ratified option B of the C5 report).
  const canResend = state.replayComplete && connection.state === 'open' && !state.resyncing && !running
  const queueCount = state.queue.length
  // The thread element exists only when the conversation is shown (not the skeleton, the empty chat, the
  // conversation not loaded or the refusals): the observer of the stick-to-end hook is attached again each time that flips.
  const emptyChat = state.replayComplete && nothingToShow
  useStickToEnd(threadRef, vision === 'chat' && !notFound && !loading && !notLoaded && !emptyChat)

  const subagentEntries = useMemo(() => orderSubagents(state.subagents), [state.subagents])
  // Card 334: sub-agents still running keep the conversation active (row, report, the line over the composer) even
  // after the main agent's turn ended. The turn itself (`running`) is untouched: the composer stays free. With no
  // process (the server's `session.state` says so) nothing can still be working, whatever the log left open.
  const processStopped = state.sessionState?.process === 'stopped'
  const runningSubagents = useMemo(() => activeSubagents(subagentEntries, processStopped), [subagentEntries, processStopped])
  const subagentsWorking = runningSubagents.length
  // Every sub-agent, ended or not, for the chips, the detail and the permission card. The announcer reads the raw
  // entries: a process that stopped is not the end of each sub-agent.
  const shownSubagents = useMemo(() => subagentsAsShown(state.subagents.byId, processStopped), [state.subagents.byId, processStopped])
  // Card 339: the shells the agent left running in the background keep it active the same way.
  const shellsWorking = processStopped ? 0 : runningShellCount(state)
  const active = running || subagentsWorking > 0 || shellsWorking > 0
  const detailEntry = agentsView.level === 'detail' ? shownSubagents[agentsView.id] ?? null : null
  const agentsLevel = agentsView.level === 'detail' && !detailEntry ? 'closed' : agentsView.level
  // What a sub-agent did is read when its detail is on screen, never on the click: the detail comes back by itself after
  // a visit to the terminal, with the state read again. Also when the opening stopped halfway: there may never be a rest to
  // wait for, and if it comes the session forgets this reading, so it is read again.
  const detailId = loading || notLoaded ? null : detailEntry?.id ?? null
  const { loadInterior } = session
  const detailInterior = detailId ? session.interior[detailId] : undefined
  useEffect(() => {
    if (detailId && detailInterior === undefined) loadInterior(detailId)
  }, [detailId, detailInterior, loadInterior])
  const openSubagent = useCallback((id, from) => {
    agentsFocusRef.current = 'detail'
    setAgentsView((current) => (current.level === 'list'
      ? { level: 'detail', id, back: 'list', from: null }
      : { level: 'detail', id, back: 'closed', from: from ?? null }))
  }, [])
  const subagentLinks = useMemo(() => ({ byId: shownSubagents, open: openSubagent }), [shownSubagents, openSubagent])
  const showSubagents = (focus) => {
    agentsFocusRef.current = focus
    setAgentsView({ ...AGENTS_CLOSED, level: 'list' })
  }
  const closeSubagentDetail = () => {
    agentsFocusRef.current = agentsView.back === 'list' ? { row: agentsView.id } : { from: agentsView.from }
    setAgentsView({ ...AGENTS_CLOSED, level: agentsView.back })
  }
  // The header button: closed -> list -> closed; from the detail it goes back to the list, on the row of origin.
  const toggleSubagents = () => {
    if (agentsLevel === 'closed') showSubagents(null)
    else if (agentsLevel === 'detail') showSubagents({ row: agentsView.id })
    else setAgentsView(AGENTS_CLOSED)
  }
  const collapseSubagents = () => {
    agentsFocusRef.current = { from: null }
    setAgentsView(AGENTS_CLOSED)
  }
  // "Ver pedido": the first card still waiting, in view and focused.
  const focusPendingCard = useCallback(() => {
    const card = threadRef.current?.querySelector('[data-pending="true"]')
    if (!card) return
    card.scrollIntoView?.({ block: 'center' })
    card.focus()
  }, [])
  useEffect(() => {
    setAgentsView(AGENTS_CLOSED)
  }, [sessionKey])
  useEffect(() => {
    const target = agentsFocusRef.current
    if (!target) return
    agentsFocusRef.current = null
    const root = screenRef.current
    if (target === 'detail') agentsHeadingRef.current?.focus()
    else if (target === 'pending') focusPendingCard()
    else if (target === 'list') (root?.querySelector('.v3-chat-agents__row') ?? root?.querySelector('.v3-chat-agents__collapse'))?.focus()
    // What the detail was opened from may be gone by now (the sub-agent ended, the card was decided).
    else if (target.row) (agentRow(root, target.row) ?? root?.querySelector('[data-agent-id]') ?? root?.querySelector(AGENTS_TITLE))?.focus()
    else (target.from?.isConnected ? target.from : agentsButtonRef.current ?? root?.querySelector(HEADER_MENU_BUTTON))?.focus()
  }, [agentsView, focusPendingCard])
  // A sub-agent that ends takes its controls with it, and the focus would drop on <body>. The control that has the focus
  // is kept while it has it: after the commit that removed it, nothing says any more where the focus was.
  const heldAgentControlRef = useRef(null)
  const runningIdsRef = useRef([])
  const onPanelFocus = (event) => {
    heldAgentControlRef.current = event.target.matches(AGENT_CONTROLS) ? event.target : null
  }
  // The window losing the focus blurs the control too, but it is still the active element: it keeps its place.
  const onPanelBlur = (event) => {
    if (document.activeElement !== event.target) heldAgentControlRef.current = null
  }
  useEffect(() => {
    const before = runningIdsRef.current
    const runningIds = runningSubagents.map((entry) => entry.id)
    runningIdsRef.current = runningIds
    const held = heldAgentControlRef.current
    if (!held || held.isConnected) return
    heldAgentControlRef.current = null
    if (document.activeElement && document.activeElement !== document.body) return
    const root = screenRef.current
    const id = held.getAttribute('data-agent-id')
    if (id === null ? runningIds.length > 0 : runningIds.includes(id)) return // it went away for another reason
    // From a row: the next one, else the one before.
    const at = before.indexOf(id)
    const neighbour = [...before.slice(at + 1), ...before.slice(0, at).reverse()].find((other) => runningIds.includes(other))
    const row = neighbour ? agentRow(root, neighbour) : null
    const title = agentsLevel === 'list' ? root?.querySelector(AGENTS_TITLE) : null
    ;(row ?? title ?? root?.querySelector(HEADER_MENU_BUTTON))?.focus()
  })

  // The chats panel, in folders (an accordion). It lists the scope of the Projetos screen the chat was opened from
  // ("Todos": every chat; a project: its chats), or the project of the chat when it was opened from anywhere else. The
  // search, the chips and the folds live in the view context under the panel's own keys (not Projetos').
  // The registry decides how much can be placed: loading -> the project of the chat as ONE group (the id it will
  // have later, so nothing moves when the rest arrives); failed -> the flat list of the project, as before.
  const scope = useMemo(
    () => panelScopeOf({ backTo, place, projectRef }),
    [backTo, place, projectRef],
  )
  const columnKey = columnKeyOf(scope)
  const column = getColumnState(columnKey)
  const columnRecent = column.recent ?? 'all'
  const registryIndex = registry.status === 'ready' ? registry.index : null
  const listModel = useMemo(() => {
    if (registryIndex) {
      return groupChatsByProject({
        chats,
        liveByKey,
        registryIndex,
        agents,
        scope,
        filters: { q: column.query, state: column.state, recent: columnRecent },
        showArchived,
        activeKey: sessionKey,
        hiddenKeys,
        hiddenChats,
        extraChat,
      })
    }
    if (registry.status === 'loading') {
      return singleProjectColumn({
        chats, projectRef, projectName: projectName || projectRef, hiddenKeys, activeKey: sessionKey, extraChat,
      })
    }
    return null
  }, [registryIndex, registry.status, chats, liveByKey, agents, scope, column.query, column.state, columnRecent, showArchived, sessionKey, projectRef, projectName, hiddenKeys, hiddenChats, extraChat])
  // The first chat of a visit sets the panel up. Opened from Projetos, it gets that screen's search, chips and folds;
  // from anywhere else, filters copied before and never touched are dropped and it folds as below. A layout effect, so
  // the first frame already shows it.
  // Arriving at a chat (from a link, the Board...) folds every folder of the panel but the open chat's; a chat
  // picked in the panel keeps the folds as they are (the folder opened to reach it stays open). Once, when the registry
  // and the chats are both in and the open chat is listed. Every folder of the scope folds, also the ones a filter hides
  // now (they must not come back open when the filter is cleared). A key never listed folds nothing.
  const arrivalHandledRef = useRef(false)
  const [restoreScrollTop, setRestoreScrollTop] = useState(null)
  useLayoutEffect(() => {
    if (arrivalHandledRef.current || !registryIndex) return
    const visit = visitRef.current
    if (!visit.over) {
      visit.over = true
      const scopeKey = projectsScopeKeyOf(backTo)
      if (scopeKey !== null && scopeIs(scope, scopeKey)) {
        arrivalHandledRef.current = true
        consumePickedInPanel(sessionKey)
        setColumnState(columnKey, panelSeedFrom(scopeKey, { getChatsFilters, getColumnState }))
        return
      }
      const dropped = dropSeed(column)
      if (dropped) setColumnState(columnKey, dropped)
    }
    if (!loaded) return
    const everyFolder = groupChatsByProject({
      chats, liveByKey, registryIndex, agents, scope, filters: { q: '', state: 'all', recent: 'all' }, showArchived, activeKey: sessionKey,
      hiddenKeys, hiddenChats, extraChat,
    }).groups
    const own = everyFolder.find((group) => group.chats.some((chat) => chat.session_key === sessionKey))?.id
    if (own === undefined) return
    arrivalHandledRef.current = true
    if (consumePickedInPanel(sessionKey)) {
      setRestoreScrollTop(column.scrollTop)
      return
    }
    setColumnState(columnKey, { collapsed: everyFolder.map((group) => group.id).filter((id) => id !== own) })
  }, [
    registryIndex, loaded, chats, liveByKey, agents, scope, showArchived, sessionKey, columnKey, column, setColumnState,
    hiddenKeys, hiddenChats, extraChat, backTo, visitRef, getChatsFilters, getColumnState,
  ])
  const projectChats = useMemo(
    () => (listModel
      ? listModel.groups.flatMap((group) => group.chats)
      : withoutKeys(
        withExtraChat(chats, extraChat).filter((chat) => chat.project_ref === projectRef),
        hiddenKeys,
        { keep: sessionKey, keyOf: (chat) => chat.session_key },
      )),
    [listModel, chats, projectRef, extraChat, hiddenKeys, sessionKey],
  )
  const overrides = useMemo(
    () => ({
      [sessionKey]: {
        pendingCount: state.pendingCount,
        running: active,
        tool: running ? state.turn.tool : null,
        subagentsWorking: running ? 0 : subagentsWorking,
        shellsWorking: running ? 0 : shellsWorking,
        attentionSeen: true,
      },
    }),
    [sessionKey, state.pendingCount, active, running, state.turn.tool, subagentsWorking, shellsWorking],
  )
  const knownFirstMessages = useFirstMessages(projectChats, sessionKey, firstMessageStore)
  const { remember } = firstMessageStore
  // On its first render the view still gets the thread of the chat that was open before (the host resets it in an effect).
  const [messagesAtMount] = useState(state.messages)
  // The open chat's first message is kept too, so its row does not lose the title when another chat is opened.
  useEffect(() => {
    if (firstMessage && state.messages !== messagesAtMount) remember(sessionKey, firstMessage)
  }, [remember, sessionKey, firstMessage, state.messages, messagesAtMount])
  const fallbackTitles = useMemo(
    () => ({ ...knownFirstMessages, [sessionKey]: firstMessage || knownFirstMessages[sessionKey] }),
    [knownFirstMessages, sessionKey, firstMessage],
  )

  const stateInfo = failureBanner
    ? { state: 'failed', label: 'Falhou ao iniciar', accent: 'danger', className: '' }
    : chatStateOf(meta ?? {}, overrides[sessionKey])

  const island = useMemo(() => {
    const situation = {
      pendingCount: state.pendingCount, running, subagentsWorking, shellsWorking, failed: Boolean(failureBanner), notFound: notFound && ptyLookup === 'none',
    }
    return {
      ...islandFor({ agentName, ...situation }),
      ...islandNoticeOf({ ...situation, turnKey: state.turn.startedAt, replayComplete: state.replayComplete }),
      // Two chats of one agent say the same phrase: the key tells them apart.
      scope: sessionKey,
    }
  }, [
    agentName, state.pendingCount, state.turn.startedAt, state.replayComplete, running, subagentsWorking, shellsWorking,
    failureBanner, notFound, ptyLookup, sessionKey,
  ])
  useIslandReport('projects', island)

  // The poll caught up with the switch: its answer is the truth again.
  useEffect(() => {
    if (engineOverride && row?.engine === (engineOverride === 'terminal' ? 'pty' : 'chat')) setEngineOverride(sessionKey, null)
  }, [engineOverride, row?.engine, sessionKey, setEngineOverride])

  // Tells the host which motor this key shows: only the chat view gets a /ws/chat reader (one motor per key).
  // 'pending' reports nothing: a key never decided has no reader yet, and one decided before (the screen
  // came back from another module) keeps its reader, so the socket survives the return (CA38).
  const { reportVision } = session
  useEffect(() => {
    if (vision !== 'pending') reportVision?.(sessionKey, vision)
  }, [reportVision, sessionKey, vision])

  // The view that replaces the other (chat <-> terminal) takes the focus with it: the heading of the new one.
  const previousVisionRef = useRef(vision)
  useEffect(() => {
    if (previousVisionRef.current === vision) return
    const wasPending = previousVisionRef.current === 'pending'
    previousVisionRef.current = vision
    if (!wasPending) screenRef.current?.querySelector('.v3-chat-header__title')?.focus()
  }, [vision])

  // A chat opened from Projetos takes the focus to its title, or says its name when the focus belongs elsewhere (the
  // terminal takes it by itself). A layout effect: inside the opening transition, and before the assistant looks for a
  // heading to focus. It waits for the motor of a chat just created.
  const announce = useAnnounce()
  useLayoutEffect(() => {
    const visit = visitRef.current
    if (visit.landed || visionPending) return
    const heading = screenRef.current?.querySelector('.v3-chat-panel h1')
    if (!heading) return
    visit.landed = true
    if (inTerminal || document.activeElement?.closest(FOCUS_IN_USE)) announce(`Conversa aberta: ${title}`)
    else heading.focus({ preventScroll: true })
  })

  // A switch to the chat answered and the terminal is gone: ask for the chat socket and a fresh poll.
  useEffect(() => {
    if (chatResume === 0) return
    registerCreated(sessionKey)
    session.retryNow()
    refresh()
    // Runs once per answered switch; the callbacks are the context's and may change identity every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatResume])

  // /usage typed here opens its answer in a dialog by itself (UsageReport.jsx); the seq marks "after this send".
  const [usageAfterSeq, setUsageAfterSeq] = useState(null)
  const usageAutoOpen = useMemo(() => ({ afterSeq: usageAfterSeq, consume: () => setUsageAfterSeq(null) }), [usageAfterSeq])
  const send = useCallback(() => {
    const text = session.draft
    if (!session.send(text)) return
    session.setDraft('')
    if (/^\/usage$/i.test(text.trim())) setUsageAfterSeq(session.state.lastSeq)
  }, [session])

  const focusComposer = useCallback(() => composerRef.current?.focus(), [])

  // The permission mode of the conversation, as the server says it (the control never shows a choice before this
  // changes). A change ends one of four ways: the mode moved (confirmed), the server rejected that request, the
  // socket dropped, or the time ran out (refused: the button keeps the old mode, the sentence appears and the focus
  // goes back to the button). A `mode.changed` that arrives after a refusal is simply followed (the screen shows the
  // new mode and announces it, with no second error: the sentence only informs).
  const permissionMode = state.mode ?? meta?.permission_mode ?? 'default'
  const { cancelRequest } = session
  // A refusal the screen declares itself (the socket is not open, the time ran out) takes its frame back when it is
  // still queued: a request declared refused must not leave on the next connection and change the mode behind the
  // sentence. One that already went out stays the server's to answer (the case above: followed, not an error).
  const refuseModeChange = useCallback((requestId = null) => {
    if (requestId !== null) cancelRequest(requestId)
    setModeChange(null)
    setModeFailed(true)
    setModeRefusal((count) => count + 1)
    modeButtonRef.current?.focus()
  }, [cancelRequest])
  const chooseMode = useCallback((next) => {
    if (modeChange || next === permissionMode) return
    setModeFailed(false)
    if (connection.state !== 'open') {
      // Nothing is queued for a socket that is not open: the choice is refused, not postponed.
      refuseModeChange()
      return
    }
    const requestId = session.setPermissionMode(next)
    if (requestId === null) {
      refuseModeChange()
      return
    }
    setModeChange({ requestId, baseline: permissionMode, target: next })
  }, [connection.state, modeChange, permissionMode, refuseModeChange, session])
  useEffect(() => {
    if (!modeChange) return undefined
    if (permissionMode !== modeChange.baseline) {
      setModeChange(null)
      return undefined
    }
    if (state.rejected?.requestId === modeChange.requestId || connection.state !== 'open') {
      refuseModeChange(modeChange.requestId)
      return undefined
    }
    const timer = setTimeout(() => refuseModeChange(modeChange.requestId), MODE_CHANGE_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [modeChange, permissionMode, state.rejected, connection.state, refuseModeChange])
  useEffect(() => {
    setModeFailed(false)
  }, [permissionMode, sessionKey])

  // The socket queues a frame while it is closed; a switch declared refused must not leave later, so none is sent.
  const { setModel: sendModel } = session
  const chooseModel = useCallback(
    (model) => (connection.state === 'open' ? sendModel(model) : null),
    [connection.state, sendModel],
  )

  const viewPending = () => {
    if (agentsLevel === 'detail') {
      // The thread is hidden behind the detail: go back to where the detail came from, then the card.
      agentsFocusRef.current = 'pending'
      setAgentsView({ ...AGENTS_CLOSED, level: agentsView.back })
      return
    }
    focusPendingCard()
  }

  // Esc interrupts a running turn from anywhere inside the panel. Whatever handles Esc itself
  // (a menu, a rename box, the reason box of a denial) stops it before it gets here. A <dialog> (the
  // approval sheet, connectors, end chat...) is a child of the panel in the DOM but its Esc belongs to
  // the dialog: it only closes it, so a key pressed inside one never interrupts the turn.
  const onPanelKeyDown = (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !running || state.turn.interrupting) return
    if (event.target instanceof Element && event.target.closest('dialog')) return
    event.preventDefault()
    session.interrupt()
  }

  const onBannerAction = (id) => {
    if (id === 'retry') session.open()
    else if (id === 'new_conversation') session.reset()
    else if (id === 'retry_now') session.retryNow()
    else if (id === 'connectors') setConnectors({ origin: 'banner' })
    else if (id === 'open_terminal') setSwitchDialog({ key: sessionKey, direction: 'pty' })
    else if (id === 'dismiss' && state.banner) session.dismissBanner(state.banner.kind)
  }

  const onUiCommand = (name) => {
    if (UI_COMMAND_CARDS[name] === 'model') setModelOpen(true)
  }

  // A switch answered. To the terminal: the view of that key becomes the terminal (another key: open it). To the
  // chat (R-AV accepted): the conversation is a chat now; the chat socket gave up on this key (4404) or sits idle
  // and the poll does not know it yet, so the screen asks for a fresh socket and a fresh poll (`chatResume`).
  const finishSwitch = (key, result) => {
    const toTerminal = result?.engine === 'pty'
    setEngineOverride(key, toTerminal ? 'terminal' : 'chat')
    setSwitchDialog(null)
    if (key !== sessionKey) {
      registerCreated(key)
      openChat(key)
    } else if (!toTerminal) {
      setChatResume((count) => count + 1)
    }
    refresh()
  }
  const onSwitched = (result) => finishSwitch(sessionKey, result ?? { engine: 'chat' })

  // "Sair do terminal": the focus has to leave the terminal (xterm keeps Tab for itself). On a phone the list is
  // the other view; elsewhere the list is beside it, or folded away by the viewer dock (then "Conversas" opens).
  const exitTerminal = () => {
    if (phone) setView('list')
    else if (listAsDrawer) setDrawerOpen(true)
    else if (!listInGrid) chatsButton()?.focus()
    else screenRef.current?.querySelector('.v3-chat-list__title')?.focus()
  }

  const confirmEnd = async () => {
    const key = endTarget.session_key
    const ok = await actions.endChat(key)
    if (!ok) return
    setEndTarget(null)
    if (key === sessionKey) goTo('/projects')
  }

  const openNewChat = () => {
    newChatSeqRef.current += 1
    activeNewChatRef.current = newChatSeqRef.current
    setNewChatToken(newChatSeqRef.current)
  }
  const closeNewChat = () => {
    activeNewChatRef.current = null
    setNewChatToken(null)
  }

  // A dialog cancelled while its request was still out creates the chat all the same: it is registered
  // and listed, but the user said no, so the screen does not navigate to it (C4 review, L2#5) and does not
  // touch whatever dialog is open now (C5 review, ressalva 1): `token` is the one of the opening that asked.
  const onCreated = (key, token) => {
    const cancelled = activeNewChatRef.current !== token
    registerCreated(key)
    if (cancelled) {
      refresh()
      return
    }
    closeNewChat()
    openChat(key)
  }

  const onOpenFromList = (key) => {
    setDrawerOpen(false)
    if (phone && key === sessionKey) setView('chat')
    else {
      // The list remounts with the next chat: where it was scrolled to is kept for it.
      const scroller = listScroller(screenRef.current?.querySelector('.v3-chat-list'))
      if (scroller) setColumnState(columnKey, { scrollTop: scroller.scrollTop })
      markPickedInPanel(key)
      // With a screen of the app behind this entry, the browser's back leads there and not to the chat before. With none
      // (a link, a push notification) the chat before is what keeps the back inside the app.
      if (replace && hasScreenBehind()) replace(chatPath(key))
      else openChat(key)
    }
  }

  // Where "back" leads and the path of the header; the bar of the states that have no header.
  const breadcrumb = <ChatBreadcrumb place={place} goTo={goTo} />
  // The "‹" arrow (tablet and desktop; the phone has "Chats" instead): the screen the chat was entered from.
  const exit = exitArrowOf({ place, registry, backTo, goTo, phone })
  const exitBar = (
    <ChatExitBar
      place={place}
      goTo={goTo}
      exit={exit}
      onBack={phone ? () => setView('list') : undefined}
      chatsPanel={chatsPanel}
      showNotices={noticesIn === 'chat'}
    />
  )

  const filtering = column.query.trim() !== '' || column.state !== 'all' || columnRecent !== 'all'
  const listToolbar = listModel?.counts ? (
    <div className="v3-chat-list__filters">
      <ChatFilterBar
        text={column.query}
        onTextChange={(query) => setColumnState(columnKey, ownFilter(column, { query }))}
        state={column.state}
        onStateChange={(next) => setColumnState(columnKey, ownFilter(column, { state: next }))}
        recent={columnRecent}
        onRecentChange={(recent) => setColumnState(columnKey, ownFilter(column, { recent }))}
        counts={listModel.counts}
      />
    </div>
  ) : null
  const chatList = (
    <ChatList
      groups={listModel?.groups}
      collapsed={column.collapsed}
      onCollapsedChange={(collapsed) => setColumnState(columnKey, { collapsed })}
      toolbar={listToolbar}
      searching={column.query.trim() !== ''}
      filtering={filtering}
      othersEmpty={listModel?.others === 0}
      onClearFilters={() => setColumnState(columnKey, ownFilter(column, { query: '', state: 'all', recent: 'all' }))}
      listLabel={scope.kind === 'all' ? 'Chats de todos os projetos' : scope.kind === 'workspace' ? 'Chats do projeto' : 'Chats da pasta'}
      emptyText={scope.kind === 'all' ? 'Nenhum chat ainda.' : scope.kind === 'workspace' ? 'Nenhum chat neste projeto ainda.' : undefined}
      chats={projectChats}
      activeKey={sessionKey}
      overrides={overrides}
      fallbackTitles={fallbackTitles}
      loaded={loaded}
      available={liveAvailable}
      actions={actions}
      onOpen={onOpenFromList}
      restoreScrollTop={restoreScrollTop}
      onNewChat={openNewChat}
      onEnd={(chat) => setEndTarget(chat)}
      onRetry={refresh}
      showNotices={noticesIn === 'list'}
      onLeave={phone ? () => goTo(place.path) : undefined}
      leaveLabel={place.workspace ? `Voltar para ${place.workspace.name}` : undefined}
      onOpenTerminal={(chat) => setSwitchDialog({ key: chat.session_key, direction: 'pty' })}
      onOpenChat={(chat) => setSwitchDialog({ key: chat.session_key, direction: 'chat' })}
    />
  )

  return (
    <section
      ref={screenRef}
      className="v3-chat"
      aria-label="Chat"
      data-session-key={sessionKey}
      data-view={view}
      data-list-drawer={tablet ? '' : undefined}
      data-panel-closed={panelMode === 'inline' && !chatPanelOpen ? '' : undefined}
      style={viewerLayout?.sectionStyle}
      {...viewerLayout?.sectionProps}
    >
      {listAsDrawer || !listInGrid ? null : chatList}

      <div className="v3-chat-panel" onKeyDown={onPanelKeyDown} onFocus={onPanelFocus} onBlur={onPanelBlur}>
        {visionPending && agentsStatus === 'failed' ? (
          <>
            {exitBar}
            <AgentsFailed onRetry={retryAgents} />
          </>
        ) : inTerminal ? (
          <>
            <ChatHeader
              terminal
              breadcrumb={breadcrumb}
              title={title}
              agentName={agentName}
              projectName={projectName}
              model={null}
              mode={null}
              stateInfo={null}
              onEnd={() => setEndTarget(meta ?? { session_key: sessionKey, display_name: title })}
              onOpenChat={terminalKind === 'claude' ? () => setSwitchDialog({ key: sessionKey, direction: 'chat' }) : undefined}
              onBack={phone ? () => setView('list') : undefined}
              exit={exit}
              sessionKey={sessionKey}
              chatsPanel={chatsPanel}
              showNotices={noticesIn === 'chat'}
            />
            <TerminalView
              sessionKey={sessionKey}
              agentName={agentName}
              folderLabel={projectName}
              kind={terminalKind}
              phone={phone}
              onOpenChat={() => setSwitchDialog({ key: sessionKey, direction: 'chat' })}
              onExit={exitTerminal}
            />
          </>
        ) : notFound ? (
          <>
            {exitBar}
            {ptyLookup === 'pty' ? (
              <InTerminal />
            ) : ptyLookup === 'none' ? (
              <NotFound onBack={() => goTo(place.path)} />
            ) : (
              <ThreadSkeleton />
            )}
          </>
        ) : (
          <>
            <ChatHeader
              breadcrumb={breadcrumb}
              title={title}
              agentName={agentName}
              projectName={projectName}
              model={currentModel}
              mode={permissionMode}
              modeControl={(
                <PermissionModeControl
                  ref={modeButtonRef}
                  mode={permissionMode}
                  modes={PERMISSION_MODES}
                  busy={Boolean(modeChange)}
                  disabled={Boolean(failureBanner)}
                  pendingCount={state.pendingCount}
                  phone={phone}
                  refusal={modeRefusal}
                  onSelect={chooseMode}
                />
              )}
              subagents={subagentsWorking > 0 ? (
                <SubagentsButton ref={agentsButtonRef} count={subagentsWorking} expanded={agentsLevel !== 'closed'} onToggle={toggleSubagents} />
              ) : null}
              onOpenSubagents={() => showSubagents('list')}
              stateInfo={stateInfo}
              running={running}
              interrupting={state.turn.interrupting}
              queueCount={queueCount}
              renameError={actions.renameError === sessionKey}
              renameBusy={actions.busyKey === sessionKey}
              onRename={(name) => actions.renameChat(sessionKey, name)}
              disabled={modelBlocked}
              onEnd={() => setEndTarget(meta ?? { session_key: sessionKey, display_name: title })}
              onInterrupt={session.interrupt}
              onOpenModel={currentModel || state.replayComplete ? () => setModelOpen(true) : undefined}
              onOpenConnectors={() => setConnectors({ origin: 'menu' })}
              onOpenTerminal={failureBanner?.kind === 'spawn_failed' ? undefined : () => setSwitchDialog({ key: sessionKey, direction: 'pty' })}
              onBack={phone ? () => setView('list') : undefined}
              exit={exit}
              sessionKey={sessionKey}
              chatsPanel={chatsPanel}
              showNotices={noticesIn === 'chat'}
            />
            <StatusBanner banner={state.banner} connection={connection} canOpenConnectors canOpenTerminal onAction={onBannerAction} />
            {modeFailed ? (
              <p className="v3-msg v3-msg--err v3-chat-action-error" role="alert">{MODE_STATUS.failed}</p>
            ) : null}
            {session.actionError ? (
              <p className="v3-msg v3-msg--err v3-chat-action-error" role="alert">
                Não foi possível concluir a ação. Tente de novo.
              </p>
            ) : null}
            <SubagentLinkContext.Provider value={subagentLinks}>
            {agentsLevel !== 'closed' ? (
              <SubagentsPanel
                entries={runningSubagents}
                loading={loading || notLoaded}
                queueCount={queueCount}
                hidden={agentsLevel === 'detail'}
                onOpen={openSubagent}
                onCollapse={collapseSubagents}
              />
            ) : null}
            {loading ? (
              <ThreadSkeleton />
            ) : notLoaded ? (
              <NotLoaded />
            ) : emptyChat ? (
              <EmptyThread agentName={agentName} />
            ) : (
              <FileLinkScope sessionKey={sessionKey}>
                <UsageAutoOpenContext.Provider value={usageAutoOpen}>
                {detailEntry ? (
                  <SubagentDetail
                    key={detailEntry.id}
                    ref={agentsHeadingRef}
                    entry={detailEntry}
                    toolsById={state.toolsById}
                    interior={detailInterior}
                    onRetry={() => loadInterior(detailEntry.id)}
                    onBack={closeSubagentDetail}
                  />
                ) : null}
                <MessageList
                  key={sessionKey}
                  logRef={threadRef}
                  hidden={Boolean(detailEntry)}
                  live={state.replayComplete}
                  messages={state.messages}
                  queue={state.queue}
                  toolsById={state.toolsById}
                  cards={state.cards}
                  turn={state.turn}
                  lastTurn={state.lastTurn}
                  agentName={agentName}
                  onResend={canResend ? session.send : undefined}
                  onResendDiscarded={canResend && !state.closedReason ? session.send : undefined}
                  renderCard={(card) => (
                    <PermissionCard
                      card={card}
                      agentName={agentName}
                      context={projectName}
                      decision={session.decisions[card.id]}
                      onDecide={session.decide}
                      focusAfterDecision={focusComposer}
                      phone={phone}
                      subagent={shownSubagents[card.parentToolUseId ?? state.toolsById[card.toolUseId]?.parentToolUseId] ?? null}
                      onOpenSubagent={openSubagent}
                    />
                  )}
                />
                </UsageAutoOpenContext.Provider>
              </FileLinkScope>
            )}
            </SubagentLinkContext.Provider>
            <SubagentsAnnouncer entries={subagentEntries} live={state.replayComplete} />
            {modelOpen ? (
              <ModelCard
                currentModel={currentModel}
                rejected={state.rejected}
                disabled={modelBlocked}
                setModel={chooseModel}
                cancelRequest={cancelRequest}
                onClose={() => {
                  setModelOpen(false)
                  focusComposer()
                }}
              />
            ) : null}
            <UsageLimitNotice limit={state.usageLimit} />
            <SubagentsWorking count={subagentsWorking} shells={shellsWorking} expanded={agentsLevel !== 'closed'} onOpen={toggleSubagents} />
            <PendingStrip count={state.pendingCount} firstKind={pending[0]?.kind} onView={viewPending} />
            <Composer
              ref={composerRef}
              value={session.draft}
              onChange={session.setDraft}
              onSend={send}
              onInterrupt={session.interrupt}
              running={running}
              interrupting={state.turn.interrupting}
              queueCount={queueCount}
              pendingCount={state.pendingCount}
              disabled={Boolean(failureBanner)}
              loading={opening}
              describedBy={FAILURE_BANNER_ID}
              commands={commands}
              onCommandsWanted={commands.request}
              onUiCommand={onUiCommand}
              modeNote={MODE_COMPOSER_NOTE[permissionMode] ?? null}
            />
          </>
        )}
        {viewerLayout?.phone ? <FloatingFilesButton sessionKey={sessionKey} /> : null}
      </div>

      {/* Siblings of the panel (in the React tree too): a key pressed in the viewer never reaches "Esc interrupts". */}
      <ViewerSurface
        layout={viewerLayout}
        scope={sessionScope(sessionKey)}
        returnFocusTo={() => screenRef.current?.querySelector('[data-viewer-button]')}
      />
      <ConversationsDialog
        open={listAsDrawer && drawerOpen}
        onClose={() => setDrawerOpen(false)}
        returnFocusTo={() => screenRef.current?.querySelector('.v3-chat-conversations-button')}
      >
        {chatList}
      </ConversationsDialog>

      {newChatToken !== null ? (
        <NewChatDialog
          key={newChatToken}
          projectRef={projectRef}
          projectName={projectName}
          onClose={closeNewChat}
          onCreated={(key) => onCreated(key, newChatToken)}
        />
      ) : null}
      {vision === 'chat' && notFound && ptyLookup === 'pty' ? (
        <SwitchEngineDialog sessionKey={sessionKey} onCancel={() => goTo(place.path)} onSwitched={onSwitched} />
      ) : null}
      {switchDialog ? (
        <SwitchEngineDialog
          key={`${switchDialog.direction}:${switchDialog.key}`}
          sessionKey={switchDialog.key}
          direction={switchDialog.direction}
          turnRunning={switchDialog.key === sessionKey && running}
          projectRef={chats.find((chat) => chat.session_key === switchDialog.key)?.project_ref ?? projectRef}
          onCancel={() => setSwitchDialog(null)}
          onSwitched={(result) => finishSwitch(switchDialog.key, result)}
        />
      ) : null}
      {connectors ? (
        <ConnectorsDialog
          agentId={agentId}
          agentName={agentName}
          returnFocusTo={connectors.origin === 'menu' ? () => document.querySelector('.v3-chat-header .v3-chat-menu__button') : null}
          onClose={() => setConnectors(null)}
        />
      ) : null}
      {endTarget ? (
        <EndChatDialog
          busy={actions.busyKey === endTarget.session_key}
          failed={actions.endError === endTarget.session_key}
          onConfirm={confirmEnd}
          onClose={() => setEndTarget(null)}
        />
      ) : null}
    </section>
  )
}

// What the last engine switch of each key answered ({ [key]: 'chat' | 'terminal' }). It lives here, above the
// per-key view, so "Abrir no terminal" on ANOTHER row of the list can open that key already as a terminal.
function useEngineOverrides() {
  const [overrides, setOverrides] = useState({})
  const setOverride = useCallback((key, value) => {
    setOverrides((current) => {
      if ((current[key] ?? null) === value) return current
      const next = { ...current }
      if (value === null) delete next[key]
      else next[key] = value
      return next
    })
  }, [])
  return [overrides, setOverride]
}

// A tablet: the shell is narrower than 1280 and the window is not a phone. The transition skeleton uses it too, so
// that it carries the same `data-list-drawer` as the ready screen (no one-frame layout jump).
function useTabletWindow() {
  const narrowShell = useMediaQuery(NARROW_SHELL_QUERY)
  const phone = useMediaQuery(PHONE_QUERY)
  return narrowShell && !phone
}

// backTo: path (with its query) of the last screen that is not a chat, where the header's "‹" arrow leads; null when
// unknown (a link, a reload), and the arrow then leads to the workspace of the chat.
// replace(path): goes to a path in place of the current history entry; without it every chat adds one.
export default function ChatScreen({ sessionKey, backTo = null, replace = null }) {
  const session = useChatSessionContext()
  const [engineOverrides, setEngineOverride] = useEngineOverrides()
  // ONE read of the workspace registry per visit to the chat route: this component is not remounted when the
  // user changes chat (ChatView is, by key), so the path never falls back to "loading" on a switch of chat.
  // It starts from what Projetos last read, when there is one.
  const { getProjectsRead } = useProjectsView()
  const [initialIndex] = useState(() => getProjectsRead().registryIndex)
  const registry = useWorkspaceRegistry({ initialIndex })
  const firstMessageStore = useFirstMessagesStore()
  // A visit is this mount; `over` once its first chat set the panel up, or another chat was opened. `landed` once that
  // chat, when it came from Projetos, took the focus or said its name.
  const visitRef = useRef({ firstKey: sessionKey, over: false, landed: projectsScopeKeyOf(backTo) === null })
  if (sessionKey !== visitRef.current.firstKey) Object.assign(visitRef.current, { over: true, landed: true })
  const { goTo } = useProjectsSessions()
  const tablet = useTabletWindow()
  const phone = useMediaQuery(PHONE_QUERY)
  // The host adopts the route's key in an effect: for one render the key can still be the previous one.
  if (!session || session.sessionKey !== sessionKey) {
    const place = resolveChatPlace(parseSessionKey(sessionKey).projectKey, registry)
    return (
      <section className="v3-chat" aria-label="Chat" data-session-key={sessionKey} data-list-drawer={tablet ? '' : undefined}>
        <div className="v3-chat-panel">
          <ChatExitBar place={place} goTo={goTo} exit={exitArrowOf({ place, registry, backTo, goTo, phone })} showNotices={phone} />
          <ThreadSkeleton />
        </div>
      </section>
    )
  }
  return <ChatView key={sessionKey} sessionKey={sessionKey} session={session} registry={registry} engineOverrides={engineOverrides} setEngineOverride={setEngineOverride} backTo={backTo} replace={replace} visitRef={visitRef} firstMessageStore={firstMessageStore} />
}
