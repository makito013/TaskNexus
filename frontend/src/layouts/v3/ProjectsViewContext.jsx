import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import { DEFAULT_COLUMN_STATE, mergeColumnState } from './modules/projects/columnState.js'

// What the Chats tab filters by when nothing was chosen. `folder` is the id of the one folder shown ('' = every folder).
const DEFAULT_CHATS_FILTERS = Object.freeze({ q: '', state: 'all', recent: 'all', folder: '' })

// The view state of the Projetos screen that has to outlive the screen: the open
// tab, the workspace filter and "Mostrar arquivados". Going to a chat ("Ver",
// "Citar") unmounts the screen; coming back finds these as they were. Memory
// only: nothing here is written to the address or to web storage.
//
// chatsFilters: the search / state / Ativas-Salvas of the Chats tab, one entry per workspace key
// ('' = "Todos"): getChatsFilters(key) always answers a full { q, state, recent, folder },
// setChatsFilters(key, patch) merges the patch into it.
// onlyWaiting: "Só quem espera você", one boolean per workspace key: getOnlyWaiting(key), setOnlyWaiting(key, value).
// None of the above may be born in a useState of the screen: the screen remounts when the person comes back from a chat
// with "‹", and finds them here as they were.
// columnState: what the chats column of a workspace remembers ({ query, state, collapsed, scrollTop }), one entry
// per workspace key: getColumnState(key) always answers a full one, setColumnState(key, patch) merges the patch.
// projectsRead: what Projetos last read ({ registryIndex, agents }), so the chat screen starts from it instead of from
// nothing. A ref: nothing re-renders when Projetos polls; getProjectsRead() is meant for the mount of a screen.
function useViewState() {
  const [tab, setTab] = useState('chats')
  const [workspaceKey, setWorkspaceKey] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [chatsFilters, setChatsFiltersState] = useState({})
  const setChatsFilters = useCallback((key, patch) => {
    setChatsFiltersState((current) => ({ ...current, [key]: { ...DEFAULT_CHATS_FILTERS, ...current[key], ...patch } }))
  }, [])
  const getChatsFilters = useCallback((key) => chatsFilters[key] ?? DEFAULT_CHATS_FILTERS, [chatsFilters])
  const [onlyWaitingByKey, setOnlyWaitingMap] = useState({})
  const setOnlyWaiting = useCallback((key, value) => {
    setOnlyWaitingMap((current) => (Boolean(current[key]) === Boolean(value) ? current : { ...current, [key]: Boolean(value) }))
  }, [])
  const getOnlyWaiting = useCallback((key) => onlyWaitingByKey[key] === true, [onlyWaitingByKey])
  const [columnState, setColumnStateMap] = useState({})
  const setColumnState = useCallback((key, patch) => {
    setColumnStateMap((current) => ({ ...current, [key]: mergeColumnState(current[key], patch) }))
  }, [])
  const getColumnState = useCallback((key) => columnState[key] ?? DEFAULT_COLUMN_STATE, [columnState])
  const projectsReadRef = useRef({ registryIndex: null, agents: null })
  const rememberProjectsRead = useCallback((patch) => {
    projectsReadRef.current = { ...projectsReadRef.current, ...patch }
  }, [])
  const getProjectsRead = useCallback(() => projectsReadRef.current, [])
  return useMemo(
    () => ({
      tab, setTab, workspaceKey, setWorkspaceKey, showArchived, setShowArchived,
      getChatsFilters, setChatsFilters, getOnlyWaiting, setOnlyWaiting, getColumnState, setColumnState,
      rememberProjectsRead, getProjectsRead,
    }),
    [
      tab, workspaceKey, showArchived, getChatsFilters, setChatsFilters, getOnlyWaiting, setOnlyWaiting, getColumnState, setColumnState,
      rememberProjectsRead, getProjectsRead,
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
