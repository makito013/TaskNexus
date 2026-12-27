import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import ScopeCombobox from '../../components/ScopeCombobox/ScopeCombobox.jsx'
import ClearChatsDialog from '../chat/ClearChatsDialog.jsx'
import EndChatDialog from '../chat/EndChatDialog.jsx'
import NewChatDialog from '../chat/NewChatDialog.jsx'
import { BULK_BUSY, useChatListActions } from '../chat/useChatListActions.js'
import { useIslandReport } from '../../IslandContext.jsx'
import { PROJECTS_HOME_PATH, projectsMonitorPath, workspacePath } from '../../modules.js'
import { useProjectsView } from '../../ProjectsViewContext.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import {
  filterBoard,
  filterSessions,
  hasUnassignedPlaces,
  projectsIslandMessage,
} from './agentBoard.js'
import ChatFilterBar from './ChatFilterBar.jsx'
import ChatsTab from './ChatsTab.jsx'
import ManageProjectsDialog from './ManageProjectsDialog.jsx'
import ProjectDialog from './ProjectDialog.jsx'
import ProjectScopeSelect from './ProjectScopeSelect.jsx'
import { LoadingState, PartialNotices, TotalFailure } from './ProjectsStates.jsx'
import { describeRequestError } from './folderRules.js'
import { countWaitingByScope, spokenScopeChoice } from './projectScopeOptions.js'
import { readProjectScope, writeProjectScope } from './projectScopeStorage.js'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'
import { useProjectsOverview } from './useProjectsOverview.js'
import { useRegistryMutations } from './useRegistryMutations.js'
import WaitingStrip from './WaitingStrip.jsx'
import WorkspaceDialog from './WorkspaceDialog.jsx'
import WorkspaceFilter from './WorkspaceFilter.jsx'
import WorkspaceHeader from './WorkspaceHeader.jsx'
import { internalLinkHandler } from './internalLink.js'
import { useNewChatLauncher } from './useNewChatLauncher.js'
import { newChatWorkspaces } from './workspaceChats.js'
import { buildChatDirectory, folderOptions } from './chatDirectory.js'
import { columnKeyForScope } from './columnState.js'
import { CLIENT_DOT } from './workspaceSummaries.js'
import './ProjectsScreen.css'
import './Workspaces.css'

// Projetos e agentes (Kan): the chats of a project (or of every project), and the dialogs that register projects and
// folders (registry writes, all through useRegistryMutations): they are reached through "Gerenciar pastas"
// (ManageProjectsDialog). The one other write is ending chats ("Encerrar" in a line's "⋯", "Limpar conversas" in a
// folder's "⋯"), through useChatListActions of the chat module, after a confirmation dialog. The Board and Artefatos are modules of their own (modules/board, modules/artifacts).
// The shell (AppV3) moves focus to the h1 when the module changes; this is the only h1, and it renders in every state.
//
// The ADDRESS is the scope (the route is the source of truth and is copied to the view context one way only,
// URL -> context; every change of scope is a navigation): `workspaceKey` '' is "Todos" (/projects), '__none' is
// "Sem projeto" and anything else is one project. A screen with no `workspaceKey` is "Todos".
//   arrival          the one-shot intention of the shell, already checked against the address:
//                    { kind: 'entry' | 'restore' | 'scope', to } or null. `entry` (the module was just opened, or the app
//                    booted on /projects) applies the scope saved on this device once the registry is ready; `restore`
//                    (the rail brought back the screen the module was left on) applies nothing and, if its project
//                    is gone, sends the shell to "Todos" with `{ invalid: true }`; `scope` (the person picked a scope:
//                    this screen is the new one) puts the focus back on the selector.
//   onArrivalHandled({ redirectTo, invalid }?)  tells the shell the intention is used up; `redirectTo` makes it `replace`
//   onScopeSelect(value)  the shell navigates to the scope the selector chose (it saved it before)
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
const SCOPE_GONE_TEXT = 'O projeto que estava selecionado não existe mais. Mostrando todos.'
const NO_CHAT_FILTERS = { q: '', state: 'all', recent: 'all', folder: '' }
const NO_CHAT_COUNTS = { all: 0, needs_you: 0, running: 0, stopped: 0 }

