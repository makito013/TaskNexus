import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../../services/api.js'
import { chatApi } from '../../../services/chatApi.js'
import { createBrowserNotifier, installUnlockOnFirstGesture } from '../../../services/notifier.js'
import {
  PUSH_SUBSCRIPTION_CHANGED_EVENT,
  getCurrentRegistration,
  onOpenSessionMessage,
  reconcilePushSubscription,
  showWorkerNotification,
} from '../../../services/pushSubscription.js'
import { areNotificationsEnabled } from '../../../utils/sessionNotifications.js'
import { commitNotifiedEvents, readNotifiedEvents } from '../../../utils/notifiedLedger.js'
import { mergeAttentionRows, planChatNotifications } from '../../../utils/chatNotifications.js'
import { PROJECTS_HOME_PATH } from '../modules.js'
import { NOTIFICATION_SETTINGS_CHANGED_EVENT } from '../../../hooks/useNotificationSettings.js'
import { automationChatKeys, withHiddenChats } from './automationChats.js'
import { chatPath } from './chatPath.js'
import { EMPTY_PROJECTS_LIVE, ProjectsSessionsContext } from './useProjectsSessions.js'
import { CREATED_GRACE_MS, createSessionsPoll } from './sessionsPoll.js'

const NO_PTY_SESSIONS = Object.freeze({})
// Good reads of the lists without the chat of a clicked notification before it counts as gone.
const READS_BEFORE_GONE = 2
// The server refused this device (too many devices, or a push service it does not accept): no push reaches it.
const PUSH_REFUSED_STATUSES = [429, 422]

export { chatPath }

// The chats as the Projects screen reads sessions (the V2 shape), chat keys only. A chat with an
// approval pending is "needs attention" even before the server marks it: `persisted` is where the
// board reads that from. `awaiting_permission` is `idle` + needs_attention, like a PTY waiting.
// No chat at all: the shared empty constant (same reference).
export function buildProjectsLive(chats, liveByKey) {
  if (!Array.isArray(chats) || chats.length === 0) return EMPTY_PROJECTS_LIVE
  const active = {}
  const persisted = {}
  for (const chat of chats) {
    const key = chat?.session_key
    if (!key) continue
    const awaiting = chat.live_status === 'awaiting_permission'
    const needsAttention = Boolean(chat.needs_attention) || awaiting || (chat.pending_permissions ?? 0) > 0
    persisted[key] = {
      display_name: chat.display_name ?? null,
      needs_attention: needsAttention,
      push_notified: Boolean(chat.push_notified),
      // Only the server's kind notifies (card 95): a sub-agent's permission also shows as `awaiting_permission`,
      // but never blocks the main agent, so the kind is never synthesized here.
      attention_kind: chat.attention_kind ?? null,
    }
    if (chat.live_status) {
      active[key] = {
        status: chat.live_status === 'running' ? 'running' : 'idle',
        connected: Boolean(liveByKey?.[key]?.connected),
        needs_attention: needsAttention,
        display_name: chat.display_name ?? null,
      }
    }
  }
  return { active, persisted }
}

