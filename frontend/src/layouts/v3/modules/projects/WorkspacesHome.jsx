import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import { useIslandReport } from '../../IslandContext.jsx'
import { useProjectsView } from '../../ProjectsViewContext.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { relativeTime } from '../chat/chatLabels.js'
import { hasUnassignedPlaces, projectsIslandMessage } from './agentBoard.js'
import AllChatsNav from './AllChatsNav.jsx'
import { allChatsPath } from './chatDirectoryQuery.js'
import { LoadingState, PartialNotices, TotalFailure } from './ProjectsStates.jsx'
import { internalLinkHandler } from './internalLink.js'
import { useProjectsOverview } from './useProjectsOverview.js'
import { useRegistryMutations } from './useRegistryMutations.js'
import WorkspaceDialog from './WorkspaceDialog.jsx'
import { buildWorkspaceSummaries } from './workspaceSummaries.js'
import { useWorkspacesViewMode } from './workspacesViewMode.js'
import './Workspaces.css'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

const waitingPath = allChatsPath({ state: 'needs_you' })

const lastActivityText = (lastActivity) => (lastActivity === null
  ? 'Sem atividade registrada'
  : `Última atividade ${relativeTime(lastActivity)}`)

// Level 1 of Projetos: one item per workspace, as Cards or as a Lista (the choice is a per-browser
// preference). Every item is a real link to the workspace (level 2), so "open in a new tab" works; a plain
// click navigates inside the app. The counts and the "esperando você" badge come from the same session rows the
// workspace screen lists. The shell moves focus to the h1 when this screen is reached from the level 2 or
// another module; it renders in every state, as the same node.
export default function WorkspacesHome() {
  const { showArchived, setShowArchived, unassignedKnown, setTab } = useProjectsView()
  const { projectsLive, chats, goTo } = useProjectsSessions()
  const { registry, board, sessions, loading, errors, liveAvailable, refetch } = useProjectsOverview({
    extraLive: projectsLive,
  })
  const mutations = useRegistryMutations({ onDone: refetch })
  const [mode, setMode] = useWorkspacesViewMode()
  const [dialog, setDialog] = useState(null)
  const h1Ref = useRef(null)

  useEffect(() => {
    document.title = 'Projetos · TaskNexus'
  }, [])

  const totalFailure = !loading && !registry && Boolean(errors.workspaces)
  const ready = !loading && Boolean(registry && board)

  // Only chats carry a time (the terminal API has none), keyed by session.
  const updatedAtByKey = useMemo(
    () => Object.fromEntries(chats.map((chat) => [chat.session_key, chat.updated_at])),
    [chats],
  )
  const summaries = useMemo(
    () => (ready
      ? buildWorkspaceSummaries({
        board,
        rows: sessions,
        updatedAtByKey,
        showArchived,
        hasUnassigned: hasUnassignedPlaces(board) || unassignedKnown === true,
      })
      : null),
    [ready, board, sessions, updatedAtByKey, showArchived, unassignedKnown],
  )

  const waitingTotal = board ? board.waiting.length : 0
  // "Ver quem espera" opens the global list already filtered by who waits.
  const showWaiting = useCallback(() => goTo(waitingPath), [goTo])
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

  // Focus goes back to the button that opened the dialog; when it is gone, to the h1.
  const returnFocusTo = (trigger) => () => (trigger && trigger.isConnected ? trigger : h1Ref.current)
  const openNewWorkspace = (event) => setDialog({ trigger: event.currentTarget })
  const closeDialog = useCallback(() => setDialog(null), [])

  const hasArchivedWorkspace = ready && registry.workspaces.some((workspace) => workspace.archived)
  const allArchived = ready && registry.workspaces.length > 0 && registry.workspaces.every((workspace) => workspace.archived)
  const items = summaries ? summaries.items : []

  // A plain click enters the workspace inside the app, always on its entry tab.
  const enter = (path) => internalLinkHandler(goTo, path, () => setTab('chats'))

  return (
    <div className="v3-screen v3-projects v3-ws-home">
      <header className="v3-ws-home__header">
        <div className="v3-ws-home__heading">
          <AllChatsNav current="home" goTo={goTo} />
          <h1 ref={h1Ref} tabIndex={-1} className="v3-type-title-lg v3-screen__title">Workspaces</h1>
          {summaries && (
            <p className="v3-ws-home__meta v3-type-body-sm">
              {plural(summaries.totals.workspaces, 'workspace', 'workspaces')} · {plural(summaries.totals.chats, 'chat', 'chats')} ·{' '}
              {summaries.totals.waiting > 0
                ? (
                  <a
                    href={waitingPath}
                    className="v3-ws-home__waiting"
                    onClick={internalLinkHandler(goTo, waitingPath)}
                  >
                    {summaries.totals.waiting} esperando você — ver
                  </a>
                )
                : '0 esperando você'}
            </p>
          )}
        </div>
        {ready && (
          <div className="v3-ws-home__controls">
            <div role="group" aria-label="Visualização" className="v3-ws-toggle">
              <button type="button" className="v3-ws-toggle__button v3-type-body-sm" aria-pressed={mode === 'cards'} onClick={() => setMode('cards')}>Cards</button>
              <button type="button" className="v3-ws-toggle__button v3-type-body-sm" aria-pressed={mode === 'list'} onClick={() => setMode('list')}>Lista</button>
            </div>
            {hasArchivedWorkspace && (
              <label className="v3-projects__check v3-type-body-sm">
                <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
                Mostrar arquivados
              </label>
            )}
            <Button variant="secondary" onClick={openNewWorkspace}>Novo workspace</Button>
          </div>
        )}
      </header>

      {loading && <LoadingState />}
      {totalFailure && <TotalFailure error={errors.workspaces} onRetry={refetch} />}
      {ready && (
        <>
          <PartialNotices errors={errors} liveAvailable={liveAvailable} />
          {items.length === 0 && (
            <div className="v3-state-box">
              <h2 className="v3-type-title-md v3-state-box__title">
                {allArchived ? 'Todos os workspaces estão arquivados' : 'Nenhum workspace cadastrado'}
              </h2>
              <p className="v3-type-body v3-state-box__text">
                {allArchived
                  ? 'Marque "Mostrar arquivados" para vê-los ou crie um workspace novo.'
                  : 'Quando houver workspaces e projetos cadastrados, eles aparecem aqui.'}
              </p>
              <Button variant="primary" onClick={openNewWorkspace}>Novo workspace</Button>
            </div>
          )}
          {items.length > 0 && mode === 'cards' && (
            <ul className="v3-ws-grid" aria-label="Workspaces">
              {items.map((item) => (
                <li key={item.key}>
                  <a
                    href={item.path}
                    className="v3-ws-card"
                    onClick={enter(item.path)}
                  >
                    <span className="v3-ws-card__top">
                      <span className="v3-workspace__dot" style={{ backgroundColor: `var(${item.dot})` }} aria-hidden="true" />
                      <span className="v3-ws-card__name v3-type-title-sm">{item.name}</span>
                      {item.archived && <Chip>arquivado</Chip>}
                      {item.waitingCount > 0 && (
                        <Chip tone="state" accent="fin" className="v3-ws-card__badge">{item.waitingCount} esperando você</Chip>
                      )}
                    </span>
                    <span className="v3-ws-card__counts v3-type-body-sm">
                      <span>{plural(item.projectCount, 'projeto', 'projetos')}</span>
                      <span>{plural(item.chatCount, 'chat', 'chats')}</span>
                      <span>{item.runningCount} rodando</span>
                    </span>
                    {item.projectTags.length > 0 && (
                      <span className="v3-ws-tags">
                        {item.projectTags.map((tag) => <span key={tag} className="v3-ws-tag v3-type-mono-sm">{tag}</span>)}
                      </span>
                    )}
                    <span className="v3-ws-card__last v3-type-label">{lastActivityText(item.lastActivity)}</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          {items.length > 0 && mode === 'list' && (
            <div className="v3-ws-table">
              <div className="v3-ws-row v3-ws-row--head v3-type-caption" aria-hidden="true">
                <span>Workspace</span>
                <span>Projetos</span>
                <span>Chats</span>
                <span>Atenção</span>
                <span>Última atividade</span>
              </div>
              <ul className="v3-ws-rows" aria-label="Workspaces">
                {items.map((item) => (
                  <li key={item.key}>
                    <a
                      href={item.path}
                      className="v3-ws-row v3-ws-row--link"
                      onClick={enter(item.path)}
                    >
                      <span className="v3-ws-row__name">
                        <span className="v3-workspace__dot" style={{ backgroundColor: `var(${item.dot})` }} aria-hidden="true" />
                        <span className="v3-ws-row__title v3-type-body">{item.name}</span>
                        {item.archived && <Chip>arquivado</Chip>}
                      </span>
                      <span className="v3-type-mono-sm">
                        <span className="v3-ws-row__label">Projetos: </span>{item.projectCount}
                      </span>
                      <span className="v3-type-mono-sm">
                        <span className="v3-ws-row__label">Chats: </span>{item.chatCount}
                      </span>
                      <span className="v3-ws-row__attention">
                        {item.waitingCount > 0
                          ? <Chip tone="state" accent="fin">{item.waitingCount} esperando você</Chip>
                          : <span className="v3-ws-row__none v3-type-label"><span className="v3-projects__sr-only">Nada espera você</span><span aria-hidden="true">—</span></span>}
                      </span>
                      <span className="v3-ws-row__last v3-type-label">{lastActivityText(item.lastActivity)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {dialog && (
        <WorkspaceDialog mutations={mutations} onClose={closeDialog} returnFocusTo={returnFocusTo(dialog.trigger)} />
      )}
    </div>
  )
}
