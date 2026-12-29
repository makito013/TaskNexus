import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import { BACKOFF_MS } from '../../../../services/chatSocket.js'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

installDialogElementStub()

const KEY = 'Pessoal/tn-sandbox::claude::m0d3l1'
const f = frames(KEY)
const META = {
  session_key: KEY,
  project_ref: 'Pessoal/tn-sandbox',
  agent_id: 'claude',
  display_name: 'Chat novo',
  engine: 'chat',
  origin: 'v3',
  status: 'idle',
  live_status: 'idle',
  pending_permissions: 0,
  needs_attention: false,
  model: null,
  permission_mode: 'default',
  last_error: null,
  updated_at: Date.now() / 1000,
}

beforeEach(() => {
  resetSockets()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(chatApi, 'fetchModels').mockResolvedValue([{ value: 'haiku', display_name: 'Haiku', enabled: true }])
  vi.spyOn(chatApi, 'openSession').mockResolvedValue({ status: 'idle' })
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function renderScreen(meta = META) {
  const value = {
    ...INERT_SESSIONS,
    chats: [meta],
    graceKeys: [],
    loaded: true,
    liveAvailable: true,
    goTo: vi.fn(),
    openChat: vi.fn(),
    registerCreated: vi.fn(),
    refresh: vi.fn(),
    setFocusedKey: vi.fn(),
  }
  render(
    <IslandProvider value={() => {}}>
      <ProjectsSessionsContext.Provider value={value}>
        <ChatSessionHost activeKey={KEY}>
          <ChatScreen sessionKey={KEY} />
        </ChatSessionHost>
      </ProjectsSessionsContext.Provider>
    </IslandProvider>,
  )
  await act(async () => {})
}

const play = (...events) => act(() => events.forEach((event) => lastSocket().receive(event)))
const finishReplay = () => play(f('replay.complete', null, { last_seq: 0 }))
async function ready(meta) {
  await renderScreen(meta)
  act(() => lastSocket().open())
  finishReplay()
}
const chip = () => screen.queryByRole('button', { name: /^Modelo atual:/ })
const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Mais ações do chat' }))
const menuItem = () => screen.queryByRole('menuitem', { name: 'Trocar modelo…' })
const openCard = async () => {
  fireEvent.click(chip())
  await act(async () => {})
}
const pickHaiku = () => fireEvent.click(screen.getByRole('radio', { name: /Haiku/ }))
const modelFrames = () => lastSocket().sent.filter((frame) => frame.type === 'set_model')
const composerBlocked = () => screen.getByRole('combobox', { name: 'Mensagem para o agente' }).getAttribute('aria-disabled') === 'true'
const spawnFailed = () => play(f('status', 5, { code: 'spawn_failed', detail: 'boom' }))
const retry = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
  await act(async () => {})
}

describe('ChatScreen: the model picker before the first message', () => {
  it('a chat with no model shows "Padrão do agente" on the chip and offers "Trocar modelo…" after the replay', async () => {
    await renderScreen()
    act(() => lastSocket().open())
    expect(chip()).toBeNull()

    finishReplay()

    expect(chip().getAttribute('aria-label')).toBe('Modelo atual: Padrão do agente. Trocar modelo')
    expect(chip().textContent).toBe('Padrão do agente')
    expect(chip().getAttribute('title')).toBe('Padrão do agente')
    openMenu()
    expect(menuItem()).toBeTruthy()
  })

  it('a known model is offered without waiting for the replay', async () => {
    await renderScreen({ ...META, model: 'haiku' })
    expect(chip().textContent).toBe('haiku')
  })

  it('sends the switch from the card', async () => {
    await ready()
    await openCard()
    pickHaiku()
    expect(modelFrames()).toHaveLength(1)
    expect(modelFrames()[0]).toMatchObject({ model: 'haiku' })
  })

  it('refuses the switch on the spot with no open connection, and never sends it later', async () => {
    await ready()
    await openCard()
    vi.useFakeTimers()
    act(() => lastSocket().drop())
    pickHaiku()

    expect(screen.getByText(/Não foi possível trocar o modelo/)).toBeTruthy()
    act(() => vi.advanceTimersByTime(BACKOFF_MS[0]))
    expect(FakeWebSocket.instances).toHaveLength(2)
    act(() => lastSocket().open())
    expect(modelFrames()).toHaveLength(0)
  })

  it('after a failed start the model can be switched and "Tentar de novo" frees the message field', async () => {
    await ready()
    spawnFailed()
    expect(composerBlocked()).toBe(true)
    expect(chip().getAttribute('aria-disabled')).toBeNull()
    await openCard()
    pickHaiku()
    expect(modelFrames()).toHaveLength(1)
    play(f('model.changed', 6, { model: 'haiku' }))

    await retry()

    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    expect(composerBlocked()).toBe(false)
  })

  it('reconnects after a later drop once a failed start was reopened', async () => {
    await ready()
    spawnFailed()
    await retry()
    vi.useFakeTimers()

    act(() => lastSocket().drop())
    act(() => vi.advanceTimersByTime(BACKOFF_MS[0]))

    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('keeps the failure banner when the reopen does not answer idle', async () => {
    chatApi.openSession.mockResolvedValue({ status: 'failed' })
    await ready()
    spawnFailed()

    await retry()

    expect(screen.getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    expect(composerBlocked()).toBe(true)
  })

  it('blocks the switch when the engine is unavailable', async () => {
    await ready()
    play(f('status', 5, { code: 'engine_unavailable' }))
    expect(chip().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(chip())
    expect(screen.queryByRole('group', { name: 'Modelo desta conversa' })).toBeNull()
  })
})
