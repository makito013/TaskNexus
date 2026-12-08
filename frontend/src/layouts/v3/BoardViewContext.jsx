import { createContext, useCallback, useContext, useMemo, useState } from 'react'

// The view state of the Board that has to outlive the screen (a trip to a chat or to another module and
// back), one record per boardId. Memory only: nothing is written to the address or to web storage. The
// Projeto scope does not live here: it is remembered per device (modules/projects/projectScopeStorage.js).
//   projectRefinement  the folder refined on the board, marked with the scope it was chosen in
//   showArchived       "Mostrar arquivados"
//   unassignedKnown    whether some card lives outside every project (null = not known yet)
const DEFAULT_BOARD_STATE = Object.freeze({
  projectRefinement: Object.freeze({ workspaceKey: '', projectKey: '' }),
  showArchived: false,
  unassignedKnown: null,
})

function useBoardRecords() {
  const [records, setRecords] = useState({})
  const patch = useCallback((boardId, key, value) => {
    setRecords((current) => {
      const record = current[boardId] ?? DEFAULT_BOARD_STATE
      if (Object.is(record[key], value)) return current
      return { ...current, [boardId]: { ...record, [key]: value } }
    })
  }, [])
  return useMemo(() => ({ records, patch }), [records, patch])
}

const BoardViewContext = createContext(null)

export function BoardViewProvider({ children }) {
  const value = useBoardRecords()
  return <BoardViewContext.Provider value={value}>{children}</BoardViewContext.Provider>
}

// Without a provider (a board rendered on its own, as the tests do) the state is local to the caller.
export function useBoardView(boardId) {
  const shared = useContext(BoardViewContext)
  const local = useBoardRecords()
  const { records, patch } = shared ?? local
  const setProjectRefinement = useCallback((value) => patch(boardId, 'projectRefinement', value), [patch, boardId])
  const setShowArchived = useCallback((value) => patch(boardId, 'showArchived', value), [patch, boardId])
  const setUnassignedKnown = useCallback((value) => patch(boardId, 'unassignedKnown', value), [patch, boardId])
  return { ...(records[boardId] ?? DEFAULT_BOARD_STATE), setProjectRefinement, setShowArchived, setUnassignedKnown }
}
