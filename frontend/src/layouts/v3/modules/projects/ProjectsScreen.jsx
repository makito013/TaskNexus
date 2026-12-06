import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import LazyBoundary from '../../components/LazyBoundary/LazyBoundary.jsx'
import NarrowNotice, { useNarrowWindow } from '../../components/NarrowNotice/NarrowNotice.jsx'
import ChatDrawer from '../chat/ChatDrawer.jsx'
import NewChatDialog from '../chat/NewChatDialog.jsx'
import { PHONE_QUERY } from '../chat/viewport.js'
import { useIslandReport } from '../../IslandContext.jsx'
import { useMediaQuery } from '../../../../hooks/useMediaQuery.js'
import { PROJECTS_HOME_PATH, workspacePath } from '../../modules.js'
import { useProjectsView } from '../../ProjectsViewContext.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import {
  filterBoard,
  filterSessions,
  hasUnassignedPlaces,
  projectsIslandMessage,
} from './agentBoard.js'
import BoardSummary from './BoardSummary.jsx'
import { buildChatDirectory } from './chatDirectory.js'
import ChatFilterBar from './ChatFilterBar.jsx'
import ChatsTab from './ChatsTab.jsx'
import ManageProjectsDialog from './ManageProjectsDialog.jsx'
import ProjectDialog from './ProjectDialog.jsx'
import ProjectTabs, { TABPANEL_ID, tabId } from './ProjectTabs.jsx'
import { LoadingState, PartialNotices, TotalFailure } from './ProjectsStates.jsx'
import { describeRequestError } from './folderRules.js'
import { NO_WORKSPACE_VALUE, workspaceOptions } from './registryIndex.js'
import { useProjectsOverview } from './useProjectsOverview.js'
import { useRegistryMutations } from './useRegistryMutations.js'
import WaitingStrip from './WaitingStrip.jsx'
import WorkspaceChatColumn from './WorkspaceChatColumn.jsx'
import WorkspaceDialog from './WorkspaceDialog.jsx'
import WorkspaceFilter from './WorkspaceFilter.jsx'
import WorkspaceHeader from './WorkspaceHeader.jsx'
import { internalLinkHandler } from './internalLink.js'
import { useNewChatLauncher } from './useNewChatLauncher.js'
import { buildWorkspaceChats, newChatProjects } from './workspaceChats.js'
import { CLIENT_DOT } from './workspaceSummaries.js'
import './ProjectsScreen.css'

// The Board and Artefatos tabs are separate chunks: the board pulls in the
// drag-and-drop library, which the other tabs, the chat and the V2-free shell
// never need.
const BoardTab = lazy(() => import('../board/BoardTab.jsx'))
const ArtifactsTab = lazy(() => import('../artifacts/ArtifactsTab.jsx'))

// Projetos e agentes (Kan): the chats of the workspace (Chats tab), its Board and its Artefatos, and the
// dialogs that register workspaces and projects (the only writes, all through useRegistryMutations): they are
// reached through "Gerenciar projetos" (ManageProjectsDialog), not through a tab. The Board and Artefatos
// tabs live in modules/board and modules/artifacts and are loaded on demand. The shell (AppV3) moves focus to the h1 when the module changes;
// this is the only h1, and it renders in every state.
//
// Two ways to mount it. With `workspaceKey` (the production way: level 2 of Projetos, the route decides the
// scope) it is the screen of ONE workspace: the route is the source of truth and is copied to the view
// context one way only (URL -> context); every change of workspace is a navigation. Without it (tests,
// isolated use) the scope is the local select, as before. Only the header, the actions, the select and
// "Ver quem espera" look at `routed`.
// The tab a workspace opens on when entered from another one.
const ENTRY_TAB = 'chats'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
const NO_CHAT_FILTERS = { q: '', state: 'all', live: 'all' }
const NO_CHAT_COUNTS = { all: 0, needs_you: 0, running: 0, stopped: 0 }
// The persistent chats column only exists on a wide window: below it nothing is mounted (no hidden copy).
const WIDE_WINDOW_QUERY = '(min-width: 1280px)'
// On a tablet the same column is a side drawer opened by the "Chats" button of the header (768-1279 px). Below 768 px
// there is neither the column nor the button. The tablet is what is neither wide nor a phone (not a query of its own),
// so the three states are complementary on a fractional width too (zoom, Windows scaling): no gap, no overlap.

