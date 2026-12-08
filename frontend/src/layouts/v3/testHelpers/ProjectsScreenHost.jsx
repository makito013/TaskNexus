// Stands in for the shell (AppV3) around ProjectsScreen in tests: the scope is the "address", a choice of the
// Projeto selector changes it and the screen remounts on it (its key), while the view state outlives the screen.
import { useState } from 'react'
import { ProjectsViewProvider } from '../ProjectsViewContext.jsx'
import ProjectsScreen from '../modules/projects/ProjectsScreen.jsx'

export default function ProjectsScreenHost({ initialKey = '', onScopeSelect = null, ...rest }) {
  const [workspaceKey, setWorkspaceKey] = useState(initialKey)
  const select = (value) => {
    onScopeSelect?.(value)
    setWorkspaceKey(value)
  }
  return (
    <ProjectsViewProvider>
      <ProjectsScreen key={workspaceKey} workspaceKey={workspaceKey} onScopeSelect={select} {...rest} />
    </ProjectsViewProvider>
  )
}
