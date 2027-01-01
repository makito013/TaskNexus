import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, cleanup, act } from '@testing-library/react'
import { api } from '../../../services/api.js'
import { automationsApi } from '../../../services/automationsApi.js'
import { workspacesApi } from '../../../services/workspacesApi.js'
import { run } from '../modules/automations/automationsFixtures.js'
import { markRunSeen, writeSeenAt } from '../modules/automations/runsSeen.js'
import { useRuns } from '../modules/automations/useRuns.js'
import AttentionProvider from './AttentionProvider.jsx'
import { POLL_INTERVAL_MS } from './sessionsPoll.js'
import { INERT_ATTENTION, useAttention } from './useAttention.js'
import { INERT_SESSIONS, ProjectsSessionsContext } from './useProjectsSessions.js'

const KEY = 'acme/site::claude::a1'
const chat = (extra = {}) => ({
  session_key: KEY, project_ref: 'acme/site', agent_id: 'claude', display_name: 'Deploy', needs_attention: true,
  attention_kind: 'question', live_status: 'idle', pending_permissions: 0, updated_at: 100, ...extra,
})
const registry = (...projects) => ({
  workspaces: [{ id: 1, key: 'acme', name: 'Acme', projects: projects.map((key, at) => ({ id: at + 1, key, name: `Projeto ${key}`, folders: [] })) }],
})
const failed = run({ id: 'r1', status: 'failed', ended_at: 50, project_ref: 'acme/site' })

let sessions
let openKey
let hidden

const wrapper = ({ children }) => (
  <ProjectsSessionsContext.Provider value={sessions}>
    <AttentionProvider openKey={openKey}>{children}</AttentionProvider>
  </ProjectsSessionsContext.Provider>
)
const settle = () => act(() => vi.advanceTimersByTimeAsync(0))
const nextTick = () => act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS))
const update = (changes) => { sessions = { ...sessions, ...changes } }
const setHidden = (value) => act(async () => {
  hidden = value
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(0)
})
const mount = async () => {
  const rendered = renderHook(() => useAttention(), { wrapper })
  await settle()
  return rendered
}
const ids = (result) => result.current.items.map((item) => item.id)

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  sessions = { ...INERT_SESSIONS, chats: [chat()], loaded: true, liveAvailable: true, ptyAvailable: true }
  openKey = null
  hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'))
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude' }])
  vi.spyOn(api, 'fetchOpenQuestions').mockResolvedValue([])
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(registry('acme/site'))
  vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [failed], next_before: null })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
  window.localStorage.clear()
})