export default function ProjectsScreen({ workspaceKey: routeKey }) {
  const routed = routeKey !== undefined
  // The tab, the workspace filter and "Mostrar arquivados" outlive the screen
  // (a trip to the chat and back finds them as they were).
  const {
    tab: contextTab,
    setTab,
    workspaceKey: contextWorkspaceKey,
    setWorkspaceKey,
    showArchived: contextShowArchived,
    setShowArchived,
    unassignedKnown,
    setUnassignedKnown,
    getChatsFilters,
    setChatsFilters,
    getColumnState,
    setColumnState,
  } = useProjectsView()
  const wideWindow = useMediaQuery(WIDE_WINDOW_QUERY)
  const phoneWindow = useMediaQuery(PHONE_QUERY)
  const tabletWindow = !wideWindow && !phoneWindow
  // The drawer with the chats column (tablet only). Local on purpose: it reopens closed on every visit.
  const [chatsDrawerOpen, setChatsDrawerOpen] = useState(false)
  useEffect(() => {
    if (!tabletWindow) setChatsDrawerOpen(false)
  }, [tabletWindow])
  // Entering a workspace other than the last visited opens on the entry tab, derived here so that the old
  // tab (the Board, say) never mounts for a frame; the effect below writes the same to the context.
  const entering = routed && contextWorkspaceKey !== routeKey
  const tab = entering ? ENTRY_TAB : contextTab
  const workspaceKey = routed ? routeKey : contextWorkspaceKey
  // What the Artefatos tab last said about artifacts outside every workspace (null = not known yet); the
  // Board tab's answer lives in the view context above.
  const [artifactsUnassigned, setArtifactsUnassigned] = useState(null)
  const [onlyWaiting, setOnlyWaiting] = useState(false)
  const [waitingFocusRequest, setWaitingFocusRequest] = useState(0)
  const narrowWindow = useNarrowWindow()
  // The open registration dialog: { type: 'workspace', adoptKey?, name?, trigger } |
  // { type: 'project', mode: 'create' | 'edit' | 'register', ..., trigger }. It is
  // mounted only while open, so its form starts clean every time. It opens on top of
  // "Gerenciar projetos" (`manage`: { trigger } while that one is open), which stays where it was.
  const [dialog, setDialog] = useState(null)
  const [manage, setManage] = useState(null)
  // "Board · resumo": { trigger } while its dialog is open.
  const [summaryDialog, setSummaryDialog] = useState(null)
  const manageBodyRef = useRef(null)
  const [busyProjectId, setBusyProjectId] = useState(null)
  const [busyWorkspaceId, setBusyWorkspaceId] = useState(null)
  const [actionError, setActionError] = useState(null)
  const [restoreFocus, setRestoreFocus] = useState(null)
  const h1Ref = useRef(null)

  const { projectsLive } = useProjectsSessions()
  const { registry, board, sessions, boardSummary, loading, errors, liveAvailable, refetch } = useProjectsOverview({
    workspaceKey,
    extraLive: projectsLive,
  })
  const mutations = useRegistryMutations({ onDone: refetch })
  const { goTo, chats, openChat } = useProjectsSessions()
  const newChatLauncher = useNewChatLauncher()
  // session_key -> updated_at of the chats (terminal sessions have no time at all).
  const updatedAtByKey = useMemo(
    () => Object.fromEntries((chats ?? []).map((chat) => [chat.session_key, chat.updated_at])),
    [chats],
  )

  useEffect(() => {
    document.title = 'Projetos · TaskNexus'
  }, [])

  // The route is the truth; the context only follows it (URL -> context, never the other way). Both setters:
  // writing only the key would let the derived tab fall back to the old tab of the context on the next render.
  useEffect(() => {
    if (!entering) return
    setWorkspaceKey(routeKey)
    setTab(ENTRY_TAB)
  }, [entering, routeKey, setWorkspaceKey, setTab])

  // The workspace of the route as the registry knows it (null: not registered, or not loaded yet). An archived
  // one is shown without asking for "Mostrar arquivados": the person navigated to it on purpose.
  const routeWorkspace = routed && registry ? registry.workspaceByKey.get(workspaceKey) ?? null : null
  const showArchived = contextShowArchived || Boolean(routeWorkspace?.archived)

  const totalFailure = !loading && !registry && Boolean(errors.workspaces)
  const ready = !loading && Boolean(registry && board)

  // "Sem workspace" exists when a session, a card OR an artifact lives outside every workspace.
  // The cards and the artifacts are only known once their tab has read them (null until then): while the
  // tab on screen has not answered, a saved "Sem workspace" stays selectable instead of being thrown
  // away before it can.
  const pendingAnswer = tab === 'artifacts' ? artifactsUnassigned === null : unassignedKnown === null
  const keepUnassigned = unassignedKnown === true
    || artifactsUnassigned === true
    || (pendingAnswer && workspaceKey === NO_WORKSPACE_VALUE)
    || (routed && workspaceKey === NO_WORKSPACE_VALUE)
  const options = useMemo(
    () => (ready
      ? workspaceOptions(registry, { hasUnassigned: hasUnassignedPlaces(board) || keepUnassigned, showArchived })
      : []),
    [ready, registry, board, showArchived, keepUnassigned],
  )
  // A selected workspace that left the options (archived rows hidden again, the
  // last place outside any workspace gone) falls back to "all".
  // (Not with a route: the route says which workspace this is, and a missing one has its own state.)
  useEffect(() => {
    if (routed) return
    if (options.length > 0 && !options.some((option) => option.value === workspaceKey)) setWorkspaceKey('')
  }, [routed, options, workspaceKey, setWorkspaceKey])

  const view = useMemo(
    () => ({ workspaceKey, onlyWaiting, showArchived }),
    [workspaceKey, onlyWaiting, showArchived],
  )
  const filteredBoard = useMemo(() => (board ? filterBoard(board, view) : null), [board, view])
  const visibleSessions = useMemo(() => filterSessions(sessions, view), [sessions, view])
  // What "Gerenciar projetos" lists: the same scope, but never narrowed to "only who waits" (it manages, it does
  // not triage).
  const manageBoard = useMemo(
    () => (board ? filterBoard(board, { workspaceKey, onlyWaiting: false, showArchived }) : null),
    [board, workspaceKey, showArchived],
  )

  // "Ver quem espera": the strip follows the workspace filter while the island
  // counts everything. Without a route the action clears the workspace filter, goes to the
  // Chats tab and only then moves focus to the strip. In a workspace it stays here when someone waits
  // here, and otherwise goes up to the Workspaces, where the badges say who does.
  const waitingHere = filteredBoard ? filteredBoard.waiting.length : 0
  const showWaiting = useCallback(() => {
    if (routed && waitingHere === 0) {
      goTo(PROJECTS_HOME_PATH)
      return
    }
    setTab('chats')
    if (!routed) setWorkspaceKey('')
    setWaitingFocusRequest((count) => count + 1)
  }, [routed, waitingHere, goTo, setTab, setWorkspaceKey])
  useEffect(() => {
    if (waitingFocusRequest > 0) document.getElementById('waiting')?.focus()
  }, [waitingFocusRequest])

  const waitingCount = board ? board.waiting.length : 0
  const emptyGroup = filteredBoard && workspaceKey && !onlyWaiting
    && filteredBoard.groups.length === 1 && filteredBoard.groups[0].empty
    ? filteredBoard.groups[0]
    : null
  // "Empty" with archived projects behind it is not "no projects": the island says so
  // here because its phrase for the truly empty workspace lives in agentBoard.js.
  const emptyAllArchived = Boolean(emptyGroup && emptyGroup.workspace.projects.length > 0)
  const emptyWorkspaceName = emptyGroup && !emptyAllArchived ? emptyGroup.workspace.name : null
  const baseIsland = projectsIslandMessage({
    loading,
    failed: totalFailure,
    liveAvailable,
    waiting: board ? board.waiting : [],
    running: board ? board.counts.running : 0,
    emptyWorkspaceName,
  })
  const island = emptyAllArchived && !loading && !totalFailure
    ? {
      text: `O workspace ${emptyGroup.workspace.name} só tem projetos arquivados. Marque "Mostrar arquivados" ou adicione um projeto novo.`,
      state: 'idle',
    }
    : baseIsland
  const islandContent = useMemo(() => {
    let actions = []
    if (totalFailure) actions = [{ label: 'Tentar de novo', onClick: refetch }]
    else if (!loading && waitingCount > 0) actions = [{ label: 'Ver quem espera', onClick: showWaiting }]
    return { message: island.text, state: island.state, actions }
  }, [island.text, island.state, totalFailure, loading, waitingCount, refetch, showWaiting])
  useIslandReport('projects', islandContent)

  // The search and chips of the Chats tab (per workspace, in the view context). While "Só quem espera você" empties
  // the list they keep applying, so the bar stays for as long as one of them is on.
  const chatsFilters = getChatsFilters(workspaceKey)
  const chatsFiltering = chatsFilters.q.trim() !== '' || chatsFilters.state !== 'all' || chatsFilters.live !== 'all'
  const clearFilters = () => {
    setChatsFilters(workspaceKey, NO_CHAT_FILTERS)
    if (!routed) setWorkspaceKey('')
    setOnlyWaiting(false)
  }

  let scopeLabel = 'todos os workspaces'
  if (workspaceKey === NO_WORKSPACE_VALUE) scopeLabel = 'Sem workspace'
  else if (workspaceKey && registry) scopeLabel = registry.workspaceByKey.get(workspaceKey)?.name ?? workspaceKey

  // ---- registration ----------------------------------------------------------
  // Focus goes back to the button that opened a dialog; when that button is gone
  // (its row moved or was archived) it goes to the h1, or to the body of "Gerenciar projetos" while that one is
  // open (the page behind a modal dialog is inert and cannot take the focus).
  const fallbackFocus = () => (manageBodyRef.current?.isConnected ? manageBodyRef.current : h1Ref.current)
  const returnFocusTo = (trigger) => () => (trigger && trigger.isConnected ? trigger : fallbackFocus())
  const closeDialog = useCallback(() => setDialog(null), [])
  // The quick-archive error belongs to the dialog that raised it: it does not wait for the next opening.
  const closeManage = useCallback(() => {
    setManage(null)
    setActionError(null)
  }, [])

  const actions = useMemo(() => {
    const openProject = (spec, trigger) => setDialog({ type: 'project', ...spec, trigger })
    return {
      busyProjectId,
      busyWorkspaceId,
      onNewWorkspace: (trigger) => setDialog({ type: 'workspace', trigger }),
      onAddProject: (workspace, trigger) => openProject({ mode: 'create', workspaceId: workspace ? workspace.id : null }, trigger),
      onEditProject: (project, trigger) => openProject({ mode: 'edit', project }, trigger),
      onRegisterBucket: (bucket, workspace, trigger) => openProject({ mode: 'register', bucketKey: bucket.key, workspaceId: workspace.id }, trigger),
      onCreateWorkspaceFrom: (clientKey, trigger) => setDialog({ type: 'workspace', adoptKey: clientKey, name: clientKey, trigger }),
      onSetArchived: async (project, archived, trigger) => {
        if (busyProjectId !== null) return
        setBusyProjectId(project.id)
        setActionError(null)
        try {
          await mutations.updateProject(project.id, { archived })
          setRestoreFocus({ trigger })
        } catch (error) {
          setActionError({ name: project.name, archived, message: describeRequestError(error) })
        } finally {
          setBusyProjectId(null)
        }
      },
      onSetWorkspaceArchived: async (workspace, archived, trigger) => {
        if (busyWorkspaceId !== null) return
        setBusyWorkspaceId(workspace.id)
        setActionError(null)
        try {
          await mutations.updateWorkspace(workspace.id, { archived })
          setRestoreFocus({ trigger })
        } catch (error) {
          setActionError({ name: workspace.name, archived, message: describeRequestError(error) })
        } finally {
          setBusyWorkspaceId(null)
        }
      },
    }
  }, [busyProjectId, busyWorkspaceId, mutations])

  // After an archive the row may be gone with the refetched registry: look at the
  // DOM once the render is committed.
  useEffect(() => {
    if (!restoreFocus) return
    const { trigger } = restoreFocus
    const target = trigger && trigger.isConnected ? trigger : fallbackFocus()
    target?.focus()
    setRestoreFocus(null)
  }, [restoreFocus])

  const showFilters = ready
  const workspaceTab = tab === 'board' || tab === 'artifacts'

  // ---- header of a routed workspace ----------------------------------------------
  // A key of the route that the registry does not know: its own state, no tabs and no filters.
  const routeMissing = routed && ready && workspaceKey !== NO_WORKSPACE_VALUE && !routeWorkspace
  const scopeSessions = useMemo(
    () => (routed && ready ? filterSessions(sessions, { workspaceKey, showArchived }) : []),
    [routed, ready, sessions, workspaceKey, showArchived],
  )
  // Where a new chat can start: the active projects of the workspace, ordered by activity. Read over the sessions
  // of the whole workspace (not only the waiting ones), so the choices do not vanish with that filter.
  const newChatChoices = useMemo(() => {
    if (!routed || !ready || !routeWorkspace) return []
    const { groups } = buildWorkspaceChats({ rows: scopeSessions, registry, workspaceKey, updatedAtByKey, showArchived })
    return newChatProjects(routeWorkspace, groups)
  }, [routed, ready, routeWorkspace, scopeSessions, registry, workspaceKey, updatedAtByKey, showArchived])
  const canNewChat = newChatChoices.length > 0 && !routeMissing
  const openNewChat = (projectRef, trigger) => newChatLauncher.openDialog(projectRef, trigger)
  // From the drawer the dialog opens over a screen that no longer has the drawer: it closes first, so cancelling does
  // not uncover an open drawer. The focus returns to the "Chats" button (the "Novo chat" button leaves with the drawer).
  const openNewChatFromDrawer = (projectRef) => {
    setChatsDrawerOpen(false)
    openNewChat(projectRef, document.querySelector('.v3-projects__chats-button'))
  }
  // The chats column of this workspace (wide window only). It reads the rows this screen already holds: the one
  // overview poll feeds it, it has no hook of its own. Its search and chip live in the view context, per workspace.
  const chatsColumnAvailable = routed && ready && !routeMissing
  const showColumn = chatsColumnAvailable && wideWindow
  // The same column inside the drawer: the button exists on a tablet, the column is mounted only while it is open.
  const showDrawerButton = chatsColumnAvailable && tabletWindow
  const showDrawerColumn = showDrawerButton && chatsDrawerOpen
  const columnState = getColumnState(workspaceKey)
  const columnDirectory = useMemo(
    () => (showColumn || showDrawerColumn
      ? buildChatDirectory({ rows: scopeSessions, updatedAtByKey, query: columnState.query, state: columnState.state })
      : null),
    [showColumn, showDrawerColumn, scopeSessions, updatedAtByKey, columnState.query, columnState.state],
  )
  // Choosing a chat (or "Todos os chats") from the drawer closes it, then navigates.
  const closeChatsDrawer = () => setChatsDrawerOpen(false)
  const openChatFromDrawer = (key) => {
    closeChatsDrawer()
    openChat(key)
  }
  const goFromDrawer = (path) => {
    closeChatsDrawer()
    goTo(path)
  }
  const chatsColumn = (props) => (
    <WorkspaceChatColumn
      key={workspaceKey}
      workspaceKey={workspaceKey}
      workspaceName={routedTitle}
      directory={columnDirectory}
      onNewChat={canNewChat ? openNewChat : undefined}
      loadError={Boolean(errors.persisted)}
      onRetry={refetch}
      state={columnState}
      onStateChange={(patch) => setColumnState(workspaceKey, patch)}
      {...props}
    />
  )
  let routedTitle = 'Workspace'
  if (routeMissing) routedTitle = 'Workspace não encontrado'
  else if (workspaceKey === NO_WORKSPACE_VALUE) routedTitle = 'Sem workspace'
  else if (routeWorkspace) routedTitle = routeWorkspace.name
  let routedMeta = null
  if (routed && ready && !routeMissing) {
    const sessionsText = plural(scopeSessions.length, 'sessão', 'sessões')
    const projectCount = routeWorkspace ? routeWorkspace.projects.filter((project) => showArchived || !project.archived).length : null
    routedMeta = projectCount === null ? sessionsText : `${plural(projectCount, 'projeto', 'projetos')} · ${sessionsText}`
  }
  const routedDot = routeWorkspace ? CLIENT_DOT[routeWorkspace.key] || '--v3-ink-faint' : (workspaceKey === NO_WORKSPACE_VALUE ? '--v3-ink-faint' : null)
  // An archived workspace answers 409 to a new project, so it does not offer the button.
  const canAddProject = ready && !routeMissing && !routeWorkspace?.archived
  // In a workspace the select is a shortcut that navigates; "Todos os workspaces" is the Workspaces home.
  const changeWorkspace = routed
    ? (value) => goTo(value === '' ? PROJECTS_HOME_PATH : workspacePath(value))
    : setWorkspaceKey
  const manageButton = (
    <Button variant="secondary" onClick={(event) => setManage({ trigger: event.currentTarget })}>Gerenciar projetos</Button>
  )

  // The summary is a dialog behind a quiet button of the Board tab's header: it no longer takes room on the page.
  const summaryButton = tab === 'board' && ready && !routeMissing
    ? <Button variant="text" onClick={(event) => setSummaryDialog({ trigger: event.currentTarget })}>Resumo do board</Button>
    : null

  return (
    <div className="v3-screen v3-projects">
      {routed ? (
        <header className="v3-projects__header v3-projects__header--routed">
          <WorkspaceHeader title={routedTitle} meta={routedMeta} dot={routedDot} h1Ref={h1Ref}>
            {showDrawerButton
              ? <Button variant="secondary" className="v3-projects__chats-button" onClick={() => setChatsDrawerOpen(true)}>Chats</Button>
              : null}
            {summaryButton}
            {ready && !routeMissing ? manageButton : null}
            {canAddProject
              ? (
                <Button variant="secondary" onClick={(event) => actions.onAddProject(routeWorkspace, event.currentTarget)}>
                  Adicionar projeto
                </Button>
              )
              : null}
            {canNewChat
              ? <Button variant="primary" onClick={(event) => openNewChat(null, event.currentTarget)}>Novo chat</Button>
              : null}
          </WorkspaceHeader>
          {!routeMissing && <ProjectTabs tab={tab} onSelect={setTab} />}
        </header>
      ) : (
        <header className="v3-projects__header">
          <h1 ref={h1Ref} tabIndex={-1} className="v3-type-title-lg v3-screen__title">Projetos e agentes</h1>
          <ProjectTabs tab={tab} onSelect={setTab} />
          {ready && (
            <div className="v3-projects__actions">
              {summaryButton}
              {manageButton}
              <Button variant="secondary" onClick={(event) => actions.onNewWorkspace(event.currentTarget)}>Novo workspace</Button>
              <Button
                variant="primary"
                onClick={(event) => actions.onAddProject(registry.workspaceByKey.get(workspaceKey) ?? null, event.currentTarget)}
              >
                Adicionar projeto
              </Button>
            </div>
          )}
        </header>
      )}

      {routeMissing && (
        <div className="v3-state-box">
          <h2 className="v3-type-title-md v3-state-box__title">Workspace não encontrado</h2>
          <p className="v3-type-body v3-state-box__text">
            Não há um workspace com a chave &quot;{workspaceKey}&quot; no cadastro. Ele pode ter sido renomeado ou o endereço está errado.
          </p>
          <a href={PROJECTS_HOME_PATH} className="v3-ws-back v3-type-body-sm" onClick={internalLinkHandler(goTo, PROJECTS_HOME_PATH)}>
            Voltar para Workspaces
          </a>
        </div>
      )}

      {showFilters && !routeMissing && (
        <WorkspaceFilter
          options={options}
          workspaceKey={workspaceKey}
          onWorkspaceChange={changeWorkspace}
          onlyWaiting={onlyWaiting}
          onOnlyWaitingChange={setOnlyWaiting}
          showArchived={contextShowArchived}
          onShowArchivedChange={setShowArchived}
          showOnlyWaiting={!workspaceTab}
        />
      )}

      {!routeMissing && (
        <div className={showColumn ? 'v3-projects__body v3-projects__body--column' : 'v3-projects__body'}>
          {showColumn && chatsColumn({ openChat, onBackToAll: goTo })}
        <div role="tabpanel" id={TABPANEL_ID} aria-labelledby={tabId(tab)} className="v3-projects__layout">
          <div className="v3-projects__main">
            {loading && <LoadingState />}
            {totalFailure && <TotalFailure error={errors.workspaces} onRetry={refetch} />}
            {ready && (
              <>
                {!workspaceTab && <PartialNotices errors={errors} liveAvailable={liveAvailable} />}
                {tab === 'chats' && (
                  <>
                    {filteredBoard.waiting.length > 0 && <WaitingStrip cards={filteredBoard.waiting} />}
                    {onlyWaiting && visibleSessions.length === 0
                      ? (
                        <>
                          {chatsFiltering && (
                            <ChatFilterBar
                              text={chatsFilters.q}
                              onTextChange={(q) => setChatsFilters(workspaceKey, { q })}
                              state={chatsFilters.state}
                              onStateChange={(state) => setChatsFilters(workspaceKey, { state })}
                              live={chatsFilters.live}
                              onLiveChange={(live) => setChatsFilters(workspaceKey, { live })}
                              counts={NO_CHAT_COUNTS}
                            />
                          )}
                          <FilterEmpty onClear={clearFilters} />
                        </>
                      )
                      : (
                        <ChatsTab
                          rows={visibleSessions}
                          registry={registry}
                          workspaceKey={workspaceKey}
                          updatedAtByKey={updatedAtByKey}
                          showArchived={showArchived}
                          showIdle={!onlyWaiting}
                          filters={chatsFilters}
                          onFiltersChange={(patch) => setChatsFilters(workspaceKey, patch)}
                          newChat={routed && routeWorkspace && !routeWorkspace.archived
                            ? {
                              onNewChat: canNewChat ? openNewChat : undefined,
                              onAddProject: canAddProject ? (trigger) => actions.onAddProject(routeWorkspace, trigger) : undefined,
                            }
                            : null}
                        />
                      )}
                  </>
                )}
                {workspaceTab && narrowWindow && <NarrowNotice />}
                {workspaceTab && !narrowWindow && (
                  <LazyBoundary key={tab} label={tab === 'board' ? 'Carregando o board…' : 'Carregando os artefatos…'}>
                    {tab === 'board'
                      ? (
                        <BoardTab
                          registry={registry}
                          workspaceKey={workspaceKey}
                          showArchived={showArchived}
                          onHasUnassigned={setUnassignedKnown}
                        />
                      )
                      : (
                        <ArtifactsTab
                          registry={registry}
                          workspaceKey={workspaceKey}
                          showArchived={showArchived}
                          onHasUnassigned={setArtifactsUnassigned}
                        />
                      )}
                  </LazyBoundary>
                )}
              </>
            )}
          </div>
        </div>
        </div>
      )}

      {showDrawerButton && (
        <ChatDrawer
          open={chatsDrawerOpen}
          onClose={closeChatsDrawer}
          returnFocusTo={() => document.querySelector('.v3-projects__chats-button')}
        >
          {showDrawerColumn && chatsColumn({
            openChat: openChatFromDrawer,
            onBackToAll: goFromDrawer,
            onNewChat: canNewChat ? openNewChatFromDrawer : undefined,
          })}
        </ChatDrawer>
      )}
      {manage && registry && manageBoard && (
        <ManageProjectsDialog
          filtered={manageBoard}
          registry={registry}
          actions={actions}
          actionError={actionError}
          nothingOutside={routed && workspaceKey === NO_WORKSPACE_VALUE}
          showArchived={contextShowArchived}
          onShowArchivedChange={setShowArchived}
          onClose={closeManage}
          returnFocusTo={returnFocusTo(manage.trigger)}
          bodyRef={manageBodyRef}
        />
      )}
      {summaryDialog && (
        <BoardSummary
          summary={boardSummary}
          scopeLabel={scopeLabel}
          unavailable={Boolean(errors.cards)}
          onClose={() => setSummaryDialog(null)}
          returnFocusTo={returnFocusTo(summaryDialog.trigger)}
        />
      )}
      {newChatLauncher.open && routeWorkspace && (
        <NewChatDialog
          key={newChatLauncher.open.token}
          projects={newChatChoices}
          initialProjectRef={newChatLauncher.open.initialProjectRef}
          workspaceName={routeWorkspace.name}
          onClose={newChatLauncher.close}
          onCreated={(key) => newChatLauncher.onCreated(key, newChatLauncher.open.token)}
          returnFocusTo={returnFocusTo(newChatLauncher.open.trigger)}
        />
      )}
      {dialog && dialog.type === 'workspace' && (
        <WorkspaceDialog
          mutations={mutations}
          onClose={closeDialog}
          initialName={dialog.name || ''}
          adoptLegacyKey={dialog.adoptKey || null}
          returnFocusTo={returnFocusTo(dialog.trigger)}
        />
      )}
      {dialog && dialog.type === 'project' && registry && (
        <ProjectDialog
          mode={dialog.mode}
          mutations={mutations}
          workspaces={registry.workspaces}
          project={dialog.project || null}
          workspaceId={dialog.workspaceId ?? null}
          bucketKey={dialog.bucketKey || null}
          onClose={closeDialog}
          returnFocusTo={returnFocusTo(dialog.trigger)}
        />
      )}
    </div>
  )
}

function FilterEmpty({ onClear }) {
  return (
    <div className="v3-state-box">
      <h2 className="v3-type-title-md v3-state-box__title">Nenhum agente espera você neste filtro</h2>
      <p className="v3-type-body v3-state-box__text">
        Tire o filtro &quot;Só quem espera você&quot; ou troque de workspace para ver as outras mesas.
      </p>
      <Button variant="secondary" onClick={onClear}>Limpar filtros</Button>
    </div>
  )
}