const MONITOR_HINT = 'Escolha um Projeto para abrir o monitor'

export default function ProjectsScreen({ workspaceKey: routeKey = '', arrival = null, onArrivalHandled, onScopeSelect }) {
  const scoped = routeKey !== ''
  // The last scope and "Mostrar arquivados" outlive the screen
  // (a trip to the chat and back finds them as they were).
  const {
    workspaceKey: contextWorkspaceKey,
    setWorkspaceKey,
    showArchived: contextShowArchived,
    setShowArchived,
    getChatsFilters,
    setChatsFilters,
    getOnlyWaiting,
    setOnlyWaiting: setOnlyWaitingFor,
    getColumnState,
    setColumnState,
  } = useProjectsView()
  // The screen has no tabs: whatever `tab` an older view state holds, it shows the chats.
  const entering = contextWorkspaceKey !== routeKey
  const workspaceKey = routeKey
  // "Só quem espera você" lives in the view context, per scope: the screen remounts when the person comes back from a chat.
  const onlyWaiting = getOnlyWaiting(routeKey)
  const setOnlyWaiting = useCallback((value) => setOnlyWaitingFor(routeKey, value), [setOnlyWaitingFor, routeKey])
  // What the persistent role="status" region says: the scope choice, after a scope arrival (C10).
  const [announcement, setAnnouncement] = useState('')
  const [waitingFocusRequest, setWaitingFocusRequest] = useState(0)
  // The open registration dialog: { type: 'workspace', adoptKey?, name?, trigger } |
  // { type: 'project', mode: 'create' | 'edit' | 'register', ..., trigger }. It is
  // mounted only while open, so its form starts clean every time. It opens on top of
  // "Gerenciar projetos" (`manage`: { trigger } while that one is open), which stays where it was.
  const [dialog, setDialog] = useState(null)
  const [manage, setManage] = useState(null)
  const manageBodyRef = useRef(null)
  const [busyProjectId, setBusyProjectId] = useState(null)
  const [busyWorkspaceId, setBusyWorkspaceId] = useState(null)
  const [actionError, setActionError] = useState(null)
  const [restoreFocus, setRestoreFocus] = useState(null)
  const h1Ref = useRef(null)
  const scopeTriggerRef = useRef(null)
  const arrivalHandledRef = useRef(false)

  const { projectsLive, hiddenKeys } = useProjectsSessions()
  const { registry, board, sessions, loading, errors, liveAvailable, refetch } = useProjectsOverview({
    extraLive: projectsLive,
    hiddenKeys,
  })
  const mutations = useRegistryMutations({ onDone: refetch })
  const { goTo, chats, refresh } = useProjectsSessions()
  // Ending chats: one ("Encerrar" of a line: the row) or every chat of a folder ("Limpar conversas":
  // { title, projectLabel, keys, failedCount }).
  const [endTarget, setEndTarget] = useState(null)
  const [clearing, setClearing] = useState(null)
  const afterChatsEnded = useCallback(() => {
    refresh?.()
    refetch()
  }, [refresh, refetch])
  const chatActions = useChatListActions({ onChanged: afterChatsEnded })
  const newChatLauncher = useNewChatLauncher()
  // session_key -> updated_at of the chats (terminal sessions have no time at all).
  const updatedAtByKey = useMemo(
    () => Object.fromEntries((chats ?? []).map((chat) => [chat.session_key, chat.updated_at])),
    [chats],
  )
  // session_key -> created_at of the chats: the fixed order of the lists.
  const createdAtByKey = useMemo(
    () => Object.fromEntries((chats ?? []).map((chat) => [chat.session_key, chat.created_at])),
    [chats],
  )

  useEffect(() => {
    document.title = 'Projetos · TaskNexus'
  }, [])

  // The route is the truth; the context only follows it (URL -> context, never the other way).
  useEffect(() => {
    if (!entering) return
    setWorkspaceKey(routeKey)
  }, [entering, routeKey, setWorkspaceKey])

  // The project of the route as the registry knows it (null: "Todos", "Sem projeto", not registered, or not loaded
  // yet). An archived one is shown without asking for "Mostrar arquivados": the person navigated to it on purpose.
  const routeWorkspace = scoped && registry ? registry.workspaceByKey.get(workspaceKey) ?? null : null
  const showArchived = contextShowArchived || Boolean(routeWorkspace?.archived)

  const totalFailure = !loading && !registry && Boolean(errors.workspaces)
  const ready = !loading && Boolean(registry && board)

  // "Sem projeto" is an option when a session lives outside every project (it is also kept while it is the scope of
  // the address).
  const hasUnassigned = ready ? hasUnassignedPlaces(board) : null
  const waitingByScope = useMemo(() => (ready ? countWaitingByScope(sessions) : null), [ready, sessions])
  const registryStatus = totalFailure ? 'failed' : ready ? 'ready' : 'loading'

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

  // Changing the scope: the choice is saved on this device first, then the shell navigates (the screen remounts).
  // (Rendered on its own, without the shell, it navigates by itself.)
  const selectScope = useCallback(
    (value) => (onScopeSelect ? onScopeSelect(value) : goTo(workspacePath(value))),
    [onScopeSelect, goTo],
  )
  const changeScope = useCallback((value) => {
    writeProjectScope('projects', value)
    selectScope(value)
  }, [selectScope])

  // "Ver quem espera": the strip follows the project filter while the report counts everything. In a project it
  // stays here when someone waits here, and otherwise goes up to "Todos", where the badges say who does.
  const waitingHere = filteredBoard ? filteredBoard.waiting.length : 0
  const showWaiting = useCallback(() => {
    if (scoped && waitingHere === 0) {
      changeScope('')
      return
    }
    setWaitingFocusRequest((count) => count + 1)
  }, [scoped, waitingHere, changeScope])
  useEffect(() => {
    if (waitingFocusRequest > 0) document.getElementById('waiting')?.focus()
  }, [waitingFocusRequest])

  const waitingCount = board ? board.waiting.length : 0
  const emptyGroup = filteredBoard && workspaceKey && !onlyWaiting
    && filteredBoard.groups.length === 1 && filteredBoard.groups[0].empty
    ? filteredBoard.groups[0]
    : null
  // "Empty" with archived projects behind it is not "no projects": the report says so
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
      text: `O projeto ${emptyGroup.workspace.name} só tem pastas arquivadas. Marque "Mostrar arquivados" ou adicione uma pasta nova.`,
      state: 'idle',
    }
    : baseIsland
  const islandContent = useMemo(() => {
    const report = { message: island.text, state: island.state, actions: [] }
    if (totalFailure) return { ...report, actions: [{ label: 'Tentar de novo', onClick: refetch }], bubble: 'sticky' }
    // No bubble: each request already reaches the person through the AttentionProvider.
    if (!loading && waitingCount > 0) return { ...report, actions: [{ label: 'Ver quem espera', onClick: showWaiting }] }
    return report
  }, [island.text, island.state, totalFailure, loading, waitingCount, refetch, showWaiting])
  useIslandReport('projects', islandContent)

  // The search, the chips and the Pasta of the chats (per scope, in the view context). While "Só quem espera você"
  // empties the list they keep applying, so the bar stays for as long as one of them is on.
  const savedFilters = getChatsFilters(workspaceKey)
  // The folders to pick from: those of the rows on screen after "Mostrar arquivados" and "Só quem espera você", before the
  // search, the chips and the folder itself, so the options do not move while the person types.
  const folderChoices = useMemo(() => (ready ? folderOptions(visibleSessions) : []), [ready, visibleSessions])
  // A saved folder that is not in the scope any more reads as "Todas as pastas": derived here, the context is not rewritten
  // (the folder may come back with the next poll).
  const folderGone = ready && savedFilters.folder !== '' && !folderChoices.some((choice) => choice.id === savedFilters.folder)
  const chatsFilters = useMemo(
    () => (folderGone ? { ...savedFilters, folder: '' } : savedFilters),
    [savedFilters, folderGone],
  )
  const chatsFiltering = chatsFilters.q.trim() !== '' || chatsFilters.state !== 'all' || chatsFilters.recent !== 'all'
    || chatsFilters.folder !== ''
  const clearFilters = () => {
    setChatsFilters(workspaceKey, NO_CHAT_FILTERS)
    setOnlyWaiting(false)
  }
  // The sentence is for a folder that is not in the scope at all; one only hidden by "Só quem espera você" or by the
  // archived ones is not "gone", so it stays silent. The folder spoken last is remembered and forgotten as soon as the
  // saved one is found again, so each new fall is spoken once and the same fall is not repeated.
  const scopeFolderIds = useMemo(
    () => (ready
      ? new Set(folderOptions(filterSessions(sessions, { workspaceKey, onlyWaiting: false, showArchived: true })).map((choice) => choice.id))
      : null),
    [ready, sessions, workspaceKey],
  )
  const folderMissing = Boolean(scopeFolderIds) && savedFilters.folder !== '' && !scopeFolderIds.has(savedFilters.folder)
  const folderMissingSpokenRef = useRef('')
  useEffect(() => {
    if (!folderMissing) {
      folderMissingSpokenRef.current = ''
      return
    }
    if (folderMissingSpokenRef.current === savedFilters.folder) return
    folderMissingSpokenRef.current = savedFilters.folder
    setAnnouncement(`Pasta anterior não está neste projeto. Mostrando todas as pastas${routeWorkspace ? ` de ${routeWorkspace.name}` : ''}.`)
  }, [folderMissing, savedFilters.folder, routeWorkspace])
  const chooseFolder = (value) => {
    setChatsFilters(workspaceKey, { folder: value })
    const choice = folderChoices.find((entry) => entry.id === value)
    setAnnouncement(choice ? `Mostrando chats da pasta ${choice.title}.` : 'Mostrando todas as pastas.')
  }
  const foldKey = columnKeyForScope(workspaceKey)
  const collapsedFolders = getColumnState(foldKey).collapsed
  const setCollapsedFolders = useCallback((next) => setColumnState(foldKey, { collapsed: next }), [setColumnState, foldKey])

  // ---- arrival (the shell's one-shot intention, see the header of this file) ----------
  // `entry`: apply the scope saved on this device, once, when the registry is ready. A saved project that exists
  // (and is shown) or "Sem projeto" with something outside sends the shell to replace this address; anything else
  // stays in "Todos" and the storage is NOT rewritten (a project that comes back later is found again).
  // `scope`: the selector remounted with the screen: put the focus back on it and say what is shown (C9, C10).
  // Each intention is handled once per mounted screen.
  useEffect(() => {
    if (!arrival || !ready || arrivalHandledRef.current) return
    arrivalHandledRef.current = true
    if (arrival.kind === 'scope') {
      scopeTriggerRef.current?.focus()
      setAnnouncement(spokenScopeChoice('chats', workspaceKey, registry.workspaceByKey.get(workspaceKey)?.name))
      onArrivalHandled?.()
      return
    }
    // `restore`: the screen the rail brings back. Nothing saved on the device is applied over it; a project that no
    // longer exists degrades to "Todos" without an error (a direct link keeps showing "Projeto não encontrado").
    if (arrival.kind === 'restore') {
      const gone = workspaceKey !== '' && workspaceKey !== NO_WORKSPACE_VALUE && !routeWorkspace
      onArrivalHandled?.(gone ? { invalid: true } : undefined)
      return
    }
    const saved = readProjectScope('projects')
    let redirectTo = null
    if (saved === NO_WORKSPACE_VALUE) {
      if (hasUnassignedPlaces(board)) redirectTo = workspacePath(saved)
    } else if (saved) {
      const target = registry.workspaceByKey.get(saved)
      if (target && (!target.archived || contextShowArchived)) redirectTo = workspacePath(saved)
    }
    // A saved project that is gone (removed, archived and hidden, "Sem projeto" emptied) falls back to "Todos" aloud.
    if (saved && !redirectTo) setAnnouncement(SCOPE_GONE_TEXT)
    onArrivalHandled?.({ redirectTo })
  }, [arrival, ready, registry, board, workspaceKey, routeWorkspace, contextShowArchived, onArrivalHandled])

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

  // Nothing registered and no chat at all: the very first start.
  const firstChat = ready && !scoped && registry.workspaces.length === 0 && sessions.length === 0
  const showFilters = ready

  // ---- header ----------------------------------------------------------------------
  // A key of the route that the registry does not know: its own state, no tabs and no filters.
  const routeMissing = scoped && ready && workspaceKey !== NO_WORKSPACE_VALUE && !routeWorkspace
  const folderFilter = ready && !routeMissing && !firstChat
    ? (
      <ScopeCombobox
        label="Pasta"
        value={chatsFilters.folder}
        accent="kan"
        groups={[{
          id: 'folders',
          label: 'Pastas',
          kind: 'choice',
          options: [
            { value: '', text: 'Todas as pastas' },
            ...folderChoices.map((choice) => {
              const project = choice.projectLabel && !scoped ? ` · ${choice.projectLabel}` : ''
              return {
                value: choice.id,
                text: `${choice.title}${project}`,
                accessibleName: `${choice.title}${choice.projectLabel && !scoped ? `, ${choice.projectLabel}` : ''}, ${plural(choice.total, 'chat', 'chats')}`,
              }
            }),
          ],
        }]}
        onChange={chooseFolder}
      />
    )
    : null
  const scopeSessions = useMemo(
    () => (scoped && ready ? filterSessions(sessions, { workspaceKey, showArchived }) : []),
    [scoped, ready, sessions, workspaceKey, showArchived],
  )
  // What "Limpar conversas" of a folder reads: every session of the scope the list can show, whatever the search, the
  // chips, the recency and "Só quem espera você" say.
  const clearableSessions = useMemo(
    () => (ready ? filterSessions(sessions, { workspaceKey, showArchived }) : []),
    [ready, sessions, workspaceKey, showArchived],
  )
  const confirmEndChat = async () => {
    if (await chatActions.endChat(endTarget.key)) setEndTarget(null)
  }
  const confirmClearChats = async () => {
    const failed = await chatActions.endChats(clearing.keys)
    if (failed.length === 0) {
      setClearing(null)
      setAnnouncement(`Conversas da pasta ${clearing.title} encerradas.`)
    } else {
      setClearing((current) => ({ ...current, keys: failed, failedCount: failed.length }))
    }
  }
  // Where a new chat can start: the active folders of every active project, the ones with chats first (in the order of
  // the list, so the default is the most active one). Read over the sessions of every project with no filter, so the
  // choices do not move with the search, the chips or "Só quem espera você".
  const newChatChoices = useMemo(
    () => (ready
      ? newChatWorkspaces(registry, buildChatDirectory({ rows: filterSessions(sessions, { showArchived }), updatedAtByKey }))
      : []),
    [ready, registry, sessions, showArchived, updatedAtByKey],
  )
  // In a project the button needs a folder of THAT project (an empty one offers "Adicionar pasta" instead); in
  // "Todos" any folder will do.
  const canNewChat = !routeMissing && (scoped
    ? newChatChoices.some((choice) => choice.key === workspaceKey)
    : newChatChoices.length > 0)
  // The project the dialog opens on: the scope of the screen; in "Todos" the owner of the folder that was clicked, and
  // otherwise none (the dialog starts on the first project of the list, the one with the most recent activity).
  const openNewChat = (projectRef, trigger) => {
    const owner = scoped
      ? workspaceKey
      : newChatChoices.find((choice) => choice.projects.some((project) => project.ref === projectRef))?.key ?? null
    newChatLauncher.openDialog(projectRef, trigger, owner)
  }
  // Nothing left to start a chat in (the last folder was archived): close the launcher itself, so a later poll that
  // brings one back does not pop the old dialog up again.
  const closeNewChat = newChatLauncher.close
  useEffect(() => {
    if (ready && !canNewChat) closeNewChat()
  }, [ready, canNewChat, closeNewChat])
  let routedTitle = 'Projetos e agentes'
  if (scoped) routedTitle = 'Projeto'
  if (routeMissing) routedTitle = 'Projeto não encontrado'
  else if (workspaceKey === NO_WORKSPACE_VALUE) routedTitle = 'Sem projeto'
  else if (routeWorkspace) routedTitle = routeWorkspace.name
  let routedMeta = null
  if (scoped && ready && !routeMissing) {
    const sessionsText = plural(scopeSessions.length, 'sessão', 'sessões')
    const projectCount = routeWorkspace ? routeWorkspace.projects.filter((project) => showArchived || !project.archived).length : null
    routedMeta = projectCount === null ? sessionsText : `${plural(projectCount, 'pasta', 'pastas')} · ${sessionsText}`
  }
  const routedDot = routeWorkspace ? CLIENT_DOT[routeWorkspace.key] || '--v3-ink-faint' : (workspaceKey === NO_WORKSPACE_VALUE ? '--v3-ink-faint' : null)
  // An archived project answers 409 to a new folder, so it does not offer the button. Outside a single project
  // ("Todos", "Sem projeto") the dialog opens with no project picked and asks for one.
  const canAddProject = ready && !routeMissing && !routeWorkspace?.archived
  // "Se alguém espera em outro projeto": the amount of people and of projects, with "Todos" one click away.
  const waitingElsewhere = useMemo(() => {
    if (!scoped || !waitingByScope) return null
    let people = 0
    let projects = 0
    for (const [scopeValue, count] of waitingByScope) {
      if (scopeValue === workspaceKey) continue
      people += count
      projects += 1
    }
    return people > 0 ? { people, projects } : null
  }, [scoped, waitingByScope, workspaceKey])
  const scopeSelect = (
    <ProjectScopeSelect
      mode="route"
      owner="projects"
      value={workspaceKey}
      onScopeChange={selectScope}
      index={registry}
      registryStatus={registryStatus}
      refetchRegistry={refetch}
      accent="kan"
      showArchived={showArchived}
      hasUnassigned={hasUnassigned}
      waitingByScope={waitingByScope}
      announce={setAnnouncement}
      triggerRef={scopeTriggerRef}
    />
  )
  const elsewhereNotice = waitingElsewhere && (
    <button
      type="button"
      className="v3-projects__elsewhere v3-type-body-sm"
      aria-label={`${waitingElsewhere.people} esperando você em ${waitingElsewhere.projects === 1 ? 'outro projeto' : 'outros projetos'}. Mostrar todos.`}
      onClick={() => changeScope('')}
    >
      <i className="v3-projects__elsewhere-dot" aria-hidden="true" />
      {waitingElsewhere.people} esperando você em {waitingElsewhere.projects === 1 ? 'outro projeto' : 'outros projetos'}
    </button>
  )
  // "Monitor": the live grid of the chats of this project (phase F). Only a project has one; in "Todos" and
  // "Sem projeto" the button stays focusable but disabled, with the reason read with it.
  const canMonitor = scoped && ready && !routeMissing && workspaceKey !== NO_WORKSPACE_VALUE
  const monitorButton = canMonitor
    ? <Button variant="secondary" onClick={() => goTo(projectsMonitorPath(workspaceKey))}>Monitor</Button>
    : (
      <>
        <Button variant="secondary" aria-disabled="true" aria-describedby="v3-projects-monitor-hint" title={MONITOR_HINT} onClick={() => setAnnouncement(MONITOR_HINT)}>
          Monitor
        </Button>
        <span id="v3-projects-monitor-hint" className="v3-projects__sr-only">{MONITOR_HINT}</span>
      </>
    )
  const manageButton = (
    <Button variant="secondary" onClick={(event) => setManage({ trigger: event.currentTarget })}>Gerenciar pastas</Button>
  )

  return (
    <div className="v3-screen v3-projects">
      <header className="v3-projects__header v3-projects__header--routed">
        <WorkspaceHeader
          title={routedTitle}
          meta={routedMeta}
          dot={routedDot}
          h1Ref={h1Ref}
          crumb={scoped}
          select={(
            <>
              {scopeSelect}
              {elsewhereNotice}
            </>
          )}
        >
          {!scoped && canNewChat
            ? <Button variant="primary" onClick={(event) => openNewChat(null, event.currentTarget)}>Novo chat</Button>
            : null}
          {ready && !routeMissing ? monitorButton : null}
          {ready && !routeMissing ? manageButton : null}
          {canAddProject
            ? (
              <Button variant="secondary" onClick={(event) => actions.onAddProject(routeWorkspace, event.currentTarget)}>
                Adicionar pasta
              </Button>
            )
            : null}
          {scoped && canNewChat
            ? <Button variant="primary" onClick={(event) => openNewChat(null, event.currentTarget)}>Novo chat</Button>
            : null}
        </WorkspaceHeader>
      </header>
      <p role="status" className="v3-projects__sr-only">{announcement}</p>

      {routeMissing && (
        <div className="v3-state-box">
          <h2 className="v3-type-title-md v3-state-box__title">Projeto não encontrado</h2>
          <p className="v3-type-body v3-state-box__text">
            Não há um projeto com a chave &quot;{workspaceKey}&quot; no cadastro. Ele pode ter sido renomeado ou o endereço está errado.
          </p>
          <a href={PROJECTS_HOME_PATH} className="v3-ws-back v3-type-body-sm" onClick={internalLinkHandler(goTo, PROJECTS_HOME_PATH)}>
            Voltar para Projetos
          </a>
        </div>
      )}

      {showFilters && !routeMissing && (
        <WorkspaceFilter
          folderFilter={folderFilter}
          onlyWaiting={onlyWaiting}
          onOnlyWaitingChange={setOnlyWaiting}
          showArchived={contextShowArchived}
          onShowArchivedChange={setShowArchived}
        />
      )}

      {!routeMissing && (
        <div className="v3-projects__layout">
          <div className="v3-projects__main">
            {loading && <LoadingState />}
            {totalFailure && <TotalFailure error={errors.workspaces} onRetry={refetch} />}
            {ready && (
              <>
                <PartialNotices errors={errors} liveAvailable={liveAvailable} />
                {filteredBoard.waiting.length > 0 && <WaitingStrip cards={filteredBoard.waiting} />}
                {firstChat
                  ? (
                    <FirstChatEmpty
                      onNewChat={canNewChat ? (trigger) => openNewChat(null, trigger) : null}
                      onNewProject={(trigger) => actions.onNewWorkspace(trigger)}
                    />
                  )
                  : onlyWaiting && visibleSessions.length === 0
                  ? (
                    <>
                      {chatsFiltering && (
                        <ChatFilterBar
                          text={chatsFilters.q}
                          onTextChange={(q) => setChatsFilters(workspaceKey, { q })}
                          state={chatsFilters.state}
                          onStateChange={(state) => setChatsFilters(workspaceKey, { state })}
                          recent={chatsFilters.recent}
                          onRecentChange={(recent) => setChatsFilters(workspaceKey, { recent })}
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
                      createdAtByKey={createdAtByKey}
                      showArchived={showArchived}
                      showIdle={!onlyWaiting}
                      filters={chatsFilters}
                      onFiltersChange={(patch) => setChatsFilters(workspaceKey, patch)}
                      collapsed={collapsedFolders}
                      onCollapsedChange={setCollapsedFolders}
                      announce={setAnnouncement}
                      onNewChatInFolder={canNewChat ? openNewChat : null}
                      onEndChat={setEndTarget}
                      allRows={clearableSessions}
                      onClearFolder={(folder) => setClearing({ ...folder, failedCount: 0 })}
                      newChat={scoped && routeWorkspace && !routeWorkspace.archived
                        ? {
                          onNewChat: canNewChat ? openNewChat : undefined,
                          onAddProject: canAddProject ? (trigger) => actions.onAddProject(routeWorkspace, trigger) : undefined,
                          onShowAll: () => changeScope(''),
                        }
                        : null}
                    />
                  )}
              </>
            )}
          </div>
        </div>
      )}

      {endTarget && (
        <EndChatDialog
          busy={chatActions.busyKey === endTarget.key}
          failed={chatActions.endError === endTarget.key}
          onConfirm={confirmEndChat}
          onClose={() => setEndTarget(null)}
        />
      )}
      {clearing && (
        <ClearChatsDialog
          folderName={clearing.title}
          projectName={clearing.projectLabel}
          count={clearing.keys.length}
          busy={chatActions.busyKey === BULK_BUSY}
          failedCount={clearing.failedCount}
          onConfirm={confirmClearChats}
          onClose={() => setClearing(null)}
        />
      )}

      {manage && registry && manageBoard && (
        <ManageProjectsDialog
          filtered={manageBoard}
          registry={registry}
          actions={actions}
          actionError={actionError}
          nothingOutside={scoped && workspaceKey === NO_WORKSPACE_VALUE}
          showArchived={contextShowArchived}
          onShowArchivedChange={setShowArchived}
          onClose={closeManage}
          returnFocusTo={returnFocusTo(manage.trigger)}
          bodyRef={manageBodyRef}
        />
      )}
      {newChatLauncher.open && canNewChat && (
        <NewChatDialog
          key={newChatLauncher.open.token}
          workspaces={newChatChoices}
          registryIndex={registry}
          refetchRegistry={refetch}
          initialWorkspaceKey={newChatLauncher.open.initialWorkspaceKey}
          initialProjectRef={newChatLauncher.open.initialProjectRef}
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

function FirstChatEmpty({ onNewChat, onNewProject }) {
  return (
    <div className="v3-state-box">
      <h2 className="v3-type-title-md v3-state-box__title">Comece pelo seu primeiro chat</h2>
      <p className="v3-type-body v3-state-box__text">
        Um projeto reúne os chats e as pastas de um trabalho. Crie um quando quiser separar, ou comece direto por um chat.
      </p>
      {onNewChat && <Button variant="primary" onClick={(event) => onNewChat(event.currentTarget)}>Novo chat</Button>}
      <Button variant={onNewChat ? 'secondary' : 'primary'} onClick={(event) => onNewProject(event.currentTarget)}>Novo projeto</Button>
    </div>
  )
}

function FilterEmpty({ onClear }) {
  return (
    <div className="v3-state-box">
      <h2 className="v3-type-title-md v3-state-box__title">Ninguém está esperando você aqui</h2>
      <p className="v3-type-body v3-state-box__text">Tire o filtro ou troque de projeto para ver os outros chats.</p>
      <Button variant="secondary" onClick={onClear}>Limpar filtros</Button>
    </div>
  )
}

