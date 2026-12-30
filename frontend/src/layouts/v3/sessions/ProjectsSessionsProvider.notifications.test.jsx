import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { api } from '../../../services/api.js'
import { chatApi } from '../../../services/chatApi.js'
import { NOTIFICATION_SETTINGS_CHANGED_EVENT } from '../../../hooks/useNotificationSettings.js'
import { PUSH_SUBSCRIPTION_CHANGED_EVENT } from '../../../services/pushSubscription.js'
import ProjectsSessionsProvider from './ProjectsSessionsProvider.jsx'
import { useProjectsSessions } from './useProjectsSessions.js'
import { commitNotifiedEvents, resetNotifiedLedger } from '../../../utils/notifiedLedger.js'

const KEY = 'Pessoal/p::claude::k3x9q2'
const OTHER = 'Pessoal/p::claude::zz9988'

let latest
function Probe() {
  latest = useProjectsSessions()
  return null
}

let notifier
let navigate
let rows
const row = (key, extra = {}) => ({ session_key: key, needs_attention: false, push_notified: false, display_name: null, ...extra })
const pendingRows = (extra = {}) => [row(KEY, { needs_attention: true, attention_kind: 'finished', ...extra }), row(OTHER)]

const SETTINGS = { quiet_hours_enabled: false, quiet_hours_start: '22:00', quiet_hours_end: '07:00', server_utc_offset_minutes: 0 }
const WINDOW_NOON = { ...SETTINGS, quiet_hours_enabled: true, quiet_hours_start: '11:00', quiet_hours_end: '13:00' }

function mount() {
  render(
    <ProjectsSessionsProvider navigate={navigate} notifier={notifier}>
      <Probe />
    </ProjectsSessionsProvider>,
  )
}
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const pollOnce = () => act(async () => {
  await vi.advanceTimersByTimeAsync(7000)
  await vi.advanceTimersByTimeAsync(0)
})

beforeEach(() => {
  resetNotifiedLedger()
  vi.useFakeTimers()
  // 12:00 UTC: outside the 22:00-07:00 window
  vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 12, 0, 0)))
  navigate = vi.fn()
  notifier = { unlock: vi.fn(), playSound: vi.fn(), notify: vi.fn(), permission: 'granted' }
  rows = [row(KEY), row(OTHER)]
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockImplementation(() => Promise.resolve(rows))
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({ ...SETTINGS })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ProjectsSessionsProvider notifications (CA49)', () => {
  it('plays one sound and one notification per transition, never per poll', async () => {
    mount()
    await flush()
    expect(notifier.playSound).not.toHaveBeenCalled()

    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).toHaveBeenCalledTimes(1)
    expect(notifier.notify).toHaveBeenCalledTimes(1)
    expect(notifier.notify.mock.calls[0][0]).toMatchObject({ tag: KEY })

    await pollOnce()
    await pollOnce()
    expect(notifier.playSound).toHaveBeenCalledTimes(1)
    expect(notifier.notify).toHaveBeenCalledTimes(1)
  })

  it('a chat already pending when the page opens does not notify (no baseline)', async () => {
    rows = pendingRows()
    mount()
    await flush()
    await pollOnce()
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).not.toHaveBeenCalled()
  })

  it('a pending approval the server marked as a question notifies once', async () => {
    mount()
    await flush()
    rows = [row(KEY, { pending_permissions: 1, needs_attention: true, attention_kind: 'question' }), row(OTHER)]
    await pollOnce()
    expect(notifier.notify).toHaveBeenCalledTimes(1)
  })

  it('a pending approval the server did not mark (a sub-agent request) never notifies', async () => {
    mount()
    await flush()
    rows = [row(KEY, { pending_permissions: 1, live_status: 'awaiting_permission' }), row(OTHER)]
    await pollOnce()
    expect(notifier.notify).not.toHaveBeenCalled()
    expect(notifier.playSound).not.toHaveBeenCalled()
  })

  it('notifies again after the mark was cleared and came back', async () => {
    mount()
    await flush()
    rows = pendingRows()
    await pollOnce()
    rows = [row(KEY), row(OTHER)]
    await pollOnce()
    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).toHaveBeenCalledTimes(2)
  })

  it('a failed poll keeps the baseline: the next good poll does not notify again', async () => {
    mount()
    await flush()
    rows = pendingRows()
    await pollOnce()
    chatApi.listSessions.mockRejectedValueOnce(new Error('down'))
    await pollOnce()
    await pollOnce()
    expect(notifier.playSound).toHaveBeenCalledTimes(1)
    expect(notifier.notify).toHaveBeenCalledTimes(1)
  })

  it('stays silent inside the quiet-hours window and does not fire when it ends', async () => {
    api.fetchNotificationSettings.mockResolvedValue({ ...WINDOW_NOON })
    mount()
    await flush()
    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).not.toHaveBeenCalled()
    vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 14, 0, 0)))
    await pollOnce()
    expect(notifier.playSound).not.toHaveBeenCalled()
  })

  it('the settings-changed event updates the window without a new fetch', async () => {
    mount()
    await flush()
    act(() => {
      window.dispatchEvent(new CustomEvent(NOTIFICATION_SETTINGS_CHANGED_EVENT, { detail: { ...WINDOW_NOON } }))
    })
    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(api.fetchNotificationSettings).toHaveBeenCalledTimes(1)
  })

  it('push ledger: push_notified mutes the sound on a push-subscribed device and keeps the notification', async () => {
    mount()
    await flush()
    act(() => {
      window.dispatchEvent(new CustomEvent(PUSH_SUBSCRIPTION_CHANGED_EVENT, { detail: { active: true } }))
    })
    rows = pendingRows({ push_notified: true })
    await pollOnce()
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).toHaveBeenCalledTimes(1)
  })

  it('push ledger: a device WITHOUT a subscription still plays the sound', async () => {
    mount()
    await flush()
    rows = pendingRows({ push_notified: true })
    await pollOnce()
    expect(notifier.playSound).toHaveBeenCalledTimes(1)
  })

  it('the conversation in focus on a visible tab never notifies itself', async () => {
    mount()
    await flush()
    act(() => latest.setFocusedKey(KEY))
    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).not.toHaveBeenCalled()
  })

  it('a hidden tab does not count as looking at the conversation', async () => {
    mount()
    await flush()
    act(() => latest.setFocusedKey(KEY))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).toHaveBeenCalledTimes(1)
    expect(notifier.notify).toHaveBeenCalledTimes(1)
  })

  it('the poll keeps running on a hidden tab, so the sound and the notification still go out', async () => {
    mount()
    await flush()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).toHaveBeenCalledTimes(1)
    expect(notifier.notify).toHaveBeenCalledTimes(1)
  })

  it('clearAttention drops the local mark of that chat at once', async () => {
    mount()
    await flush()
    rows = pendingRows()
    await pollOnce()
    expect(latest.projectsLive.persisted[KEY].needs_attention).toBe(true)
    act(() => latest.clearAttention(KEY))
    expect(latest.projectsLive.persisted[KEY].needs_attention).toBe(false)
    expect(latest.projectsLive.persisted[OTHER].needs_attention).toBe(false)
  })
})