// Shared view of the sessions for the whole v3 shell: the chat list, the live state of every
// session, the terminal sessions (`ptyPersisted`) and the health of the chat engine. It polls every
// 7 s, also while the tab is hidden (as the V2: the sound and the browser notification depend on it),
// and never opens a WebSocket (the socket of the open conversation belongs to the chat screen, so
// switching modules and coming back keeps the same socket). Its only writes are the browser
// notification/sound and the re-registration of this device's push subscription (as the V2).
//
// Every failure is swallowed into `liveAvailable = false`: the shell must keep working when the
// chat backend is missing or old. The last known values stay on screen while a tick fails.
//
// It also owns the sound and the browser notification for the sessions that start needing the user
// (the same rules as the V2 poll, utils/chatNotifications.js; chats AND terminal sessions): one per
// TRANSITION, never per poll.
//
// `navigate` comes from the shell (useRoute's pushState does not notify other instances).
// `notifier` is injectable for tests only (a stub in place of Notification/AudioContext).
export default function ProjectsSessionsProvider({ navigate, notifier = null, children }) {
  const [chats, setChats] = useState([])
  // Card 413: the chats `listSessions` leaves out. The last good answer stays while a tick fails.
  const [hiddenChats, setHiddenChats] = useState([])
  const [liveByKey, setLiveByKey] = useState({})
  const [health, setHealth] = useState(null)
  const [liveAvailable, setLiveAvailable] = useState(false)
  // Sessions of the terminal (GET /api/sessions/persisted, V2 shape). The last good answer stays while a
  // tick fails; `null` until the first one, and the notification channel waits for it (no baseline
  // without it, or a key pending all along would read as a transition later).
  const [ptyPersisted, setPtyPersisted] = useState(null)
  // Whether the LAST read of the terminal sessions worked (`ptyPersisted` keeps the last good one).
  const [ptyAvailable, setPtyAvailable] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // The last read that ended: { id, good }. `good` = both chat lists answered.
  const [lastRead, setLastRead] = useState(null)
  // The chat of a clicked push notification, until it is opened: { key, afterRead, misses }. Only a read numbered
  // after `afterRead` can say that the chat is gone.
  const [pendingOpen, setPendingOpen] = useState(null)
  const [focusedKey, setFocusedKey] = useState(null)
  const [graceKeys, setGraceKeys] = useState([])
  const mountedRef = useRef(true)
  const pollRef = useRef(null)
  const startedReadsRef = useRef(0)
  const graceTimersRef = useRef(new Map())

  // Everything the notification decision reads lives in refs: it runs inside an effect of the poll
  // result and must not restart anything when one of them changes.
  const notificationSettingsRef = useRef(null) // null = not loaded: no quiet-hours window (fail-open)
  const hasPushSubscriptionRef = useRef(false) // fail-open: false keeps the sound playing
  const notifierRef = useRef(null)
  if (notifierRef.current === null) {
    notifierRef.current = notifier || createBrowserNotifier({
      // On a device with push the notification of the tab and the push replace each other.
      showPersistent: (content) => (hasPushSubscriptionRef.current ? showWorkerNotification(content) : null),
    })
  }
  const baselinedRef = useRef(false) // false = no baseline yet: the first tick only records (the shared ledger holds the "already notified" events)
  const focusedKeyRef = useRef(null)
  focusedKeyRef.current = focusedKey

  // Audio and notification permission both need a user gesture.
  useEffect(() => installUnlockOnFirstGesture(notifierRef.current), [])

  useEffect(() => {
    let cancelled = false
    api.fetchNotificationSettings()
      .then((data) => {
        if (cancelled) return
        notificationSettingsRef.current = data
        notifierRef.current.setEnabled?.(areNotificationsEnabled(data))
      })
      .catch(() => { /* no window: a network failure never mutes the sound */ })
    const onSettings = (event) => {
      if (event.detail) {
        notificationSettingsRef.current = event.detail
        notifierRef.current.setEnabled?.(areNotificationsEnabled(event.detail))
      }
    }
    window.addEventListener(NOTIFICATION_SETTINGS_CHANGED_EVENT, onSettings)
    return () => {
      cancelled = true
      window.removeEventListener(NOTIFICATION_SETTINGS_CHANGED_EVENT, onSettings)
    }
  }, [])

  // Whether THIS device receives Web Push (the ledger only suppresses the sound on such a device).
  useEffect(() => {
    let superseded = false // unmounted, or the person turned push on or off while this was still checking
    let refused = false
    const registerSubscription = async (subscription) => {
      if (superseded) return
      try {
        await api.registerPushSubscription(subscription)
      } catch (error) {
        refused = PUSH_REFUSED_STATUSES.includes(error?.status)
        throw error
      }
    }
    reconcilePushSubscription({ registerSubscription, getRegistration: getCurrentRegistration })
      .then((active) => { if (!superseded) hasPushSubscriptionRef.current = active && !refused })
      .catch(() => { /* stays false: the sound keeps playing */ })
    const onPush = (event) => {
      superseded = true
      hasPushSubscriptionRef.current = Boolean(event.detail?.active)
    }
    window.addEventListener(PUSH_SUBSCRIPTION_CHANGED_EVENT, onPush)
    return () => {
      superseded = true
      window.removeEventListener(PUSH_SUBSCRIPTION_CHANGED_EVENT, onPush)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const graceTimers = graceTimersRef.current
    const poll = createSessionsPoll({
      run: async ({ withHealth }) => {
        startedReadsRef.current += 1
        const id = startedReadsRef.current
        const [live, list, hidden, terminal, healthResult] = await Promise.allSettled([
          chatApi.listLiveSessions(),
          chatApi.listSessions(),
          chatApi.listHiddenSessions(),
          api.fetchPersistedSessions(),
          withHealth ? chatApi.health() : Promise.resolve(undefined),
        ])
        if (!mountedRef.current) return
        if (live.status === 'fulfilled') setLiveByKey(live.value ?? {})
        if (list.status === 'fulfilled') setChats(Array.isArray(list.value) ? list.value : [])
        // Not part of `liveAvailable`: an older server has no such route.
        if (hidden.status === 'fulfilled' && Array.isArray(hidden.value)) setHiddenChats(hidden.value)
        const terminalRead = terminal.status === 'fulfilled' && Boolean(terminal.value) && typeof terminal.value === 'object'
        if (terminalRead) setPtyPersisted(terminal.value)
        setPtyAvailable(terminalRead)
        if (healthResult.status === 'fulfilled' && healthResult.value !== undefined) {
          setHealth(healthResult.value)
        }
        const good = live.status === 'fulfilled' && list.status === 'fulfilled'
        setLiveAvailable(good)
        setLastRead({ id, good })
        setLoaded(true)
      },
    })
    pollRef.current = poll
    poll.start()
    return () => {
      mountedRef.current = false
      poll.stop()
      pollRef.current = null
      for (const timer of graceTimers.values()) clearTimeout(timer)
      graceTimers.clear()
    }
  }, [])

  // Resolves when the read it asked for, or the one already in flight, is over.
  const refresh = useCallback(() => pollRef.current?.trigger() ?? Promise.resolve(), [])

  const openChat = useCallback(
    (sessionKey) => {
      if (!sessionKey) return
      setFocusedKey(sessionKey)
      navigate(chatPath(sessionKey))
    },
    [navigate],
  )

  // A chat just created by this client may not be in the next poll yet: it counts as "in grace"
  // for 15 s, so the screen shows "starting" instead of "not found".
  const registerCreated = useCallback((sessionKey) => {
    if (!sessionKey || !mountedRef.current) return
    const timers = graceTimersRef.current
    clearTimeout(timers.get(sessionKey))
    setGraceKeys((keys) => (keys.includes(sessionKey) ? keys : [...keys, sessionKey]))
    timers.set(
      sessionKey,
      setTimeout(() => {
        timers.delete(sessionKey)
        if (mountedRef.current) setGraceKeys((keys) => keys.filter((key) => key !== sessionKey))
      }, CREATED_GRACE_MS),
    )
    pollRef.current?.trigger()
  }, [])

  // The hidden chats are in `projectsLive` only so the numbering counts them: every list drops them by `hiddenKeys`.
  const projectsLive = useMemo(
    () => buildProjectsLive(withHiddenChats(chats, hiddenChats), liveByKey),
    [chats, hiddenChats, liveByKey],
  )
  // What the notification channel reads: the listed chats only.
  const listedLive = useMemo(() => buildProjectsLive(chats, liveByKey), [chats, liveByKey])

  // The same Set while its content does not change, so the lists are not rebuilt on every tick.
  const hiddenSignature = JSON.stringify([...automationChatKeys(chats, hiddenChats)].sort())
  const hiddenKeys = useMemo(() => new Set(JSON.parse(hiddenSignature)), [hiddenSignature])

  // What the notification channel watches: chats + terminal sessions.
  const attentionRows = useMemo(
    () => (ptyPersisted === null ? null : mergeAttentionRows(listedLive.persisted, ptyPersisted)),
    [listedLive, ptyPersisted],
  )

  // The conversation was acked (over its socket, or by REST in the terminal view): drop the mark now
  // instead of waiting for the poll.
  const clearAttention = useCallback((sessionKey) => {
    if (!sessionKey) return
    setChats((current) =>
      current.some((chat) => chat?.session_key === sessionKey && chat.needs_attention)
        ? current.map((chat) => (chat?.session_key === sessionKey ? { ...chat, needs_attention: false } : chat))
        : current,
    )
    setPtyPersisted((current) =>
      current?.[sessionKey]?.needs_attention ? { ...current, [sessionKey]: { ...current[sessionKey], needs_attention: false } } : current,
    )
  }, [])

  const isKnown = (key) =>
    [...chats, ...hiddenChats].some((chat) => chat?.session_key === key) || Boolean(ptyPersisted?.[key])

  // A click on a browser notification, maybe long after it was shown: what it opens is decided then. It navigates without
  // `openChat`, which marks the chat as looked at before the "Sair sem salvar?" of an editor is answered.
  const openNotifiedRef = useRef(null)
  openNotifiedRef.current = (key) => {
    const target = isKnown(key) ? chatPath(key) : PROJECTS_HOME_PATH
    // The chat may be the one on the screen (it ended while the tab was hidden).
    if (window.location.pathname !== target) navigate(target)
  }

  // A click on a push notification, handed over by the service worker so that the page is not reloaded.
  useEffect(
    () => onOpenSessionMessage((key) => {
      setPendingOpen({ key, afterRead: startedReadsRef.current, misses: 0 })
    }),
    [],
  )

  // The push may be about a chat the lists do not have yet, so an unknown key asks for new reads before it opens
  // Projetos. A failed read says nothing: the next one of the poll decides.
  const pendingKnown = pendingOpen !== null && isKnown(pendingOpen.key)
  useEffect(() => {
    if (pendingOpen === null || !loaded) return undefined
    const { key, afterRead, misses } = pendingOpen
    if (pendingKnown || misses >= READS_BEFORE_GONE) {
      // Not from inside the effect: leaving Projetos for a chat calls flushSync (chatOpenTransition.js).
      const timer = setTimeout(() => {
        setPendingOpen(null)
        openNotifiedRef.current(key)
      }, 0)
      return () => clearTimeout(timer)
    }
    if (lastRead.id <= afterRead) void refresh()
    else if (lastRead.good && ptyPersisted !== null) setPendingOpen({ key, afterRead: lastRead.id, misses: misses + 1 })
    return undefined
  }, [pendingOpen, pendingKnown, loaded, lastRead, ptyPersisted, refresh])

  // Channel A: runs only while the poll works (`liveAvailable` and the terminal sessions known; a
  // failed tick keeps the last rows and must not reset the baseline). A conversation the user is
  // looking at (open, tab visible) never notifies itself; a hidden tab counts as "not looking", but
  // the mark the open conversation already carried stays recorded (`heldKey`): hiding the tab or
  // leaving the conversation never notifies a mark the user had in front of them.
  useEffect(() => {
    if (!liveAvailable || attentionRows === null) return
    const lookingAt = document.visibilityState === 'hidden' ? null : focusedKeyRef.current
    const { playSound, notifications, nextNotifiedKeys } = planChatNotifications({
      persisted: attentionRows,
      notifiedKeys: baselinedRef.current ? readNotifiedEvents() : null,
      focusedKey: lookingAt,
      heldKey: focusedKeyRef.current,
      settings: notificationSettingsRef.current,
      hasPushSubscription: hasPushSubscriptionRef.current,
    })
    baselinedRef.current = true
    commitNotifiedEvents(nextNotifiedKeys, Object.keys(attentionRows))
    if (playSound) notifierRef.current.playSound()
    for (const content of notifications) {
      const onClick = (shown) => {
        window.focus()
        shown.close()
        openNotifiedRef.current(content.tag)
      }
      const shown = notifierRef.current.notify(content, { onClick })
      if (shown) shown.onclick = () => onClick(shown)
    }
  }, [liveAvailable, attentionRows])

  const value = useMemo(
    () => ({
      chats,
      hiddenChats,
      hiddenKeys,
      liveByKey,
      projectsLive,
      ptyPersisted: ptyPersisted ?? NO_PTY_SESSIONS,
      ptyAvailable,
      health,
      liveAvailable,
      loaded,
      graceKeys,
      focusedKey,
      setFocusedKey,
      openChat,
      goTo: navigate,
      registerCreated,
      refresh,
      clearAttention,
    }),
    [chats, hiddenChats, hiddenKeys, liveByKey, projectsLive, ptyPersisted, ptyAvailable, health, liveAvailable, loaded, graceKeys, focusedKey, openChat, navigate, registerCreated, refresh, clearAttention],
  )

  return <ProjectsSessionsContext.Provider value={value}>{children}</ProjectsSessionsContext.Provider>
}
