import { PROJECTS_HOME_PATH } from '../../modules.js'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { internalLinkHandler } from './internalLink.js'

// Header of Projetos: the breadcrumb "Projetos / <name>" (only inside one project: `crumb`), the h1 and the meta
// line, the Projeto selector beside the title (`select`) and the actions the screen puts after them (children). The h1 is the SAME node in every state of the
// screen (loading, failure, not found, ready): the shell moves the focus to it right after the
// navigation, and a node that remounts would lose that focus. Only its text changes.
export default function WorkspaceHeader({ title, meta = null, dot = null, h1Ref, select = null, crumb = true, children = null }) {
  const { goTo } = useProjectsSessions()
  return (
    <div className="v3-ws-header">
      {crumb && (
        <nav aria-label="Caminho" className="v3-crumb v3-type-body-sm">
          <a href={PROJECTS_HOME_PATH} className="v3-crumb__link" onClick={internalLinkHandler(goTo, PROJECTS_HOME_PATH)}>Projetos</a>
          <span className="v3-crumb__sep" aria-hidden="true">/</span>
          <span className="v3-crumb__current" aria-current="page">{title}</span>
        </nav>
      )}
      <div className="v3-ws-header__row">
        <div className="v3-ws-header__title">
          <h1 ref={h1Ref} tabIndex={-1} className="v3-type-title-lg v3-screen__title v3-ws-header__h1">
            {dot && <span className="v3-workspace__dot" style={{ backgroundColor: `var(${dot})` }} aria-hidden="true" />}
            {title}
          </h1>
          {meta && <p className="v3-ws-header__meta v3-type-body-sm">{meta}</p>}
        </div>
        {select}
        {children && <div className="v3-projects__actions">{children}</div>}
      </div>
    </div>
  )
}
