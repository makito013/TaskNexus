import { moduleForPath, routeForPath } from '../../modules.js'

// Where the "‹" arrow of the chat header leads, and what it is called: the last screen that is not a chat the user
// came from (kept by the shell), or, with none known (a direct link, a reload), the workspace of the chat, and
// without a workspace "Projetos" ("Todos", that is what `place.path` already is).
//   from      path (with its query string) of that screen, or null
//   place     ChatPlace { workspace, path }
//   registry  the workspace registry read ({ status, index }), only to name a workspace other than the chat's
// -> { path, label }. The stored path is kept whatever the registry is doing (it is already a valid screen); only
// the label of another workspace waits for its name and is just "Workspace" until then (or if it is unknown).
// A stored path that is no screen of the app falls back to the place.
export function chatBackTarget({ from, place, registry }) {
  const fallback = { path: place.path, label: place.workspace ? place.workspace.name : 'Projetos' }
  if (!from) return fallback
  const pathname = from.split(/[?#]/)[0]
  const route = routeForPath(pathname)
  if (route?.view === 'workspace') return { path: from, label: workspaceLabel(route.workspaceKey, place, registry) }
  const module = moduleForPath(pathname)
  return module ? { path: from, label: module.label } : fallback
}

// What the shell remembers about the screen it is on, for the chat that may come next: `from` (path + query) is where the
// "‹" arrow leads. A chat route changes nothing (undefined), an unrouted path (the "/" of a push link) clears it (null),
// any other screen sets it.
export function chatEntryOf({ route, path, search }) {
  if (route?.view === 'chat') return { from: undefined }
  if (!route) return { from: null }
  return { from: path + search }
}

// Mark of a chat's history entry: going back from it passes through a screen of the app that is not a chat, so another
// chat may take its place without the back leaving the app. An entry reached by a link or a push has none.
const SCREEN_BEHIND = 'v3ScreenBehind'

export function hasScreenBehind() {
  return window.history.state?.[SCREEN_BEHIND] === true
}

// The state of the entry about to be pushed on top of the current one: marked when the current screen is not a chat, or
// when its entry is already marked.
export function pushedEntryState() {
  const fromChat = routeForPath(window.location.pathname)?.view === 'chat'
  return !fromChat || hasScreenBehind() ? { [SCREEN_BEHIND]: true } : {}
}

function workspaceLabel(workspaceKey, place, registry) {
  if (workspaceKey === '') return 'Projetos'
  if (place.workspace?.key === workspaceKey) return place.workspace.name
  const known = registry?.status === 'ready' ? registry.index?.workspaceByKey.get(workspaceKey) : null
  return known ? known.name : 'Projeto'
}