describe('AttentionProvider', () => {
  it('is inert without the provider', () => {
    const { result } = renderHook(() => useAttention())
    expect(result.current).toBe(INERT_ATTENTION)
    expect(automationsApi.fetchRuns).not.toHaveBeenCalled()
  })

  it('joins chats and runs, with the names of the agent and of the project', async () => {
    const { result } = await mount()
    expect(result.current.sources).toEqual({ chats: 'ready', terminals: 'ready', runs: 'ready', cards: 'ready' })
    expect(result.current.items).toEqual([
      expect.objectContaining({ id: `chat:${KEY}`, agentName: 'Claude', projectName: 'Projeto acme/site' }),
      expect.objectContaining({ id: 'run:r1', projectName: 'Projeto acme/site' }),
    ])
  })

  it.each([
    ['nothing read yet', { loaded: false, liveAvailable: false, ptyAvailable: false }, 'loading', 'loading'],
    ['failed chats', { liveAvailable: false }, 'failed', 'ready'],
    ['failed terminals', { ptyAvailable: false }, 'ready', 'failed'],
  ])('tells the status of the sources: %s', async (_label, changes, chats, terminals) => {
    update(changes)
    const { result } = await mount()
    expect(result.current.sources).toMatchObject({ chats, terminals })
  })

  it.each([
    ['running', true],
    ['queued', false],
    ['waiting_retry', false],
    ['succeeded', false],
  ])('tells whether an automation is running: %s', async (status, runsActive) => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run({ id: 'r2', status })], next_before: null })
    const { result } = await mount()
    expect(result.current.runsActive).toBe(runsActive)
  })

  it('keeps the chats when the runs fail', async () => {
    automationsApi.fetchRuns.mockRejectedValue(new Error('down'))
    const { result } = await mount()
    expect(ids(result)).toEqual([`chat:${KEY}`])
    expect(result.current.sources.runs).toBe('failed')
  })

  it('drops an error as soon as it is marked as seen', async () => {
    const { result } = await mount()
    act(() => writeSeenAt(50))
    expect(ids(result)).toEqual([`chat:${KEY}`])
  })

  it('drops a failure marked as seen, stale attention included, and keeps it out after a new mount', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [{ ...failed, attention_at: 60 }], next_before: null })
    const first = await mount()
    act(() => markRunSeen('r1', failed.ended_at))
    expect(ids(first.result)).toEqual([`chat:${KEY}`])
    first.unmount()
    const second = await mount()
    expect(ids(second.result)).toEqual([`chat:${KEY}`])
  })

  it.each([
    ['goes through', () => Promise.resolve({}), [`chat:${KEY}`]],
    ['fails', () => Promise.reject(new Error('down')), [`chat:${KEY}`, 'run:r1']],
  ])('after "Marcar como vista" that %s, lists what is left', async (_label, answer, expected) => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [{ ...failed, attention_at: 60 }], next_before: null })
    vi.spyOn(automationsApi, 'ackRun').mockImplementation(answer)
    const { result } = renderHook(() => ({ attention: useAttention(), runs: useRuns() }), { wrapper })
    await settle()
    await act(() => result.current.runs.ack('r1', failed.ended_at).catch(() => {}))
    expect(result.current.attention.items.map((item) => item.id)).toEqual(expected)
  })

  it('keeps the list and its order while chats that wait get newer events', async () => {
    const other = chat({ session_key: 'acme/site::claude::b2', updated_at: 200 })
    update({ chats: [chat(), other] })
    const { result, rerender } = await mount()
    const first = result.current
    update({ chats: [chat({ updated_at: 300 }), { ...other }] })
    rerender()
    await settle()
    expect(result.current).toBe(first)
  })

  it('hides the open conversation while the tab is visible, and keeps its moment', async () => {
    update({ chats: [chat(), chat({ session_key: 'acme/site::claude::b2', updated_at: 200 })] })
    const { result, rerender } = await mount()
    const order = ids(result)
    openKey = KEY
    rerender()
    expect(ids(result)).not.toContain(`chat:${KEY}`)
    expect(result.current.openType).toBe('request')
    await setHidden(true)
    expect(ids(result)).toEqual(order)
    await setHidden(false)
    expect(ids(result)).not.toContain(`chat:${KEY}`)
    update({ chats: [chat({ updated_at: 900 }), sessions.chats[1]] })
    openKey = null
    rerender()
    expect(ids(result)).toEqual(order)
    expect(result.current.items[0].since).toBe(100)
  })

  it('takes a new moment once the wait ended and came back', async () => {
    const { result, rerender } = await mount()
    update({ chats: [chat({ needs_attention: false })] })
    rerender()
    expect(ids(result)).toEqual(['run:r1'])
    update({ chats: [chat({ updated_at: 400 })] })
    rerender()
    expect(result.current.items[0].since).toBe(400)
  })

  it('tries the agents and the registry again until they answer', async () => {
    api.fetchAgents.mockRejectedValueOnce(new Error('down'))
    workspacesApi.fetchWorkspaces.mockRejectedValueOnce(new Error('down'))
    const { result } = await mount()
    expect(result.current.items[0]).toMatchObject({ agentName: 'claude', projectName: 'site' })
    await nextTick()
    expect(result.current.items[0]).toMatchObject({ agentName: 'Claude', projectName: 'Projeto acme/site' })
    await nextTick()
    expect(api.fetchAgents).toHaveBeenCalledTimes(2)
    expect(workspacesApi.fetchWorkspaces).toHaveBeenCalledTimes(2)
  })

  it('reads the registry once more for a project it does not know, and only once', async () => {
    update({ chats: [chat({ project_ref: 'acme/new' })] })
    workspacesApi.fetchWorkspaces.mockResolvedValueOnce(registry('acme/site'))
    workspacesApi.fetchWorkspaces.mockResolvedValue(registry('acme/site', 'acme/new'))
    const { result } = await mount()
    await settle()
    expect(result.current.items[0].projectName).toBe('Projeto acme/new')
    await nextTick()
    expect(workspacesApi.fetchWorkspaces).toHaveBeenCalledTimes(2)
  })

  it('does not ask again for a project that stays unknown', async () => {
    update({ chats: [chat({ project_ref: 'gone/project' })] })
    const { result, rerender } = await mount()
    update({ chats: [chat({ project_ref: 'gone/project', updated_at: 101 })] })
    rerender()
    await nextTick()
    expect(workspacesApi.fetchWorkspaces).toHaveBeenCalledTimes(2)
    expect(result.current.items[0].projectName).toBe('project')
  })
})

