import { ALL_CHATS_PATH, PROJECTS_HOME_PATH, moduleForPath, routeForPath } from '../../modules.js'

// Where the "‹" arrow of the chat header leads, and what it is called: the last screen that is not a chat the user
// came from (kept by the shell), or, with none known (a direct link, a reload), the workspace of the chat, and
// without a workspace the Workspaces home (that is what `place.path` already is).
//   from      path (with its query string) of that screen, or null
//   place     ChatPlace { workspace, path }
//   registry  the workspace registry read ({ status, index }), only to name a workspace other than the chat's
// -> { path, label }. The stored path is kept whatever the registry is doing (it is already a valid screen); only
// the label of another workspace waits for its name and is just "Workspace" until then (or if it is unknown).
// A stored path that is no screen of the app falls back to the place.
export function chatBackTarget({ from, place, registry }) {
  const fallback = { path: place.path, label: place.workspace ? place.workspace.name : 'Workspaces' }
  if (!from) return fallback
  const pathname = from.split(/[?#]/)[0]
  const route = routeForPath(pathname)
  if (route?.view === 'allChats' || pathname === ALL_CHATS_PATH) return { path: from, label: 'Todos os chats' }
  if (route?.view === 'workspace') return { path: from, label: workspaceLabel(route.workspaceKey, place, registry) }
  if (pathname === PROJECTS_HOME_PATH) return { path: from, label: 'Workspaces' }
  const module = moduleForPath(pathname)
  return module ? { path: from, label: module.label } : fallback
}

// What the shell remembers about the screen it is on, for the chat that may come next: `origin` ('all' | null) scopes
// the list beside the chat, `from` (path + query) is where the "‹" arrow leads. Both come from the same route, so
// they cannot disagree: a chat route changes nothing (both undefined), an unrouted path (the "/" of a push link)
// clears both, any other screen sets both.
export function chatEntryOf({ route, path, search }) {
  if (route?.view === 'chat') return { origin: undefined, from: undefined }
  if (!route) return { origin: null, from: null }
  return { origin: route.view === 'allChats' ? 'all' : null, from: path + search }
}

function workspaceLabel(workspaceKey, place, registry) {
  if (place.workspace?.key === workspaceKey) return place.workspace.name
  const known = registry?.status === 'ready' ? registry.index?.workspaceByKey.get(workspaceKey) : null
  return known ? known.name : 'Workspace'
}
