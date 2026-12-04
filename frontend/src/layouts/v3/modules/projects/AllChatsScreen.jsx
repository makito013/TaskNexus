import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useIslandReport } from '../../IslandContext.jsx'
import { useProjectsView } from '../../ProjectsViewContext.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { filterSessions, projectsIslandMessage } from './agentBoard.js'
import Button from '../../components/Button/Button.jsx'
import NewChatDialog from '../chat/NewChatDialog.jsx'
import AllChatsNav from './AllChatsNav.jsx'
import ChatDirectory from './ChatDirectory.jsx'
import { allChatsPath, parseChatDirectoryQuery } from './chatDirectoryQuery.js'
import { buildChatDirectory } from './chatDirectory.js'
import { LoadingState, PartialNotices, TotalFailure } from './ProjectsStates.jsx'
import { useNewChatLauncher } from './useNewChatLauncher.js'
import { useProjectsOverview } from './useProjectsOverview.js'
import { newChatWorkspaces } from './workspaceChats.js'
import './Workspaces.css'

const STATE_CHIPS = [
  { value: 'all', label: 'Todos' },
  { value: 'needs_you', label: 'Esperando você' },
  { value: 'running', label: 'Rodando' },
  { value: 'stopped', label: 'Parados' },
]
const LIVE_CHIPS = [
  { value: 'all', label: 'Todas' },
  { value: 'active', label: 'Ativas' },
  { value: 'saved', label: 'Salvas' },
]

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

