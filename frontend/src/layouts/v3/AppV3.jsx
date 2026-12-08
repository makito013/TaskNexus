import { useCallback, useEffect, useRef, useState } from 'react'
import { useMediaQuery } from '../../hooks/useMediaQuery.js'
import { useRoute } from '../../hooks/useRoute.js'
import ComingSoon from './components/ComingSoon/ComingSoon.jsx'
import Island from './components/Island/Island.jsx'
import ModuleRail from './components/ModuleRail/ModuleRail.jsx'
import ToastHost from './components/Toast/ToastHost.jsx'
import { useTalkingPulse } from './hooks/useTalkingPulse.js'
import { focusScreenHeadingWhenReady } from './focusScreenHeading.js'
import { IslandProvider } from './IslandContext.jsx'
import {
  DEFAULT_MODULE_ID,
  MODULES,
  colleaguesOf,
  legacyRedirectFor,
  moduleById,
  pushSessionKey,
  routeForPath,
  workspacePath,
} from './modules.js'
import { chatEntryOf } from './modules/chat/chatBackTarget.js'
import { BoardViewProvider } from './BoardViewContext.jsx'
import BoardScreen from './modules/board/BoardScreen.jsx'
import ChatScreen from './modules/chat/ChatScreen.jsx'
import ChatSessionHost from './modules/chat/ChatSessionHost.jsx'
import ChatViewportShell from './modules/chat/ChatViewportShell.jsx'
import { NARROW_SHELL_QUERY } from './modules/chat/viewport.js'
import AllChatsScreen from './modules/projects/AllChatsScreen.jsx'
import ProjectsScreen from './modules/projects/ProjectsScreen.jsx'
import ProjectsSessionsProvider, { chatPath } from './sessions/ProjectsSessionsProvider.jsx'
import { useProjectsSessions } from './sessions/useProjectsSessions.js'
import TasksScreen from './modules/tasks/TasksScreen.jsx'
import ViewerShell from './modules/viewer/ViewerShell.jsx'
import { ProjectsViewProvider } from './ProjectsViewContext.jsx'
import { useV3Theme } from './theme/useV3Theme.js'
import './AppV3.css'

// Projetos is one screen scoped by the route (view 'workspace': "Todos" at /projects, or one project).
const SCREENS = { tasks: TasksScreen }

// A push notification opens `/?session=<key>`. Once the first poll answered, a key that is a chat goes
// to its conversation and any other key goes to Projects (the V2 terminal keys have no screen here).
// Renders nothing; replace (not push) keeps the back button out of the redirect.
function PushLinkRedirect({ sessionKey, replace }) {
  const { chats, loaded } = useProjectsSessions()
  useEffect(() => {
    if (!loaded) return
    const isChat = chats.some((chat) => chat?.session_key === sessionKey)
    replace(isChat ? chatPath(sessionKey) : moduleById('projects').path)
  }, [loaded, chats, sessionKey, replace])
  return null
}

