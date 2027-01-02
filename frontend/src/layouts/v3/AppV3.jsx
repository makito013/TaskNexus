import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useMediaQuery } from '../../hooks/useMediaQuery.js'
import { useRoute } from '../../hooks/useRoute.js'
import Assistant from './components/Assistant/Assistant.jsx'
import { AssistantPrefsProvider } from './components/Assistant/AssistantPrefsContext.jsx'
import ComingSoon from './components/ComingSoon/ComingSoon.jsx'
import LanguageBootNotice from './components/LanguageBootNotice/LanguageBootNotice.jsx'
import ShellRail from './components/ModuleRail/ShellRail.jsx'
import { NoticesProvider } from './components/NoticesButton/NoticesContext.jsx'
import ScreenReportAnnouncer from './components/StatusAnnouncer/ScreenReportAnnouncer.jsx'
import StatusAnnouncer from './components/StatusAnnouncer/StatusAnnouncer.jsx'
import ToastHost from './components/Toast/ToastHost.jsx'
import { endChatOpenTransition, openChatWithTransition } from './chatOpenTransition.js'
import { focusScreenHeadingWhenReady } from './focusScreenHeading.js'
import { IslandProvider } from './IslandContext.jsx'
import {
  DEFAULT_MODULE_ID,
  MODULES,
  legacyRedirectFor,
  moduleById,
  pushSessionKey,
  routeForPath,
  workspacePath,
} from './modules.js'
import { locationToRemember, moduleEntryTarget } from './moduleMemory.js'
import { chatEntryOf, pushedEntryState } from './modules/chat/chatBackTarget.js'
import { ArtifactsViewProvider } from './ArtifactsViewContext.jsx'
import { BoardViewProvider } from './BoardViewContext.jsx'
import ArtifactsScreen from './modules/artifacts/ArtifactsScreen.jsx'
import AutomationsScreen from './modules/automations/AutomationsScreen.jsx'
import BoardScreen from './modules/board/BoardScreen.jsx'
import ChatScreen from './modules/chat/ChatScreen.jsx'
import ChatSessionHost from './modules/chat/ChatSessionHost.jsx'
import ChatViewportShell from './modules/chat/ChatViewportShell.jsx'
import { NARROW_SHELL_QUERY, PHONE_QUERY } from './modules/chat/viewport.js'
import DashboardProvider from './modules/dashboard/DashboardProvider.jsx'
import DashboardScreen from './modules/dashboard/DashboardScreen.jsx'
import ProjectsScreen from './modules/projects/ProjectsScreen.jsx'
import SettingsScreen from './modules/settings/SettingsScreen.jsx'
import ProjectsSessionsProvider, { chatPath } from './sessions/ProjectsSessionsProvider.jsx'
import { useProjectsSessions } from './sessions/useProjectsSessions.js'
import TasksScreen from './modules/tasks/TasksScreen.jsx'
import ViewerShell from './modules/viewer/ViewerShell.jsx'
import { ProjectsViewProvider } from './ProjectsViewContext.jsx'
import AttentionProvider from './sessions/AttentionProvider.jsx'
import { useV3Theme } from './theme/useV3Theme.js'
import './AppV3.css'

// Projetos is one screen scoped by the route (view 'workspace': "Todos" at /projects, or one project).
const SCREENS = { home: DashboardScreen, tasks: TasksScreen, settings: SettingsScreen }

// A push notification opens `/?session=<key>`. Once the first poll answered, a key that is a chat goes
// to its conversation and any other key goes to Projects (the V2 terminal keys have no screen here).
// Renders nothing; replace (not push) keeps the back button out of the redirect.
function PushLinkRedirect({ sessionKey, replace }) {
  const { chats, hiddenChats, loaded } = useProjectsSessions()
  useEffect(() => {
    if (!loaded) return
    // A hidden automation chat moved to the terminal is still a conversation (card 413).
    const isChat = [...chats, ...hiddenChats].some((chat) => chat?.session_key === sessionKey)
    replace(isChat ? chatPath(sessionKey) : moduleById('projects').path)
  }, [loaded, chats, hiddenChats, sessionKey, replace])
  return null
}

