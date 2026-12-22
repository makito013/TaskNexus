import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup } from '@testing-library/react'
import { api } from '../../../services/api.js'
import { chatApi } from '../../../services/chatApi.js'
import ProjectsSessionsProvider from './ProjectsSessionsProvider.jsx'
import { INERT_SESSIONS, useProjectsSessions } from './useProjectsSessions.js'
import { resetNotifiedLedger } from '../../../utils/notifiedLedger.js'
import { listSessions } from '../modules/projects/agentBoard.js'
import { buildRegistryIndex } from '../modules/projects/registryIndex.js'

let latest
function Probe() {
  latest = useProjectsSessions()
  return null
}

const VISIBLE = { session_key: 'p::claude::auto1', origin: 'automation', automation_run_id: 'run-1', needs_attention: true }
const MANUAL = { session_key: 'p::claude::man1', origin: 'new' }
const HIDDEN = { session_key: 'p::claude::hid1', origin: 'imported_from_pty', automation_run_id: 'run-2' }

const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(7000) })

async function mount() {
  render(
    <ProjectsSessionsProvider navigate={vi.fn()}>
      <Probe />
    </ProjectsSessionsProvider>,
  )
  await flush()
}

beforeEach(() => {
  resetNotifiedLedger()
  vi.useFakeTimers()
  vi.spyOn(chatApi, 'listLiveSessions').mockResolvedValue({})
  vi.spyOn(chatApi, 'listSessions').mockImplementation(async () => [{ ...VISIBLE }, { ...MANUAL }])
  vi.spyOn(chatApi, 'listHiddenSessions').mockImplementation(async () => [{ ...HIDDEN }])
  vi.spyOn(chatApi, 'health').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ProjectsSessionsProvider automation chats (card 413)', () => {
  it('exposes the hidden chats and the keys of every automation chat', async () => {
    await mount()
    expect(latest.hiddenChats).toEqual([HIDDEN])
    expect([...latest.hiddenKeys].sort()).toEqual([VISIBLE.session_key, HIDDEN.session_key])
  })

  it('filters nothing it hands out: chats and the notification rows keep the automation chat', async () => {
    await mount()
    expect(latest.chats.map((chat) => chat.session_key)).toContain(VISIBLE.session_key)
    expect(latest.projectsLive.persisted[VISIBLE.session_key].needs_attention).toBe(true)
  })

  it('keeps the same set while its content does not change', async () => {
    await mount()
    const first = latest.hiddenKeys
    await tick()
    expect(latest.hiddenKeys).toBe(first)
    chatApi.listHiddenSessions.mockResolvedValue([HIDDEN, { session_key: 'p::claude::hid2' }])
    await tick()
    expect(latest.hiddenKeys).not.toBe(first)
    expect(latest.hiddenKeys.has('p::claude::hid2')).toBe(true)
  })

  it('keeps the last good answer and stays available when the hidden list fails', async () => {
    await mount()
    chatApi.listHiddenSessions.mockRejectedValue(new Error('404'))
    await tick()
    expect(latest.hiddenChats).toEqual([HIDDEN])
    expect(latest.liveAvailable).toBe(true)
  })

  it('is empty with a server that has no such route', async () => {
    chatApi.listHiddenSessions.mockRejectedValue(new Error('404'))
    await mount()
    expect(latest.hiddenChats).toEqual([])
    expect(latest.liveAvailable).toBe(true)
  })

  it('is empty without a provider', () => {
    expect(INERT_SESSIONS.hiddenChats).toEqual([])
    expect(INERT_SESSIONS.hiddenKeys.size).toBe(0)
  })
})

describe('ProjectsSessionsProvider numbering of the unnamed chats (card 413)', () => {
  const unnamed = (suffix, created_at, extra = {}) => ({ session_key: `p::claude::${suffix}`, origin: 'new', created_at, ...extra })
  const first = unnamed('m1', 1)
  const automation = unnamed('au', 2, { origin: 'automation', automation_run_id: 'run-3' })
  const third = unnamed('m3', 3)
  const labels = () => listSessions({
    registry: buildRegistryIndex({ seeded: null, workspaces: [] }),
    agents: [{ id: 'claude', nome: 'Claude' }],
    ...latest.projectsLive,
    hiddenKeys: latest.hiddenKeys,
  }).map((row) => row.label)

  it('keeps the gap when the automation chat leaves the list at the end of its run', async () => {
    chatApi.listSessions.mockResolvedValue([first, automation, third])
    chatApi.listHiddenSessions.mockResolvedValue([])
    await mount()
    expect(labels()).toEqual(['Claude', 'Claude 3'])

    chatApi.listSessions.mockResolvedValue([first, third])
    chatApi.listHiddenSessions.mockResolvedValue([automation])
    await tick()
    expect(labels()).toEqual(['Claude', 'Claude 3'])
  })

  it('never notifies for a hidden chat', async () => {
    const notifier = { playSound: vi.fn(), notify: vi.fn() }
    chatApi.listSessions.mockResolvedValue([first])
    chatApi.listHiddenSessions.mockResolvedValue([automation])
    render(
      <ProjectsSessionsProvider navigate={vi.fn()} notifier={notifier}>
        <Probe />
      </ProjectsSessionsProvider>,
    )
    await flush()
    chatApi.listHiddenSessions.mockResolvedValue([{ ...automation, needs_attention: true, attention_kind: 'question' }])
    await tick()
    expect(notifier.playSound).not.toHaveBeenCalled()
    expect(notifier.notify).not.toHaveBeenCalled()
  })
})