// "Todos os chats" (/projects/chats): every chat of every workspace in one list, grouped workspace > project,
// with a search and the state / Ativas-Salvas chips. The filters live in the ADDRESS (`search`), so a reload,
// a shared link and the browser's Back button restore them: the search box rewrites it with `replace` (typing
// must not fill the history), a chip with `navigate` (one step of Back per choice). The shell hands over
// { search, navigate, replace } (AppV3 reads them from useRoute).
// What outlives a poll tick lives in this screen, never in a row: the typed text and the collapsed group ids
// (stable keys), so the 7 s refresh keeps the cursor and the collapses.
export default function AllChatsScreen({ search, navigate, replace }) {
  const { showArchived } = useProjectsView()
  const { projectsLive, chats, goTo, openChat } = useProjectsSessions()
  const { registry, board, sessions, loading, errors, liveAvailable, refetch } = useProjectsOverview({
    extraLive: projectsLive,
  })
  const filters = useMemo(() => parseChatDirectoryQuery(search), [search])
  const [text, setText] = useState(filters.q)
  const [collapsed, setCollapsed] = useState(() => new Set())
  const waitingChipRef = useRef(null)

  useEffect(() => {
    document.title = 'Projetos · TaskNexus'
  }, [])

  // The address wins when it changed on its own (Back / Forward), but never rewrites what is being typed:
  // "pix " in the box and "pix" in the address are the same search.
  useEffect(() => {
    setText((typed) => (typed.trim() === filters.q ? typed : filters.q))
  }, [filters.q])

  const totalFailure = !loading && !registry && Boolean(errors.workspaces)
  const ready = !loading && Boolean(registry && board)

  const updatedAtByKey = useMemo(
    () => Object.fromEntries(chats.map((chat) => [chat.session_key, chat.updated_at])),
    [chats],
  )
  const directory = useMemo(
    () => (ready
      ? buildChatDirectory({
        rows: filterSessions(sessions, { showArchived }),
        updatedAtByKey,
        query: filters.q,
        state: filters.state,
        live: filters.live,
      })
      : null),
    [ready, sessions, showArchived, updatedAtByKey, filters],
  )

  // Where a new chat can start: every active project of every active workspace, ordered as the list shows them.
  // Read over the rows of every workspace with no filter, so the choices do not move with the search and chips.
  const newChatChoices = useMemo(
    () => (ready
      ? newChatWorkspaces(registry, buildChatDirectory({ rows: filterSessions(sessions, { showArchived }), updatedAtByKey }))
      : []),
    [ready, registry, sessions, showArchived, updatedAtByKey],
  )
  const canNewChat = newChatChoices.length > 0
  const newChatLauncher = useNewChatLauncher()
  const openNewChat = newChatLauncher.openDialog
  const closeNewChat = newChatLauncher.close
  // Nothing left to start a chat in (the last project was archived): close the launcher itself, not only the
  // dialog, so a later poll that brings a project back does not pop the old dialog up again.
  useEffect(() => {
    if (!canNewChat) closeNewChat()
  }, [canNewChat, closeNewChat])
  // Focus goes back to the button that opened the dialog; when it is gone (the list moved) it goes to the h1.
  const headingRef = useRef(null)
  const returnFocusTo = (trigger) => () => (trigger && trigger.isConnected ? trigger : headingRef.current)

  const onSearchChange = (event) => {
    setText(event.target.value)
    replace(allChatsPath({ ...filters, q: event.target.value }))
  }
  const setState = (state) => navigate(allChatsPath({ ...filters, state }))
  const setLive = (live) => navigate(allChatsPath({ ...filters, live }))
  const clearFilters = () => navigate(allChatsPath())
  const toggleCollapsed = useCallback((id) => {
    setCollapsed((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const waitingTotal = board ? board.waiting.length : 0
  const showWaiting = useCallback(() => {
    if (filters.state !== 'needs_you') navigate(allChatsPath({ ...filters, state: 'needs_you' }))
    waitingChipRef.current?.focus()
  }, [filters, navigate])
  const base = projectsIslandMessage({
    loading,
    failed: totalFailure,
    liveAvailable,
    waiting: board ? board.waiting : [],
    running: board ? board.counts.running : 0,
  })
  const islandContent = useMemo(() => {
    let actions = []
    if (totalFailure) actions = [{ label: 'Tentar de novo', onClick: refetch }]
    else if (!loading && waitingTotal > 0) actions = [{ label: 'Ver quem espera', onClick: showWaiting }]
    return { message: base.text, state: base.state, actions }
  }, [base.text, base.state, totalFailure, loading, waitingTotal, refetch, showWaiting])
  useIslandReport('projects', islandContent)

  return (
    <div className="v3-screen v3-projects v3-allchats">
      <header className="v3-ws-home__header">
        <div className="v3-ws-home__heading">
          <AllChatsNav current="all" goTo={goTo} />
          <h1 ref={headingRef} tabIndex={-1} className="v3-type-title-lg v3-screen__title">Todos os chats</h1>
          {directory && (
            <p className="v3-ws-home__meta v3-type-body-sm">
              {plural(directory.overall, 'chat', 'chats')} · {directory.overallWaiting} esperando você
            </p>
          )}
        </div>
        {canNewChat && (
          <Button variant="primary" onClick={(event) => openNewChat(null, event.currentTarget, null)}>+ Novo chat</Button>
        )}
      </header>

      {loading && <LoadingState />}
      {totalFailure && <TotalFailure error={errors.workspaces} onRetry={refetch} />}
      {ready && (
        <>
          <PartialNotices errors={errors} liveAvailable={liveAvailable} />
          <div className="v3-allchats__toolbar" role="search">
            <input
              type="search"
              className="v3-input v3-allchats__search"
              placeholder="Buscar chat, agente ou projeto"
              aria-label="Buscar chat"
              autoComplete="off"
              value={text}
              onChange={onSearchChange}
            />
            <div className="v3-allchats__chips" role="group" aria-label="Estado">
              {STATE_CHIPS.map((chip) => (
                <button
                  key={chip.value}
                  ref={chip.value === 'needs_you' ? waitingChipRef : undefined}
                  type="button"
                  className="v3-allchats__chip v3-type-body-sm"
                  aria-pressed={filters.state === chip.value}
                  onClick={() => setState(chip.value)}
                >
                  {chip.label}{' '}
                  <span className="v3-allchats__chip-count v3-type-mono-sm">{chip.value === 'all' ? directory.counts.all : directory.counts[chip.value]}</span>
                </button>
              ))}
            </div>
            <div className="v3-allchats__chips" role="group" aria-label="Ativas ou salvas">
              {LIVE_CHIPS.map((chip) => (
                <button
                  key={chip.value}
                  type="button"
                  className="v3-allchats__chip v3-type-body-sm"
                  aria-pressed={filters.live === chip.value}
                  onClick={() => setLive(chip.value)}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          </div>
          <ChatDirectory
            directory={directory}
            collapsed={collapsed}
            onToggleCollapsed={toggleCollapsed}
            openChat={openChat}
            onClearFilters={clearFilters}
            onNewChat={canNewChat ? ({ workspaceKey, projectRef }, trigger) => openNewChat(projectRef, trigger, workspaceKey) : null}
          />
        </>
      )}
      {newChatLauncher.open && canNewChat && (
        <NewChatDialog
          key={newChatLauncher.open.token}
          workspaces={newChatChoices}
          initialWorkspaceKey={newChatLauncher.open.initialWorkspaceKey}
          initialProjectRef={newChatLauncher.open.initialProjectRef}
          onClose={newChatLauncher.close}
          onCreated={(key) => newChatLauncher.onCreated(key, newChatLauncher.open.token)}
          returnFocusTo={returnFocusTo(newChatLauncher.open.trigger)}
        />
      )}
    </div>
  )
}
