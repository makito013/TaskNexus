import { useEffect, useRef, useState } from 'react'
import ScopeCombobox from '../../components/ScopeCombobox/ScopeCombobox.jsx'
import WorkspaceDialog from './WorkspaceDialog.jsx'
import { ALL_SCOPE, NO_PROJECT_SCOPE, buildProjectScopeGroups, resolveProjectScope } from './projectScopeOptions.js'
import { useStoredProjectScope } from './projectScopeStorage.js'
import { useRegistryMutations } from './useRegistryMutations.js'

const FELL_BACK_TEXT = 'O projeto que estava selecionado não existe mais. Mostrando todos.'

// The scope a screen filters by: the one saved for `owner`, confirmed against the registry.
//   -> { value, pending, fellBack, createdKey, select(value), selectCreated(key) }
export function useProjectScopeFilter({ owner, index, showArchived = false, hasUnassigned = null }) {
  const [saved, setSaved] = useStoredProjectScope(owner)
  const [createdKey, setCreatedKey] = useState(null)
  const resolved = resolveProjectScope({ saved, index, showArchived, hasUnassigned, createdKey })
  return {
    ...resolved,
    createdKey,
    select: setSaved,
    selectCreated: (key) => {
      setCreatedKey(key)
      setSaved(key)
    },
  }
}

function spokenChoice(noun, value, name) {
  if (value === ALL_SCOPE) return `Mostrando ${noun} de todos os projetos.`
  if (value === NO_PROJECT_SCOPE) return `Mostrando ${noun} sem projeto.`
  return `Mostrando ${noun} de ${name}.`
}

// The "Projeto" selector of a screen filter, with the "Novo projeto" dialog.
//   scope          what useProjectScopeFilter handed out
//   index, registryStatus, refetchRegistry   from useWorkspaceRegistry
//   noun           what the screen lists ('cards'), for the spoken phrases
//   announce(text) the persistent role="status" region of the screen
export default function ProjectScopeSelect({
  scope,
  index,
  registryStatus,
  refetchRegistry,
  noun,
  accent,
  showArchived = false,
  hasUnassigned = null,
  waitingByScope = null,
  announce,
}) {
  const triggerRef = useRef(null)
  const spokeFallbackRef = useRef(false)
  const [creating, setCreating] = useState(false)
  // The creation succeeded even when the read that follows it fails: the dialog shows no error then.
  const mutations = useRegistryMutations({ onDone: () => refetchRegistry().catch(() => {}) })

  useEffect(() => {
    // Re-arm once the fall ends, so the next fall on this mount is spoken again.
    if (!scope.fellBack) {
      spokeFallbackRef.current = false
      return
    }
    if (spokeFallbackRef.current) return
    spokeFallbackRef.current = true
    announce(FELL_BACK_TEXT)
  }, [scope.fellBack, announce])

  const groups = buildProjectScopeGroups({
    index, selected: scope.value, showArchived, hasUnassigned, waitingByScope,
  })
  // A project just created that the index does not carry yet is still loading, not gone.
  const awaitingCreated = scope.pending && scope.value === scope.createdKey
  let status = 'ready'
  let statusText = ''
  if (registryStatus === 'failed') {
    status = 'unavailable'
    statusText = 'Projetos indisponíveis'
  } else if (registryStatus === 'loading' || awaitingCreated) {
    status = 'loading'
    statusText = 'Carregando projetos'
  }

  const choose = (value) => {
    scope.select(value)
    announce(spokenChoice(noun, value, index?.workspaceByKey.get(value)?.name))
  }
  const openDialog = () => {
    setCreating(true)
    announce('Janela Novo projeto aberta.')
  }

  return (
    <>
      <ScopeCombobox
        label="Projeto"
        sheetTitle="Projeto"
        value={scope.value}
        groups={groups}
        onChange={choose}
        onAction={openDialog}
        status={status}
        statusText={statusText}
        accent={accent}
        triggerRef={triggerRef}
      />
      {creating && (
        <WorkspaceDialog
          mutations={mutations}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            scope.selectCreated(created.key)
            announce(`Projeto ${created.name} criado. Mostrando ${created.name}.`)
          }}
          returnFocusTo={triggerRef}
        />
      )}
    </>
  )
}