describe('AttentionProvider: lifecycle and cost', () => {
  it('does not redraw its consumers while the reads bring the same content', async () => {
    automationsApi.fetchRuns.mockImplementation(async () => ({ runs: [{ ...failed }], next_before: null }))
    let renders = 0
    const { result } = renderHook(() => { renders += 1; return useAttention() }, { wrapper })
    await settle()
    const before = renders
    await nextTick()
    await nextTick()
    expect(automationsApi.fetchRuns).toHaveBeenCalledTimes(3)
    expect(renders).toBe(before)
    expect(result.current.items).toHaveLength(2)
  })

  it('leaves no timer or listener behind after the unmount, even while every read is failing', async () => {
    api.fetchAgents.mockRejectedValue(new Error('down'))
    workspacesApi.fetchWorkspaces.mockRejectedValue(new Error('down'))
    automationsApi.fetchRuns.mockRejectedValue(new Error('down'))
    const spies = [window, document].map((target) => [vi.spyOn(target, 'addEventListener'), vi.spyOn(target, 'removeEventListener')])
    const { unmount } = await mount()
    await nextTick()
    unmount()
    expect(vi.getTimerCount()).toBe(0)
    for (const [added, removed] of spies) {
      for (const [type, listener] of added.mock.calls.filter(([type]) => ['storage', 'visibilitychange'].includes(type))) {
        expect(removed.mock.calls.some((call) => call[0] === type && call[1] === listener)).toBe(true)
      }
    }
  })

  it('does not retry the agents or the registry while the tab is hidden', async () => {
    api.fetchAgents.mockRejectedValueOnce(new Error('down'))
    workspacesApi.fetchWorkspaces.mockRejectedValueOnce(new Error('down'))
    const { result } = await mount()
    await setHidden(true)
    await nextTick()
    await nextTick()
    expect(api.fetchAgents).toHaveBeenCalledTimes(1)
    expect(workspacesApi.fetchWorkspaces).toHaveBeenCalledTimes(1)
    await setHidden(false)
    await nextTick()
    expect(result.current.items[0]).toMatchObject({ agentName: 'Claude', projectName: 'Projeto acme/site' })
  })
})

describe('AttentionProvider: cards with questions', () => {
  const waiting = {
    card_id: 7, parent_id: null, titulo: 'Fix login', projeto_id: 'acme/site', count: 2, last_question_id: 31, since: 10,
  }

  it('lists one request of the board per card, read again every cycle, without counting it on the rail', async () => {
    api.fetchOpenQuestions.mockResolvedValue([waiting])
    const { result } = await mount()
    expect(result.current.items).toContainEqual(expect.objectContaining({
      id: 'card:7', type: 'request', product: 'board', name: 'Fix login', projectName: 'Projeto acme/site',
      target: '/board?card=7', lastQuestionId: 31,
    }))
    expect(result.current.pending.requests).toEqual({ projects: 1, automations: 0 })
    api.fetchOpenQuestions.mockResolvedValue([])
    await nextTick()
    expect(ids(result)).not.toContain('card:7')
  })

  it.each([
    ['a failed request', () => api.fetchOpenQuestions.mockRejectedValue(new Error('down'))],
    ['an answer that is no list', () => api.fetchOpenQuestions.mockResolvedValue({ detail: 'x' })],
  ])('keeps the last cards after %s', async (_label, fail) => {
    api.fetchOpenQuestions.mockResolvedValue([waiting])
    const { result } = await mount()
    fail()
    await nextTick()
    expect(ids(result)).toContain('card:7')
    expect(result.current.sources.cards).toBe('failed')
  })
})
