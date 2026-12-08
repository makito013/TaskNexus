import { createContext, useCallback, useContext, useMemo, useState } from 'react'

export const ARTIFACTS_MODULE_KEY = 'module'

// The filters of the Artefatos screen that have to outlive it (a trip to a chat or to another module and back), one
// record per `stateKey`. Memory only: nothing is written to the address or to web storage. `stateKey` is the scope the
// screen lives in: Artefatos is a module of its own, so its screen uses the one key ARTIFACTS_MODULE_KEY (the Projeto
// it filters by is a choice saved per device, not a key of this state).
//   refinement       the folder refined in the gallery, marked with the scope it was chosen in
//   tipo, query, order  the type chip, the search text and the sort order
//   showArchived     "Mostrar arquivados"
//   unassignedKnown  whether some artifact lives outside every project (null = not known yet)
const DEFAULT_ARTIFACTS_STATE = Object.freeze({
  refinement: Object.freeze({ workspaceKey: '', projectKey: '' }),
  tipo: 'todos',
  query: '',
  order: 'recentes',
  showArchived: false,
  unassignedKnown: null,
})

function useArtifactsRecords() {
  const [records, setRecords] = useState({})
  const patch = useCallback((stateKey, key, value) => {
    setRecords((current) => {
      const record = current[stateKey] ?? DEFAULT_ARTIFACTS_STATE
      if (Object.is(record[key], value)) return current
      return { ...current, [stateKey]: { ...record, [key]: value } }
    })
  }, [])
  return useMemo(() => ({ records, patch }), [records, patch])
}

const ArtifactsViewContext = createContext(null)

export function ArtifactsViewProvider({ children }) {
  const value = useArtifactsRecords()
  return <ArtifactsViewContext.Provider value={value}>{children}</ArtifactsViewContext.Provider>
}

// Without a provider (a screen rendered on its own, as the tests do) the state is local to the caller.
export function useArtifactsView(stateKey) {
  const shared = useContext(ArtifactsViewContext)
  const local = useArtifactsRecords()
  const { records, patch } = shared ?? local
  const setRefinement = useCallback((value) => patch(stateKey, 'refinement', value), [patch, stateKey])
  const setTipo = useCallback((value) => patch(stateKey, 'tipo', value), [patch, stateKey])
  const setQuery = useCallback((value) => patch(stateKey, 'query', value), [patch, stateKey])
  const setOrder = useCallback((value) => patch(stateKey, 'order', value), [patch, stateKey])
  const setShowArchived = useCallback((value) => patch(stateKey, 'showArchived', value), [patch, stateKey])
  const setUnassignedKnown = useCallback((value) => patch(stateKey, 'unassignedKnown', value), [patch, stateKey])
  return {
    ...(records[stateKey] ?? DEFAULT_ARTIFACTS_STATE),
    setRefinement,
    setTipo,
    setQuery,
    setOrder,
    setShowArchived,
    setUnassignedKnown,
  }
}
