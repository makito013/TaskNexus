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

// The groups of the combobox.
//   mode 'filter' (default): "Todos", the projects, "Sem projeto" (only when something lives outside, or while it is
//     the selected value) and the "Novo projeto" action. The project in the address stays listed while archived.
//   mode 'field': the Projeto field of a form: no "Todos" (a chat is born in ONE project), the active projects
//     only, "Sem projeto" always (it is a place a chat can be started in) and the same action.
export function buildProjectScopeGroups({
  index, selected = ALL_SCOPE, showArchived = false, hasUnassigned = null, waitingByScope = null, mode = 'filter',
}) {
  const field = mode === 'field'
  const option = (value, text) => withWaiting({ value, text }, waitingByScope?.get(value))
  const projects = (index?.workspaces ?? [])
    .filter((workspace) => !workspace.archived || (!field && (showArchived || workspace.key === selected)))
    .map((workspace) => option(workspace.key, workspace.name))
  const outside = field || hasUnassigned === true || selected === NO_PROJECT_SCOPE
    ? [option(NO_PROJECT_SCOPE, NO_PROJECT_LABEL)]
    : []
  const everyone = field ? [] : [{ value: ALL_SCOPE, text: ALL_LABEL }]
  return [
    { id: 'projects', label: 'Projetos', kind: 'choice', options: [...everyone, ...projects, ...outside] },
    {
      id: 'actions',
      label: 'Ações',
      kind: 'action',
      options: [{ value: NEW_PROJECT_ACTION, text: 'Novo projeto', accessibleName: 'Novo projeto, abre uma janela' }],
    },
  ]
}

// A value the Projeto field of a form may hold: "Sem projeto", or a project of the registry that is not archived.
export function isFieldChoice(value, index) {
  if (value === NO_PROJECT_SCOPE) return true
  const workspace = index?.workspaceByKey.get(value)
  return Boolean(workspace && !workspace.archived)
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

// What the screen says after a scope was chosen, for its role="status" region ("Mostrando chats de Pessoal.").
export function spokenScopeChoice(noun, value, name) {
  if (value === ALL_SCOPE) return `Mostrando ${noun} de todos os projetos.`
  if (value === NO_PROJECT_SCOPE) return `Mostrando ${noun} sem projeto.`
  return `Mostrando ${noun} de ${name}.`
}
