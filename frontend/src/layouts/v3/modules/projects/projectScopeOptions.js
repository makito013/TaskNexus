// Options, validity and waiting count of the Projeto selector. Pure: no React, no I/O.
import { NO_WORKSPACE_VALUE } from './registryIndex.js'

export const ALL_SCOPE = ''
export const NO_PROJECT_SCOPE = NO_WORKSPACE_VALUE
// The "Novo projeto" action: never a scope.
export const NEW_PROJECT_ACTION = '__new'

const ALL_LABEL = 'Todos'
const NO_PROJECT_LABEL = 'Sem projeto'

function withWaiting(option, waiting) {
  if (!waiting) return option
  const badge = `${waiting} esperando você`
  return { ...option, badge, accessibleName: `${option.text}, ${badge}` }
}

// The groups of the combobox for a screen filter: "Todos", the projects, "Sem projeto" (only when something
// lives outside, or while it is the selected value) and the "Novo projeto" action.
export function buildProjectScopeGroups({ index, selected = ALL_SCOPE, showArchived = false, hasUnassigned = null, waitingByScope = null }) {
  const option = (value, text) => withWaiting({ value, text }, waitingByScope?.get(value))
  const projects = (index?.workspaces ?? [])
    .filter((workspace) => showArchived || !workspace.archived)
    .map((workspace) => option(workspace.key, workspace.name))
  const outside = hasUnassigned === true || selected === NO_PROJECT_SCOPE
    ? [option(NO_PROJECT_SCOPE, NO_PROJECT_LABEL)]
    : []
  return [
    { id: 'projects', label: 'Projetos', kind: 'choice', options: [{ value: ALL_SCOPE, text: ALL_LABEL }, ...projects, ...outside] },
    {
      id: 'actions',
      label: 'Ações',
      kind: 'action',
      options: [{ value: NEW_PROJECT_ACTION, text: 'Novo projeto', accessibleName: 'Novo projeto, abre uma janela' }],
    },
  ]
}

// The scope a screen really uses, derived from the saved one. The storage is never rewritten from here.
//   pending:  not enough is known yet to confirm the saved value
//   fellBack: the saved value no longer exists, so every project is shown
// createdKey: a project just created that the index may not carry yet (it is pending, never "gone").
export function resolveProjectScope({ saved, index, showArchived = false, hasUnassigned = null, createdKey = null }) {
  const keep = (value, pending = false) => ({ value, pending, fellBack: false })
  const fallBack = { value: ALL_SCOPE, pending: false, fellBack: true }
  if (saved === null) return keep(ALL_SCOPE)
  if (!index) return keep(saved, true)
  if (saved === ALL_SCOPE) return keep(ALL_SCOPE)
  if (saved === NO_PROJECT_SCOPE) {
    if (hasUnassigned === null) return keep(saved, true)
    return hasUnassigned ? keep(saved) : fallBack
  }
  const workspace = index.workspaceByKey.get(saved)
  if (!workspace) return saved === createdKey ? keep(saved, true) : fallBack
  return workspace.archived && !showArchived ? fallBack : keep(saved)
}

// -> Map<scope value, number of sessions that need the person>.
export function countWaitingByScope(rows) {
  const counts = new Map()
  for (const row of rows) {
    if (row.state !== 'needs_you') continue
    counts.set(row.scope, (counts.get(row.scope) ?? 0) + 1)
  }
  return counts
}
