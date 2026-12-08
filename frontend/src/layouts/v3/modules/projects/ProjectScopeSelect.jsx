import { useEffect, useRef, useState } from 'react'
import ScopeCombobox from '../../components/ScopeCombobox/ScopeCombobox.jsx'
import { useToast } from '../../components/Toast/toastContext.js'
import WorkspaceDialog from './WorkspaceDialog.jsx'
import { ALL_SCOPE, buildProjectScopeGroups, resolveProjectScope, spokenScopeChoice } from './projectScopeOptions.js'
import { useStoredProjectScope, writeProjectScope } from './projectScopeStorage.js'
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

// The "Projeto" selector, with the "Novo projeto" dialog. Three modes:
//   'filter' (default)  a screen filter that remembers its choice (the Board): `scope` is what useProjectScopeFilter
//                       handed out; `noun` is what the screen lists ('cards'), for the spoken phrases.
//   'route'             the scope is the ADDRESS (Projetos): `value` comes from the URL. A choice is saved for
//                       `owner` BEFORE `onScopeChange(value)` runs; the host navigates (the screen remounts, so it
//                       is the host that speaks and moves the focus). A project just created is announced by a toast
//                       of the shell, because the region of this screen is about to unmount.
//   'field'             a field of a form (the "Novo chat" dialog): `value` and `onValueChange(value, { created }?)`, no "Todos"
//                       and nothing saved. `inDialog` opens the list in the flow; `initialFocus` makes it the first
//                       focus of the dialog.
// Common: index, registryStatus ('loading' | 'ready' | 'failed'), refetchRegistry() -> Promise (they come from the
// host's registry read), accent, announce(text) (the persistent role="status" region of the screen, optional in the
// 'route' and 'field' modes), triggerRef.
export default function ProjectScopeSelect({
  mode = 'filter',
  scope = null,
  value: valueProp = ALL_SCOPE,
  owner = 'projects',
  onScopeChange,
  onValueChange,
  index,
  registryStatus,
  refetchRegistry,
  noun,
  accent = 'kan',
  showArchived = false,
  hasUnassigned = null,
  waitingByScope = null,
  announce,
  triggerRef: triggerRefProp = null,
  inDialog = false,
  initialFocus = false,
}) {
  const ownTriggerRef = useRef(null)
  const triggerRef = triggerRefProp ?? ownTriggerRef
  const spokeFallbackRef = useRef(false)
  const [creating, setCreating] = useState(false)
  const [createdKey, setCreatedKey] = useState(null)
  const toast = useToast()
  // The creation succeeded even when the read that follows it fails: the dialog shows no error then.
  const mutations = useRegistryMutations({ onDone: () => Promise.resolve(refetchRegistry?.()).catch(() => {}) })
  const filter = mode === 'filter'
  const value = filter ? scope.value : valueProp
  const fellBack = filter && scope.fellBack

  useEffect(() => {
    // Re-arm once the fall ends, so the next fall on this mount is spoken again.
    if (!fellBack) {
      spokeFallbackRef.current = false
      return
    }
    if (spokeFallbackRef.current) return
    spokeFallbackRef.current = true
    announce(FELL_BACK_TEXT)
  }, [fellBack, announce])

  const groups = buildProjectScopeGroups({
    index, selected: value, showArchived, hasUnassigned, waitingByScope, mode: mode === 'field' ? 'field' : 'filter',
  })
  // A project just created that the index does not carry yet is still loading, not gone.
  const awaitingCreated = filter
    ? scope.pending && value === scope.createdKey
    : createdKey !== null && value === createdKey && !index?.workspaceByKey.has(value)
  let status = 'ready'
  let statusText = ''
  if (registryStatus === 'failed') {
    status = 'unavailable'
    statusText = 'Projetos indisponíveis'
  } else if (registryStatus === 'loading' || awaitingCreated) {
    status = 'loading'
    statusText = 'Carregando projetos'
  }

  const choose = (next) => {
    if (filter) {
      scope.select(next)
      announce(spokenScopeChoice(noun, next, index?.workspaceByKey.get(next)?.name))
    } else if (mode === 'route') {
      if (next === value) return
      writeProjectScope(owner, next)
      onScopeChange(next)
    } else if (next !== value) {
      onValueChange(next)
    }
  }
  const created = (workspace) => {
    if (filter) {
      scope.selectCreated(workspace.key)
      announce(`Projeto ${workspace.name} criado. Mostrando ${workspace.name}.`)
    } else if (mode === 'route') {
      writeProjectScope(owner, workspace.key)
      toast.push({ text: `Projeto ${workspace.name} criado. Mostrando ${workspace.name}.`, kind: 'info' })
      onScopeChange(workspace.key)
    } else {
      setCreatedKey(workspace.key)
      onValueChange(workspace.key, { created: true })
    }
  }
  const openDialog = () => {
    setCreating(true)
    announce?.('Janela Novo projeto aberta.')
  }

  return (
    <>
      <ScopeCombobox
        label="Projeto"
        sheetTitle="Projeto"
        value={value}
        groups={groups}
        onChange={choose}
        onAction={openDialog}
        status={status}
        statusText={statusText}
        accent={accent}
        triggerRef={triggerRef}
        inDialog={inDialog}
        initialFocus={initialFocus}
      />
      {creating && (
        <WorkspaceDialog
          mutations={mutations}
          onClose={() => setCreating(false)}
          onCreated={created}
          returnFocusTo={triggerRef}
        />
      )}
    </>
  )
}
