import { useCallback, useEffect, useRef } from 'react'
import { resolveProjectName } from '../chat/useProjectName.js'
import { PROJECTS_HOME_PATH, projectsMonitorPath, workspacePath } from '../../modules.js'
import { isAutomationActivityRow } from '../../sessions/automationChats.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import MonitorScreen from '../monitor/MonitorScreen.jsx'
import ProjectScopeSelect from './ProjectScopeSelect.jsx'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'
import { useWorkspaceRegistry } from './useWorkspaceRegistry.js'
import './ProjectsScreen.css'
import './Workspaces.css'

// "Monitor de chats" of Projetos (/projects/monitor/<key>): the shared monitor with the source "project", i.e. the
// manual chats of the chosen project and its live terminals. The chats of automations are left out (card 413): they
// are followed in the monitor of Automações.
// Its grid is its own (layout `project:<key>`, one grid per source). The Projeto selector of the header changes the
// address; with no project chosen ("Todos" has no monitor) the screen asks for one.
export default function ProjectsMonitorScreen({ workspaceKey = '', navigate }) {
  const registry = useWorkspaceRegistry()
  const h1Ref = useRef(null)
  const { hiddenKeys } = useProjectsSessions()
  const manualOnly = useCallback((row) => !isAutomationActivityRow(row, hiddenKeys), [hiddenKeys])
  const workspace = registry.index?.workspaceByKey.get(workspaceKey) ?? null
  const missing = Boolean(workspaceKey) && registry.status === 'ready' && !workspace
  // Lot 3.5 (CA1.8): the reasons of a run in the monitor name the card's project by the registry, never by a path.
  const projectName = useCallback(
    (key) => resolveProjectName(key, registry.index?.projectByKey ? registry.index : null) || null,
    [registry.index],
  )

  useEffect(() => {
    document.title = 'Monitor de chats · TaskNexus'
  }, [])

  const go = (to) => (event) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigate(to)
  }
  const back = workspaceKey && !missing ? workspacePath(workspaceKey) : PROJECTS_HOME_PATH

  return (
    <div className="v3-screen v3-projects">
      <header className="v3-projects__header">
        <div className="v3-ws-header">
          <nav aria-label="Caminho" className="v3-crumb v3-type-body-sm">
            <a href={PROJECTS_HOME_PATH} className="v3-crumb__link" onClick={go(PROJECTS_HOME_PATH)}>Projetos</a>
            {workspace ? (
              <>
                <span className="v3-crumb__sep" aria-hidden="true">/</span>
                <a href={back} className="v3-crumb__link" onClick={go(back)}>{workspace.name}</a>
              </>
            ) : null}
            <span className="v3-crumb__sep" aria-hidden="true">/</span>
            <span className="v3-crumb__current" aria-current="page">Monitor</span>
          </nav>
          <div className="v3-ws-header__row">
            <div className="v3-ws-header__title">
              <h1 ref={h1Ref} tabIndex={-1} className="v3-type-title-lg v3-screen__title v3-ws-header__h1">Monitor de chats</h1>
              {workspace ? <p className="v3-ws-header__meta v3-type-body-sm">{workspace.name}</p> : null}
            </div>
            <ProjectScopeSelect
              mode="route"
              owner="projects"
              value={workspaceKey}
              onScopeChange={(value) => navigate(projectsMonitorPath(value === NO_WORKSPACE_VALUE ? '' : value))}
              index={registry.index}
              registryStatus={registry.status}
              refetchRegistry={registry.refetch}
              accent="kan"
              hasUnassigned={false}
            />
          </div>
        </div>
      </header>
      {!workspaceKey ? (
        <div className="v3-state-box">
          <h2 className="v3-type-title-md v3-state-box__title">Escolha um Projeto</h2>
          <p className="v3-type-body v3-state-box__text">O monitor mostra os chats de um projeto de cada vez. Escolha o projeto no seletor acima.</p>
        </div>
      ) : missing ? (
        <div className="v3-state-box">
          <h2 className="v3-type-title-md v3-state-box__title">Projeto não encontrado</h2>
          <p className="v3-type-body v3-state-box__text">Não há um projeto com a chave &quot;{workspaceKey}&quot; no cadastro.</p>
        </div>
      ) : (
        <MonitorScreen key={workspaceKey} source="project" workspaceKey={workspaceKey} navigate={navigate} projectName={projectName} rowFilter={manualOnly} />
      )}
    </div>
  )
}
