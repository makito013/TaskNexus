import { createContext, useCallback, useContext, useMemo, useState } from 'react'
import { DEFAULT_COLUMN_STATE, mergeColumnState } from './modules/projects/columnState.js'

// What the Chats tab filters by when nothing was chosen (the same words as the "Todos os chats" address).
const DEFAULT_CHATS_FILTERS = Object.freeze({ q: '', state: 'all', live: 'all' })

// The view state of the Projetos screen that has to outlive the screen: the open
// tab, the workspace filter and "Mostrar arquivados". Going to a chat ("Ver",
// "Citar") unmounts the screen; coming back finds these as they were. Memory
// only: nothing here is written to the address or to web storage.
//
// unassignedKnown: whether anything lives outside a workspace, as last reported
// by the Board tab (null = not known yet). The workspace filter needs it to keep
// "Sem workspace" selected across the trip to the chat.
// boardProject: the project refined on the Board tab, marked with the workspace it was chosen in
// (it only counts while that workspace is still the filter).
// chatsFilters: the search / state / Ativas-Salvas of the Chats tab, one entry per workspace key
// ('' = the unrouted screen): getChatsFilters(key) always answers a full { q, state, live },
// setChatsFilters(key, patch) merges the patch into it.
// columnState: what the chats column of a workspace remembers ({ query, state, collapsed, scrollTop }), one entry
// per workspace key: getColumnState(key) always answers a full one, setColumnState(key, patch) merges the patch.
function useViewState() {
  const [tab, setTab] = useState('chats')
  const [workspaceKey, setWorkspaceKey] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [unassignedKnown, setUnassignedKnown] = useState(null)
  const [boardProject, setBoardProject] = useState({ workspaceKey: '', projectKey: '' })
  const [chatsFilters, setChatsFiltersState] = useState({})
  const setChatsFilters = useCallback((key, patch) => {
    setChatsFiltersState((current) => ({ ...current, [key]: { ...DEFAULT_CHATS_FILTERS, ...current[key], ...patch } }))
  }, [])
  const getChatsFilters = useCallback((key) => chatsFilters[key] ?? DEFAULT_CHATS_FILTERS, [chatsFilters])
  const [columnState, setColumnStateMap] = useState({})
  const setColumnState = useCallback((key, patch) => {
    setColumnStateMap((current) => ({ ...current, [key]: mergeColumnState(current[key], patch) }))
  }, [])
  const getColumnState = useCallback((key) => columnState[key] ?? DEFAULT_COLUMN_STATE, [columnState])
  return useMemo(
    () => ({
      tab, setTab, workspaceKey, setWorkspaceKey, showArchived, setShowArchived, unassignedKnown, setUnassignedKnown,
      boardProject, setBoardProject, getChatsFilters, setChatsFilters, getColumnState, setColumnState,
    }),
    [
      tab, workspaceKey, showArchived, unassignedKnown, boardProject, getChatsFilters, setChatsFilters,
      getColumnState, setColumnState,
    ],
  )
}

const ProjectsViewContext = createContext(null)

export function ProjectsViewProvider({ children }) {
  const value = useViewState()
  return <ProjectsViewContext.Provider value={value}>{children}</ProjectsViewContext.Provider>
}

// Without a provider (a screen rendered on its own, as the tests do) the state
// is local to the component that asks for it.
export function useProjectsView() {
  const shared = useContext(ProjectsViewContext)
  const local = useViewState()
  return shared ?? local
}
