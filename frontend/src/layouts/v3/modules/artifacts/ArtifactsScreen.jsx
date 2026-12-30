import { lazy, useCallback, useEffect, useMemo, useState } from 'react'
import LazyBoundary from '../../components/LazyBoundary/LazyBoundary.jsx'
import NarrowNotice, { useNarrowWindow } from '../../components/NarrowNotice/NarrowNotice.jsx'
import { ARTIFACTS_MODULE_KEY, useArtifactsView } from '../../ArtifactsViewContext.jsx'
import { useIslandReport } from '../../IslandContext.jsx'
import { moduleById } from '../../modules.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { listSessions } from '../projects/agentBoard.js'
import ProjectScopeSelect, { useProjectScopeFilter } from '../projects/ProjectScopeSelect.jsx'
import { countWaitingByScope } from '../projects/projectScopeOptions.js'
import { LoadingState, TotalFailure } from '../projects/ProjectsStates.jsx'
import { useWorkspaceRegistry } from '../projects/useWorkspaceRegistry.js'
import './ArtifactsScreen.css'

// The gallery is a separate chunk: it pulls in the viewer and the dialogs.
const ArtifactsTab = lazy(() => import('./ArtifactsTab.jsx'))

const NO_AGENTS = []
const SCOPE_OWNER = 'artifacts'

// The Artefatos module: one header (title, "Projeto", "Mostrar arquivados") over the gallery of the files the agents
// generated. The h1 renders in every state, outside the lazy chunk: the shell moves the focus to it. The filters of the
// gallery live in ArtifactsViewContext (they outlive the screen); the Projeto is saved per device, apart from the ones of
// Projetos and Board.
export default function ArtifactsScreen() {
  const registry = useWorkspaceRegistry()
  const { index, status: registryStatus, refetch } = registry
  const { showArchived, setShowArchived, unassignedKnown, setUnassignedKnown } = useArtifactsView(ARTIFACTS_MODULE_KEY)
  const scope = useProjectScopeFilter({ owner: SCOPE_OWNER, index, showArchived, hasUnassigned: unassignedKnown })
  const { hiddenKeys, projectsLive, ptyPersisted } = useProjectsSessions()
  const narrow = useNarrowWindow()
  const [announcement, setAnnouncement] = useState('')

  useEffect(() => {
    document.title = 'Artefatos · TaskNexus'
  }, [])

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
      message: moduleById('artifacts').islandMessage,
      state: 'idle',
      actions: [],
      ...(registryStatus === 'loading' ? { loading: true } : null),
    }
  ), [failed, narrow, registryStatus, retry])
  useIslandReport('artifacts', island)

  const ready = registryStatus === 'ready' && Boolean(index)

  return (
    <div className="v3-screen v3-artifacts-screen">
      <header className="v3-artifacts-screen__header">
        <h1 tabIndex={-1} className="v3-type-title-lg v3-screen__title">Artefatos</h1>
        {!narrow && (
          <>
            <ProjectScopeSelect
              scope={scope}
              index={index}
              registryStatus={registryStatus}
              refetchRegistry={refetch}
              noun="artefatos"
              accent="arti"
              showArchived={showArchived}
              hasUnassigned={unassignedKnown}
              waitingByScope={waitingByScope}
              announce={setAnnouncement}
            />
            <label className="v3-artifacts-screen__archived v3-type-body-sm">
              <input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} />
              Mostrar arquivados
            </label>
          </>
        )}
      </header>
      <p role="status" className="v3-projects__sr-only">{announcement}</p>

      {narrow && <NarrowNotice />}
      {!narrow && registryStatus === 'loading' && <LoadingState />}
      {!narrow && failed && <TotalFailure onRetry={retry} />}
      {!narrow && ready && (
        <LazyBoundary label="Carregando os artefatos…">
          <ArtifactsTab
            registry={index}
            workspaceKey={scope.value}
            stateKey={ARTIFACTS_MODULE_KEY}
            showArchived={showArchived}
            onHasUnassigned={setUnassignedKnown}
          />
        </LazyBoundary>
      )}
    </div>
  )
}