describe('ProjectsSessionsProvider notifications (card 95: kinds, switch, shared ledger)', () => {
  it('notifies a question, then the end of the same chat, with the kind text', async () => {
    mount()
    await flush()
    rows = pendingRows({ attention_kind: 'question' })
    await pollOnce()
    expect(notifier.notify.mock.calls[0][0].title).toMatch(/aguarda sua resposta/)
    rows = pendingRows({ attention_kind: 'finished' })
    await pollOnce()
    expect(notifier.notify).toHaveBeenCalledTimes(2)
    expect(notifier.notify.mock.calls[1][0].title).toMatch(/terminou/)
  })

  it('does nothing when notifications_enabled is false', async () => {
    api.fetchNotificationSettings.mockResolvedValue({ ...SETTINGS, notifications_enabled: false })
    mount()
    await flush()
    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).not.toHaveBeenCalled()
  })

  it('skips an event another poller (V2 / another tab) already recorded', async () => {
    mount()
    await flush()
    commitNotifiedEvents([`${KEY}|finished`], [KEY])
    rows = pendingRows()
    await pollOnce()
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).not.toHaveBeenCalled()
  })
})

describe('a click on the browser notification of the open tab (card 438)', () => {
  const HIDDEN = 'Pessoal/p::claude::hid111'
  const TERMINAL = 'Pessoal/p::codex::ab12cd'
  const pathOf = (key) => `/projects/chat/${encodeURIComponent(key)}`
  let shown

  beforeEach(() => {
    shown = { close: vi.fn() }
    notifier.notify.mockReturnValue(shown)
    vi.spyOn(window, 'focus').mockImplementation(() => {})
  })
  afterEach(() => window.history.replaceState({}, '', '/'))

  const notifyFor = async (key) => {
    mount()
    await flush()
    if (key === KEY) rows = pendingRows()
    else api.fetchPersistedSessions.mockResolvedValue({ [key]: { needs_attention: true, attention_kind: 'finished' } })
    await pollOnce()
    expect(notifier.notify.mock.calls.at(-1)[0].tag).toBe(key)
  }

  it('focuses the window, closes the notification and opens the chat without marking it as looked at', async () => {
    await notifyFor(KEY)
    expect(navigate).not.toHaveBeenCalled()
    act(() => shown.onclick())
    expect(window.focus).toHaveBeenCalledTimes(1)
    expect(shown.close).toHaveBeenCalledTimes(1)
    expect(navigate.mock.calls).toEqual([[pathOf(KEY)]])
    expect(latest.focusedKey).toBeNull()
  })

  it('opens a terminal session', async () => {
    await notifyFor(TERMINAL)
    act(() => shown.onclick())
    expect(navigate).toHaveBeenCalledWith(pathOf(TERMINAL))
  })

  it('opens a chat that became hidden after it was shown', async () => {
    vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
    await notifyFor(KEY)
    rows = [row(OTHER)]
    chatApi.listHiddenSessions.mockResolvedValue([row(KEY), row(HIDDEN)])
    await pollOnce()
    act(() => shown.onclick())
    expect(navigate).toHaveBeenCalledWith(pathOf(KEY))
  })

  it('goes to Projetos when the session is gone by the time of the click', async () => {
    await notifyFor(KEY)
    rows = [row(OTHER)]
    await pollOnce()
    act(() => shown.onclick())
    expect(navigate.mock.calls).toEqual([['/projects']])
  })

  it('only brings the window back when that chat is already on the screen', async () => {
    await notifyFor(KEY)
    window.history.replaceState({}, '', pathOf(KEY))
    act(() => shown.onclick())
    expect(window.focus).toHaveBeenCalledTimes(1)
    expect(shown.close).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('a notifier that shows nothing (null) breaks nothing', async () => {
    notifier.notify.mockReturnValue(null)
    await notifyFor(KEY)
    await pollOnce()
    expect(latest.liveAvailable).toBe(true)
  })
})