// The v3 shell: module rail | content column with the screen of the open module.
// The route table is modules.js; "/" and unknown paths are replaced (not pushed)
// by the default module.
//
// The screens tell the shell how they are through IslandContext; the one status
// region of the shell (StatusAnnouncer) says the reports that ask for it, and the
// floating assistant shows them with their actions.
// `failedLanguage`: the language the app should have opened in, when its texts did not load (the screen is in pt-BR).
export default function AppV3({ initialTheme, failedLanguage = null }) {
  const { theme, setTheme, unsaved: themeUnsaved } = useV3Theme({ initialTheme })

  // The leave guard of a screen with unsaved work (the automation editor, card 412): { shouldAsk(), ask(proceed) }.
  // Only that screen registers one, and removes it when it unmounts; with none, every path below behaves as before.
  const leaveGuardRef = useRef(null)
  const registerLeaveGuard = useCallback((guard) => {
    leaveGuardRef.current = guard
    return () => {
      if (leaveGuardRef.current === guard) leaveGuardRef.current = null
    }
  }, [])
  // Runs `action` now, or hands it to the guard, which asks once and runs it only if the person chooses to leave.
  const runGuarded = useCallback((action) => {
    const guard = leaveGuardRef.current
    if (guard?.shouldAsk()) guard.ask(action)
    else action()
  }, [])
  // The browser's back/forward: blocked while the guard asks (useRoute puts the address back); leaving then goes back.
  const blockPop = useCallback(() => {
    const guard = leaveGuardRef.current
    if (!guard?.shouldAsk()) return false
    guard.ask(() => window.history.back())
    return true
  }, [])
  const [path, navigateNow, replace, search] = useRoute({ blockPop })
  // Every navigation the shell hands out (rail, screens, chats, links) passes the guard. `replace` does not:
  // it only serves redirects.
  // From the list of Projetos to a chat it goes through the opening transition: what counts is the screen the person is on
  // at that moment, read from a ref so that `navigate` keeps its identity.
  const pathRef = useRef(path)
  pathRef.current = path
  const navigate = useCallback((to) => runGuarded(() => {
    const viewOf = (address) => routeForPath(new URL(address, window.location.origin).pathname)?.view
    const swap = () => navigateNow(to, pushedEntryState())
    if (viewOf(pathRef.current) === 'workspace' && viewOf(to) === 'chat') openChatWithTransition(swap, to)
    else {
      endChatOpenTransition()
      swap()
    }
  }), [runGuarded, navigateNow])
  // A chat picked in the list beside another one takes its place in the history (ChatScreen says when).
  const replaceChat = useCallback((to) => {
    endChatOpenTransition()
    replace(to, window.history.state)
  }, [replace])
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
  const activeModule = routed || moduleById(DEFAULT_MODULE_ID)

  // After the redirect `path` is the replaced one (useRoute.replace updates it),
  // so nothing below reads a stale "/" or an unknown path.
  useEffect(() => {
    if (!routed && !pendingPushKey) replace(legacyRedirectFor(path, search) ?? moduleById(DEFAULT_MODULE_ID).path)
  }, [routed, pendingPushKey, path, search, replace])

  const activeId = activeModule.id

  // The chat route has its own responsive shell (phone/tablet, decision D4): the stylesheets key on this
  // attribute of #root, written here and removed on leaving, so no other route is ever affected.
  // Before the paint: the opening transition takes its picture of the new screen right after the commit.
  useLayoutEffect(() => {
    if (!isChat) return undefined
    const root = document.getElementById('root')
    if (!root) return undefined
    root.dataset.v3Route = 'chat'
    return () => {
      delete root.dataset.v3Route
    }
  }, [isChat])
  const narrowShell = useMediaQuery(NARROW_SHELL_QUERY)
  const phone = useMediaQuery(PHONE_QUERY)

  // The "alt+tab" memory: the last screen each module was left on (path + query), derived from the route while
  // rendering (the same pattern as `chatFrom` below: it only sets state when the value differs, so it converges in
  // one extra render). A chat is never remembered. Memory only: a reload starts every module on its entry.
  const [moduleLocations, setModuleLocations] = useState({})
  const rememberedHere = locationToRemember({ route, path, search })
  if (rememberedHere !== null && moduleLocations[route.moduleId] !== rememberedHere) {
    setModuleLocations({ ...moduleLocations, [route.moduleId]: rememberedHere })
  }

  const openModule = useCallback(
    (moduleId) => {
      const entry = moduleEntryTarget({ moduleId, memory: moduleLocations })
      if (!entry) return
      // Already on the screen the module would open (the remembered one, or its entry): no new history entry.
      if (entry.to === path + search) return
      // Projetos is the only module whose screen reads the intention of arriving: 'entry' applies the scope saved on
      // this device, 'restore' puts back the screen it was left on and applies nothing. Nothing of it happens if the
      // person stays on a screen with unsaved work.
      runGuarded(() => {
        if (moduleId === 'projects') setArrival({ moduleId: 'projects', kind: entry.arrival, to: entry.to })
        endChatOpenTransition()
        navigateNow(entry.to)
      })
    },
    [runGuarded, navigateNow, moduleLocations, path, search],
  )

  // The selector of Projetos chose a scope: the screen is about to remount (its key is the scope), so the shell keeps
  // the intention and the focus moves to the selector there, not to the heading.
  const selectProjectsScope = useCallback(
    (value) => {
      const to = workspacePath(value)
      runGuarded(() => {
        skipLevelFocusRef.current = true
        setArrival({ moduleId: 'projects', kind: 'scope', to })
        endChatOpenTransition()
        navigateNow(to)
      })
    },
    [runGuarded, navigateNow],
  )

  // The screen used the intention. `redirectTo` is the saved scope to show instead of "Todos": the shell replaces the
  // entry (never pushes, so Back does not return to the redirect) and, when the app booted here, keeps the focus off
  // the heading. `invalid` means a restored screen no longer exists (its project was removed): the entry of the module
  // takes its place, with no error, and `replace` rewrites the memory of the module with that entry.
  const handleArrival = useCallback(
    (result) => {
      const current = arrivalRef.current
      setArrival(null)
      if (result?.invalid) {
        replace(moduleById(current?.moduleId ?? 'projects').path)
        return
      }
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

  // Inside Projetos, going between "Todos" and a project (or between two
  // projects) moves focus to the new heading too, and so does LEAVING a chat for one of them (the link that was clicked
  // unmounts with the chat and the focus would fall on the body). Not on the first load, not when entering a
  // chat (the chat looks after its own focus) and not on the push redirect to a chat ('chat' is a level of
  // its own: going from chat to chat changes nothing). The level never carries the query string.
  const projectsLevel = activeId === 'projects' && route
    ? (isChat ? 'chat' : isWorkspace ? `workspace:${route.workspaceKey}` : null)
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

  // Where the open chat came from, for the header's "‹" arrow: the last routed screen that is not a chat (path and
  // query; the filters, "Só quem espera você" and the folds live in ProjectsViewProvider, which outlives the screen, so
  // the list comes back as it was left). Every route that is not a chat writes it; the chat route only reads it. It lives
  // in the shell, not in the address: the chat's URL stays the same, and a reload or a link falls back to the workspace
  // of the chat. (React lets a component set its own state while rendering when the value is derived from what it just
  // read.)
  const { from: fromNow } = chatEntryOf({ route, path, search })
  const [chatFrom, setChatFrom] = useState(null)
  if (fromNow !== undefined && fromNow !== chatFrom) setChatFrom(fromNow)

  let Screen = SCREENS[activeModule.id]
  let screenProps
  let screenKey
  if (isChat) {
    Screen = ChatScreen
    screenProps = { sessionKey: route.sessionKey, backTo: chatFrom, replace: replaceChat }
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
    screenProps = { boardId: route.boardId, search, replace }
  } else if (route?.view === 'artifacts') {
    Screen = ArtifactsScreen
    screenKey = 'artifacts'
  } else if (route?.view === 'automations') {
    // No screenKey: the tabs and the editor are routes of one screen, which keeps its data between them.
    Screen = AutomationsScreen
    screenProps = { route, navigate, replace, search, registerLeaveGuard }
  } else if (activeId === 'home') {
    screenProps = { search, replace }
  } else if (activeId === 'settings') {
    screenProps = { search, navigate, theme, setTheme, themeUnsaved }
  }

  return (
    <IslandProvider value={setIslandReport}>
      <StatusAnnouncer>
      {/* What the person chose about the assistant on this device, and the way to its notices while it is off. */}
      <AssistantPrefsProvider>
      <NoticesProvider>
      <ScreenReportAnnouncer report={liveReport} />
      <ProjectsSessionsProvider navigate={navigate}>
        {/* The one list of what waits for the person (useAttention), for any screen. */}
        <AttentionProvider openKey={isChat ? route.sessionKey : null}>
          {/* The view state of Projetos, Board and Artefatos and the toasts outlive the screens: a trip to a chat or to another
              module and back finds each one as it was. */}
          <ProjectsViewProvider>
            <BoardViewProvider>
            <ArtifactsViewProvider>
            <ToastHost>
            {failedLanguage ? <LanguageBootNotice language={failedLanguage} /> : null}
            {/* The undo of a widget that left the Dashboard works from any screen. It reads nothing until that screen opens. */}
            <DashboardProvider>
              {pendingPushKey ? <PushLinkRedirect sessionKey={pendingPushKey} replace={replace} /> : null}
              {/* Above <main>: the open conversation's socket outlives the screen (CA38). Inert until a chat is opened. */}
              <ChatSessionHost activeKey={isChat ? route.sessionKey : null}>
                {/* The file viewer's state and toasts live here too: its tabs and open panel survive a trip to another screen. */}
                <ViewerShell activeSessionKey={isChat ? route.sessionKey : null}>
                  {/* Anchors the shell root to the visual viewport (soft keyboard) only on the chat route, <= 1279. */}
                  {isChat && narrowShell ? <ChatViewportShell /> : null}
                  <ShellRail
                    modules={MODULES}
                    activeId={activeId}
                    onSelect={openModule}
                    showNotices={!(isChat && phone)}
                  />
                  <div className="v3-main-column v3-shell__column">
                    <main className="v3-shell__screen">
                      {Screen ? <Screen key={screenKey} {...screenProps} /> : <ComingSoon key={activeModule.id} module={activeModule} />}
                    </main>
                  </div>
                </ViewerShell>
              </ChatSessionHost>
              {/* A sibling of the chat, so its keys never pass by the Escape of the conversation. It floats: no layout. */}
              <Assistant
                module={activeModule}
                report={liveReport}
                openKey={isChat ? route.sessionKey : null}
                location={path + search}
                navigate={navigate}
              />
            </DashboardProvider>
            </ToastHost>
            </ArtifactsViewProvider>
            </BoardViewProvider>
          </ProjectsViewProvider>
        </AttentionProvider>
      </ProjectsSessionsProvider>
      </NoticesProvider>
      </AssistantPrefsProvider>
      </StatusAnnouncer>
    </IslandProvider>
  )
}
