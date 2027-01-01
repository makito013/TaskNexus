import { lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import LazyBoundary from '../../components/LazyBoundary/LazyBoundary.jsx'
import NarrowNotice, { BOARD_NARROW_WINDOW_QUERY, useNarrowWindow } from '../../components/NarrowNotice/NarrowNotice.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { useBoardView } from '../../BoardViewContext.jsx'
import { useIslandReport } from '../../IslandContext.jsx'
import { BOARD_PATH, DEFAULT_BOARD_ID, PROJECTS_HOME_PATH, boardCardIdOf, moduleById } from '../../modules.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { listSessions } from '../projects/agentBoard.js'
import { internalLinkHandler } from '../projects/internalLink.js'
import ProjectScopeSelect, { useProjectScopeFilter } from '../projects/ProjectScopeSelect.jsx'
import { countWaitingByScope } from '../projects/projectScopeOptions.js'
import { boardScopeOwner } from '../projects/projectScopeStorage.js'
import { LoadingState, TotalFailure } from '../projects/ProjectsStates.jsx'
import { useWorkspaceRegistry } from '../projects/useWorkspaceRegistry.js'
import { listDestinations } from './destinations.js'
import './BoardScreen.css'

// The board is a separate chunk: it pulls in the drag-and-drop library.
const BoardTab = lazy(() => import('./BoardTab.jsx'))

const NOTICE_ID = 'board-no-project-notice'
const CREATE_REASON_ID = 'board-new-card-reason'
const NO_AGENTS = []

// The Board module: one header (title, "Projeto", "Mostrar arquivados", "Resumo do board", "Novo card")
// over the board. The h1 renders in every state, outside the lazy chunk: the shell moves the focus to it.
const PHONE_MESSAGE = 'O Board precisa de uma janela de pelo menos 768 px de largura. Abra o TaskNexus no computador ou no tablet.'

//   search, replace  the query of the address and the shell's redirect: `?card=<id>` asks for that card
export default function BoardScreen({ boardId = DEFAULT_BOARD_ID, search = '', replace }) {
  const registry = useWorkspaceRegistry()
  const { index, status: registryStatus, refetch } = registry
  const { showArchived, setShowArchived, unassignedKnown, setUnassignedKnown } = useBoardView(boardId)
  const scope = useProjectScopeFilter({
    owner: boardScopeOwner(boardId), index, showArchived, hasUnassigned: unassignedKnown,
  })
  const { hiddenKeys, projectsLive, ptyPersisted, goTo } = useProjectsSessions()
  const narrow = useNarrowWindow(BOARD_NARROW_WINDOW_QUERY)
  const h1Ref = useRef(null)
  // The header button that opened each dialog, to give the focus back to it.
  const summaryTriggerRef = useRef(null)
  const createTriggerRef = useRef(null)
  const [announcement, setAnnouncement] = useState('')
  const [dataReady, setDataReady] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [createRequest, setCreateRequest] = useState(0)

  useEffect(() => {
    document.title = 'Board · TaskNexus'
  }, [])
  useEffect(() => {
    if (!narrow) return
    setSummaryOpen(false)
    setDataReady(false)
  }, [narrow])

  const waitingByScope = useMemo(
    () => (index
      ? countWaitingByScope(listSessions({
        registry: index,
        agents: NO_AGENTS,
        active: projectsLive.active,
        persisted: { ...ptyPersisted, ...projectsLive.persisted },
        hiddenKeys,
      }))
      : null),
    [index, projectsLive, ptyPersisted, hiddenKeys],
  )

  // The request of the address is over: a reload or a trip back to the module must not repeat it.
  const endCardRequest = useCallback(() => replace?.(BOARD_PATH, window.history.state), [replace])

  const retry = useCallback(() => refetch().catch(() => {}), [refetch])
  const failed = registryStatus === 'failed'
  const island = useMemo(() => (failed
    ? {
      message: 'Não consegui carregar o cadastro de projetos.',
      state: 'alert',
      actions: [{ label: 'Tentar de novo', onClick: retry }],
      bubble: 'sticky',
      failed: true,
      // A narrow window shows only its notice, so nothing on the screen tells the failure.
      ...(narrow ? { announce: true } : null),
    }
    : {
      message: moduleById('board').islandMessage,
      state: 'idle',
      actions: [],
      ...(registryStatus === 'loading' ? { loading: true } : null),
    }
  ), [failed, narrow, registryStatus, retry])
  useIslandReport('board', island)

  const ready = registryStatus === 'ready' && Boolean(index)
  const noDestination = ready && listDestinations(index).length === 0
  const canCreate = dataReady && !noDestination

  return (
    <div className="v3-screen v3-board-screen">
      <header className="v3-board-screen__header">
        <h1 ref={h1Ref} tabIndex={-1} className="v3-type-title-lg v3-screen__title">Board</h1>
        {!narrow && (
          <>
            <ProjectScopeSelect
              scope={scope}
              index={index}
              registryStatus={registryStatus}
              refetchRegistry={refetch}
              noun="cards"
              accent="navi"
              showArchived={showArchived}
              hasUnassigned={unassignedKnown}
              waitingByScope={waitingByScope}
              announce={setAnnouncement}
            />
            <label className="v3-board-screen__archived v3-type-body-sm">
              <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
              Mostrar arquivados
            </label>
            <div className="v3-board-screen__actions">
              <Button
                variant="text"
                aria-disabled={dataReady ? undefined : 'true'}
                onClick={(event) => {
                  if (!dataReady) return
                  summaryTriggerRef.current = event.currentTarget
                  setSummaryOpen(true)
                }}
              >
                Resumo do board
              </Button>
              <Button
                variant="primary"
                aria-disabled={canCreate ? undefined : 'true'}
                aria-describedby={noDestination ? CREATE_REASON_ID : undefined}
                onClick={(event) => {
                  if (!canCreate) return
                  createTriggerRef.current = event.currentTarget
                  setCreateRequest((count) => count + 1)
                }}
              >
                Novo card
              </Button>
              {noDestination && (
                <span id={CREATE_REASON_ID} className="v3-projects__sr-only">
                  Novo card indisponível. Cadastre um projeto para criar cards.
                </span>
              )}
            </div>
          </>
        )}
      </header>
      <p role="status" className="v3-projects__sr-only">{announcement}</p>

      {narrow && <NarrowNotice message={PHONE_MESSAGE} />}
      {!narrow && registryStatus === 'loading' && <LoadingState />}
      {!narrow && failed && <TotalFailure onRetry={retry} />}
      {!narrow && ready && (
        <>
          {noDestination && (
            <Panel notice="tiq">
              <span id={NOTICE_ID}>Cadastre um projeto para criar cards.</span>{' '}
              <a
                href={PROJECTS_HOME_PATH}
                className="v3-board-screen__link"
                aria-label="Abrir Projetos, para criar o primeiro projeto"
                onClick={internalLinkHandler(goTo, PROJECTS_HOME_PATH)}
              >
                Abrir Projetos
              </a>
            </Panel>
          )}
          <LazyBoundary label="Carregando o board…">
            <BoardTab
              boardId={boardId}
              registry={index}
              workspaceKey={scope.value}
              showArchived={showArchived}
              onHasUnassigned={setUnassignedKnown}
              onDataReady={setDataReady}
              summaryOpen={summaryOpen}
              onSummaryClose={() => setSummaryOpen(false)}
              summaryReturnFocus={summaryTriggerRef}
              createRequest={createRequest}
              createReturnFocus={createTriggerRef}
              headingRef={h1Ref}
              addCardDescribedBy={noDestination ? NOTICE_ID : undefined}
              requestedCardId={boardCardIdOf(search)}
              onCardRequestEnd={endCardRequest}
            />
          </LazyBoundary>
        </>
      )}
    </div>
  )
}