// The v3 shell (desktop): module rail | content column with the sticky island on
// top and the screen of the open module below. The route table is modules.js;
// "/" and unknown paths are replaced (not pushed) by the default module.
//
// The island is ONE element for the whole session (never keyed by module), so
// its role="status" phrase is announced when it changes. Modules with live data
// drive it through IslandContext; the others show their static phrase.
export default function AppV3({ initialTheme, onSwitchToV2 }) {
  const { theme, toggleTheme } = useV3Theme({ initialTheme })
  const [path, navigate, replace, search] = useRoute()
  const [islandReport, setIslandReport] = useState(null)

  // Read once: after the redirect the query string is gone from the address.
  const [linkedKey] = useState(() => pushSessionKey(window.location.pathname, window.location.search))
  const pendingPushKey = linkedKey && path === '/' ? linkedKey : null

  // The one-shot intention of arriving at Projetos: { moduleId, kind: 'entry' | 'scope', to, boot? }. `to` is the exact
  // address it is for (path + query): once the address is anything else the intention is dead (a later link back to
  // /projects must not apply the saved scope). It is born (a) on the very first render at /projects or /projects/,
  // (b) when the module is opened from another module or from a chat, (c) when the selector picks a scope.
  const [arrival, setArrival] = useState(() => {
    const first = routeForPath(path)
    return first?.view === 'workspace' && first.workspaceKey === ''
      ? { moduleId: 'projects', kind: 'entry', to: path + search, boot: true }
      : null
  })
  const arrivalRef = useRef(arrival)
  arrivalRef.current = arrival
  // Set just before a `replace` or a scope navigation of the shell: the level effect below must not move the focus
  // (the boot redirect leaves it where it is; a scope choice brings it back to the selector).
  const skipLevelFocusRef = useRef(false)

  const route = routeForPath(path)
  const routed = route ? moduleById(route.moduleId) : null
  const isChat = route?.view === 'chat'
  const isWorkspace = route?.view === 'workspace'
  const isAllChats = route?.view === 'allChats'
  const activeModule = routed || moduleById(DEFAULT_MODULE_ID)

  // After the redirect `path` is the replaced one (useRoute.replace updates it),
  // so nothing below reads a stale "/" or an unknown path.
  useEffect(() => {
    if (!routed && !pendingPushKey) replace(legacyRedirectFor(path) ?? moduleById(DEFAULT_MODULE_ID).path)
  }, [routed, pendingPushKey, path, replace])

  const activeId = activeModule.id

  // The chat route has its own responsive shell (phone/tablet, decision D4): the stylesheets key on this
  // attribute of #root, written here and removed on leaving, so no other route is ever affected.
  useEffect(() => {
    if (!isChat) return undefined
    const root = document.getElementById('root')
    if (!root) return undefined
    root.dataset.v3Route = 'chat'
    return () => {
      delete root.dataset.v3Route
    }
  }, [isChat])
  const narrowShell = useMediaQuery(NARROW_SHELL_QUERY)

  const openModule = useCallback(
    (moduleId) => {
      const target = moduleById(moduleId)
      // From a chat or from a project, the module's own entry leads back to the module's screen
      // (for Projetos, "Todos").
      if (!target) return
      // Already on the entry itself ("Todos", the Board): no new history entry.
      if (target.path === path && search === '') return
      // Projetos opened from another module or from a chat applies the scope saved on this device. From inside
      // Projetos (a project, "Todos os chats") it goes to "Todos" and nothing is applied (C4), or the click would
      // push and then replace straight back to the project it left.
      const insideProjects = activeId === 'projects' && route && route.view !== 'chat'
      if (target.id === 'projects' && !insideProjects) setArrival({ moduleId: 'projects', kind: 'entry', to: target.path })
      if (target.id !== activeId || (route && route.view !== 'screen')) navigate(target.path)
    },
    [navigate, activeId, route, path, search],
  )

  // The selector of Projetos chose a scope: the screen is about to remount (its key is the scope), so the shell keeps
  // the intention and the focus moves to the selector there, not to the heading.
  const selectProjectsScope = useCallback(
    (value) => {
      const to = workspacePath(value)
      skipLevelFocusRef.current = true
      setArrival({ moduleId: 'projects', kind: 'scope', to })
      navigate(to)
    },
    [navigate],
  )

  // The screen used the intention. `redirectTo` is the saved scope to show instead of "Todos": the shell replaces the
  // entry (never pushes, so Back does not return to the redirect) and, when the app booted here, keeps the focus off
  // the heading.
  const handleArrival = useCallback(
    (result) => {
      const current = arrivalRef.current
      setArrival(null)
      if (!result?.redirectTo) return
      if (current?.boot) skipLevelFocusRef.current = true
      replace(result.redirectTo)
    },
    [replace],
  )
  // Dead intentions go away as soon as the address moves on.
  useEffect(() => {
    if (arrival && arrival.to !== path + search) setArrival(null)
  }, [arrival, path, search])
  const liveArrival = arrival && arrival.moduleId === activeId && arrival.to === path + search ? arrival : null

  // Move focus to the screen heading when the module changes, not on first load.
  const previousIdRef = useRef(activeId)
  useEffect(() => {
    if (previousIdRef.current === activeId) return
    previousIdRef.current = activeId
    document.querySelector('.v3-shell__screen h1')?.focus()
  }, [activeId])

  // Inside Projetos, going between "Todos", "Todos os chats" and a project (or between two
  // projects) moves focus to the new heading too, and so does LEAVING a chat for one of them (the link that was clicked
  // unmounts with the chat and the focus would fall on the body). Not on the first load, not when entering a
  // chat (the chat looks after its own focus) and not on the push redirect to a chat ('chat' is a level of
  // its own: going from chat to chat changes nothing). The level never carries the query string: changing a
  // filter of "Todos os chats" does not move the focus.
  const projectsLevel = activeId === 'projects' && route
    ? (isChat ? 'chat' : isAllChats ? 'allChats' : isWorkspace ? `workspace:${route.workspaceKey}` : null)
    : null
  const previousLevelRef = useRef(projectsLevel)
  useEffect(() => {
    const previous = previousLevelRef.current
    previousLevelRef.current = projectsLevel
    const skipFocus = skipLevelFocusRef.current
    skipLevelFocusRef.current = false
    if (previous === null || projectsLevel === null || previous === projectsLevel || projectsLevel === 'chat') return undefined
    if (skipFocus) return undefined
    return focusScreenHeadingWhenReady()
  }, [projectsLevel])

  // A report of another module (or from before a module switch) is ignored.
  const liveReport = islandReport && islandReport.moduleId === activeId ? islandReport : null
  const message = liveReport?.message ?? activeModule.islandMessage
  const baseState = liveReport?.state ?? (activeModule.ready ? 'idle' : 'sleeping')
  const petState = useTalkingPulse(baseState, message)

  // Where the open chat came from, so the list beside it can follow ("Todos os chats" lists every chat, anything else
  // the workspace of the chat). Every route that is not a chat writes it; the chat route only reads it, so opening
  // another chat from the list keeps the scope. It lives in the shell, not in the address: the chat's URL stays the
  // same, and a reload or a link falls back to "the workspace of the chat". (React lets a component set its own state
  // while rendering when the value is derived from what it just read.)
  // `chatFrom` is the same idea for the header's "‹" arrow: the last routed screen that is not a chat (path and
  // query, so "Todos os chats" comes back with its filters; the workspace tab lives in ProjectsViewProvider). Both are
  // derived from the same route (chatEntryOf), so the list scope and the arrow never disagree.
  const { origin: originNow, from: fromNow } = chatEntryOf({ route, path, search })
  const [chatOrigin, setChatOrigin] = useState(null)
  const [chatFrom, setChatFrom] = useState(null)
  if (originNow !== undefined && originNow !== chatOrigin) setChatOrigin(originNow)
  if (fromNow !== undefined && fromNow !== chatFrom) setChatFrom(fromNow)

  let Screen = SCREENS[activeModule.id]
  let screenProps
  let screenKey
  if (isChat) {
    Screen = ChatScreen
    screenProps = { sessionKey: route.sessionKey, origin: chatOrigin, backTo: chatFrom }
  } else if (isAllChats) {
    // No key: a new filter must not remount the screen (it would lose the typed text and the collapses).
    Screen = AllChatsScreen
    screenProps = { search, navigate, replace }
  } else if (isWorkspace) {
    Screen = ProjectsScreen
    // A key per workspace: each one starts with a clean screen state.
    screenKey = route.workspaceKey
    screenProps = {
      workspaceKey: route.workspaceKey,
      arrival: liveArrival,
      onArrivalHandled: handleArrival,
      onScopeSelect: selectProjectsScope,
    }
  } else if (route?.view === 'board') {
    Screen = BoardScreen
    screenKey = route.boardId
    screenProps = { boardId: route.boardId }
  }

  return (
    <IslandProvider value={setIslandReport}>
      <ProjectsSessionsProvider navigate={navigate}>
        {/* The Projetos view state and the toasts outlive the screens: a trip to a chat and back keeps the tab. */}
        <ProjectsViewProvider>
          <BoardViewProvider>
          <ToastHost>
            {pendingPushKey ? <PushLinkRedirect sessionKey={pendingPushKey} replace={replace} /> : null}
            {/* Above <main>: the open conversation's socket outlives the screen (CA38). Inert until a chat is opened. */}
            <ChatSessionHost activeKey={isChat ? route.sessionKey : null}>
              {/* The file viewer's state and toasts live here too: its tabs and open panel survive a trip to another screen. */}
              <ViewerShell activeSessionKey={isChat ? route.sessionKey : null}>
                {/* Anchors the shell root to the visual viewport (soft keyboard) only on the chat route, <= 1279. */}
                {isChat && narrowShell ? <ChatViewportShell /> : null}
                <ModuleRail
                  modules={MODULES}
                  activeId={activeId}
                  onSelect={openModule}
                  theme={theme}
                  onToggleTheme={toggleTheme}
                  onSwitchToV2={onSwitchToV2}
                />
                <div className="v3-main-column v3-shell__column">
                  <Island
                    pet={activeModule.pet}
                    state={petState}
                    message={message}
                    actions={liveReport?.actions}
                    colleagues={colleaguesOf(activeModule.id)}
                    onColleagueSelect={openModule}
                  />
                  <main className="v3-shell__screen">
                    {Screen ? <Screen key={screenKey} {...screenProps} /> : <ComingSoon key={activeModule.id} module={activeModule} />}
                  </main>
                </div>
              </ViewerShell>
            </ChatSessionHost>
          </ToastHost>
          </BoardViewProvider>
        </ProjectsViewProvider>
      </ProjectsSessionsProvider>
    </IslandProvider>
  )
}
