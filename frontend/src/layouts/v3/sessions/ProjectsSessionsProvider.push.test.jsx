// What the service worker and the push subscription change in the sessions provider. The browser objects are stubs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { api } from '../../../services/api.js'
import { chatApi } from '../../../services/chatApi.js'
import { resetNotifiedLedger } from '../../../utils/notifiedLedger.js'
import ProjectsSessionsProvider from './ProjectsSessionsProvider.jsx'

const KEY = 'Pessoal/p::claude::k3x9q2'
const OTHER = 'Pessoal/p::claude::zz9988'
const TERMINAL = 'Pessoal/p::codex::ab12cd'
const pathOf = (key) => `/projects/chat/${encodeURIComponent(key)}`
const row = (key, extra = {}) => ({ session_key: key, needs_attention: false, push_notified: false, display_name: null, ...extra })

let rows
let navigate
let notifier
let container

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const pollOnce = () => act(async () => {
  await vi.advanceTimersByTimeAsync(7000)
  await vi.advanceTimersByTimeAsync(0)
})
const mount = () => render(<ProjectsSessionsProvider navigate={navigate} notifier={notifier} />)

// The message of public/sw.js; returns the port the page answers on.
const clickPush = (key, { expiresIn = 3000 } = {}) => {
  const port = { postMessage: vi.fn() }
  act(() => {
    container.dispatchEvent(Object.assign(new Event('message'), {
      data: { type: 'open-session', session_key: key, expires_at: Date.now() + expiresIn }, ports: [port],
    }))
  })
  return port
}

beforeEach(() => {
  resetNotifiedLedger()
  vi.useFakeTimers()
  vi.setSystemTime(new Date(Date.UTC(2026, 0, 1, 12, 0, 0)))
  container = new EventTarget()
  Object.defineProperty(navigator, 'serviceWorker', { value: container, configurable: true })
  navigate = vi.fn()
  notifier = { unlock: vi.fn(), playSound: vi.fn(), notify: vi.fn(), permission: 'granted' }
  rows = [row(KEY)]
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockImplementation(async () => rows)
  vi.spyOn(chatApi, 'listHiddenSessions').mockResolvedValue([])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  delete navigator.serviceWorker
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.history.replaceState({}, '', '/')
})

describe('a click on a push notification, handed over by the service worker', () => {
  const reads = () => chatApi.listSessions.mock.calls.length

  it('answers at once and opens a listed chat with no new read', async () => {
    mount()
    await flush()
    const port = clickPush(KEY)
    expect(port.postMessage).toHaveBeenCalledTimes(1)
    await flush()
    expect(navigate.mock.calls).toEqual([[pathOf(KEY)]])
    expect(reads()).toBe(1)
  })

  it('opens a terminal session', async () => {
    api.fetchPersistedSessions.mockResolvedValue({ [TERMINAL]: {} })
    mount()
    await flush()
    clickPush(TERMINAL)
    await flush()
    expect(navigate.mock.calls).toEqual([[pathOf(TERMINAL)]])
  })

  it('does not navigate when that chat is already on the screen', async () => {
    window.history.replaceState({}, '', pathOf(KEY))
    mount()
    await flush()
    clickPush(KEY)
    await flush()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('answers before the first read and opens the chat after it', async () => {
    let answer
    chatApi.listSessions.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    mount()
    await flush()
    const port = clickPush(KEY)
    await flush()
    expect(port.postMessage).toHaveBeenCalledTimes(1)
    expect(navigate).not.toHaveBeenCalled()
    answer(rows)
    await flush()
    await flush()
    expect(navigate.mock.calls).toEqual([[pathOf(KEY)]])
  })

  it('reads the lists again for a chat it does not know yet', async () => {
    mount()
    await flush()
    rows = [row(KEY), row(OTHER)]
    clickPush(OTHER)
    await flush()
    await flush()
    expect(navigate.mock.calls).toEqual([[pathOf(OTHER)]])
    expect(reads()).toBe(2)
  })

  it('a read already in flight at the click does not decide that the chat is gone', async () => {
    mount()
    await flush()
    let answer
    chatApi.listSessions.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve }))
    await act(async () => { await vi.advanceTimersByTimeAsync(7000) })
    clickPush(OTHER)
    rows = [row(OTHER)]
    answer([row(KEY)])
    for (let step = 0; step < 4; step += 1) await flush()
    expect(navigate.mock.calls).toEqual([[pathOf(OTHER)]])
  })

  it('opens Projetos after two good reads without the chat', async () => {
    mount()
    await flush()
    clickPush(OTHER)
    for (let step = 0; step < 4; step += 1) await flush()
    expect(navigate.mock.calls).toEqual([['/projects']])
    expect(reads()).toBe(3)
  })

  it('failed reads decide nothing and do not speed up the poll', async () => {
    mount()
    await flush()
    chatApi.listSessions.mockRejectedValue(new Error('down'))
    clickPush(OTHER)
    for (let step = 0; step < 4; step += 1) await flush()
    expect(reads()).toBe(2)
    await pollOnce()
    expect(reads()).toBe(3)
    expect(navigate).not.toHaveBeenCalled()
    chatApi.listSessions.mockImplementation(async () => [row(OTHER)])
    await pollOnce()
    await flush()
    expect(navigate.mock.calls).toEqual([[pathOf(OTHER)]])
  })

  it('ignores a message that arrives after its deadline', async () => {
    mount()
    await flush()
    const port = clickPush(KEY, { expiresIn: 0 })
    await flush()
    expect(port.postMessage).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('the last of two clicks wins', async () => {
    rows = [row(KEY), row(OTHER)]
    mount()
    await flush()
    clickPush(KEY)
    clickPush(OTHER)
    await flush()
    expect(navigate.mock.calls).toEqual([[pathOf(OTHER)]])
  })
})
