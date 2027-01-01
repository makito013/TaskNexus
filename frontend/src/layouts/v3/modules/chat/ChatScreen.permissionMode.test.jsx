import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ChatScreen, { MODE_CHANGE_TIMEOUT_MS } from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

installDialogElementStub()

const KEY = 'Pessoal/tn-sandbox::claude::k3x9q2'
const f = frames(KEY)
const META = {
  session_key: KEY,
  project_ref: 'Pessoal/tn-sandbox',
  agent_id: 'claude',
  display_name: 'Revisar o deploy',
  engine: 'chat',
  origin: 'v3',
  status: 'idle',
  live_status: 'idle',
  pending_permissions: 0,
  needs_attention: false,
  model: 'haiku',
  permission_mode: 'default',
  last_error: null,
  updated_at: Date.now() / 1000,
}

beforeEach(() => {
  resetSockets()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(chatApi, 'decidePermission').mockResolvedValue({})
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
async function ready(meta) {
  await renderScreen(meta)
  act(() => lastSocket().open())
  play(f('replay.complete', null, { last_seq: 0 }))
}
let seq = 500
const nextSeq = () => {
  seq += 1
  return seq
}
const modeButton = () => screen.getByRole('button', { name: /^Modo de permissão:/ })
const chooseMode = (name) => {
  fireEvent.click(modeButton())
  fireEvent.click(screen.getByRole('menuitemradio', { name }))
}
const modeFrames = () => lastSocket().sent.filter((frame) => frame.type === 'set_permission_mode')
const failureText = 'Não foi possível trocar o modo de permissão. Tente de novo.'

describe('ChatScreen: the permission mode control', () => {
  it('sits in the controls zone of the header and shows the mode of the conversation, in place of the plain chip', async () => {
    await ready({ ...META, permission_mode: 'plan' })

    const zone = document.querySelector('.v3-chat-header__controls')
    expect(within(zone).getByRole('button', { name: 'Modo de permissão: Modo plano. Alterar' })).toBeTruthy()
    expect(document.querySelectorAll('.v3-chat-header .v3-chat-chip-secondary:not(.v3-chat-chip-model):not(.v3-chat-chip-project)')).toHaveLength(0)
  })

  it('choosing a mode sends set_permission_mode, keeps the old mode on screen and says it is busy until the server confirms', async () => {
    await ready()
    chooseMode(/Aceita edições/)

    expect(modeFrames()).toHaveLength(1)
    expect(modeFrames()[0]).toMatchObject({ type: 'set_permission_mode', mode: 'acceptEdits' })
    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
    expect(modeButton().getAttribute('aria-busy')).toBe('true')

    play(f('mode.changed', nextSeq(), { permission_mode: 'acceptEdits' }))

    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Aceita edições. Alterar')
    expect(modeButton().getAttribute('aria-busy')).toBeNull()
    expect(screen.queryByText(failureText)).toBeNull()
  })

  it('a session.state that carries the new mode confirms it too (a reload, another tab)', async () => {
    await ready()
    chooseMode(/Modo plano/)
    play(f('session.state', null, { permission_mode: 'plan', process: 'running' }))

    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Modo plano. Alterar')
    expect(modeButton().getAttribute('aria-busy')).toBeNull()
  })

  it('sends nothing when the chosen mode is the current one, and nothing while a change is in flight', async () => {
    await ready()
    fireEvent.click(modeButton())
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Pede aprovação/ }))
    expect(modeFrames()).toHaveLength(0)

    chooseMode(/Aceita edições/)
    fireEvent.click(modeButton())
    expect(screen.queryByRole('menu')).toBeNull()
    expect(modeFrames()).toHaveLength(1)
  })

  it('a rejection of that request shows the sentence, keeps the mode and gives the focus back to the button', async () => {
    await ready()
    chooseMode(/Aceita edições/)
    const requestId = modeFrames()[0].request_id

    play(f('command.rejected', null, { request_id: requestId, code: 'process_error', message: 'x' }))

    expect(screen.getByRole('alert').textContent).toBe(failureText)
    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
    expect(modeButton().getAttribute('aria-busy')).toBeNull()
    expect(document.activeElement).toBe(modeButton())
  })

  it('a rejection of ANOTHER request does not end the change in flight', async () => {
    await ready()
    chooseMode(/Aceita edições/)

    play(f('command.rejected', null, { request_id: 'someone-else', code: 'capacity_exceeded', message: 'x' }))

    expect(modeButton().getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByText(failureText)).toBeNull()
  })

  it('a change the server never answers is refused after the time limit', async () => {
    vi.useFakeTimers()
    await ready()
    chooseMode(/Aceita edições/)

    act(() => { vi.advanceTimersByTime(MODE_CHANGE_TIMEOUT_MS - 1000) })
    expect(modeButton().getAttribute('aria-busy')).toBe('true')
    act(() => { vi.advanceTimersByTime(1500) })

    expect(modeButton().getAttribute('aria-busy')).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe(failureText)
    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
  })

  it('the limit is above the 30 s the server gives a command, so its own answer always arrives first', () => {
    expect(MODE_CHANGE_TIMEOUT_MS).toBe(35000)
  })

  it('a dropped socket refuses the change in flight', async () => {
    await ready()
    chooseMode(/Aceita edições/)

    act(() => lastSocket().drop())

    expect(screen.getByRole('alert').textContent).toBe(failureText)
    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
  })

  describe('with the socket not open', () => {
    // A request declared refused must not be sent later: after the reconnection no frame leaves, the mode stays.
    async function reconnectedAfterChoosing(choices) {
      vi.useFakeTimers()
      await ready()
      const first = lastSocket()
      act(() => first.drop())
      for (const name of choices) chooseMode(name)
      const sentWhileDown = first.sent.filter((frame) => frame.type === 'set_permission_mode')
      await act(async () => { vi.advanceTimersByTime(40000) })
      const second = lastSocket()
      act(() => second.open())
      return { first, second, sentWhileDown }
    }

    it('refuses the choice at once, and no set_permission_mode leaves after the reconnection', async () => {
      const { second, sentWhileDown } = await reconnectedAfterChoosing([/Aceita edições/])

      expect(screen.getByRole('alert').textContent).toBe(failureText)
      expect(sentWhileDown).toHaveLength(0)
      expect(second.sent.filter((frame) => frame.type === 'set_permission_mode')).toHaveLength(0)
      expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
      expect(modeButton().getAttribute('aria-busy')).toBeNull()
    })

    it('two attempts in a row stack nothing: still no frame after the reconnection', async () => {
      const { second } = await reconnectedAfterChoosing([/Aceita edições/, /Modo plano/])

      expect(second.sent.filter((frame) => frame.type === 'set_permission_mode')).toHaveLength(0)
      expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
    })
  })

  it('a mode.changed that arrives after the refusal is followed, announced, and clears the sentence without a new error', async () => {
    await ready()
    chooseMode(/Aceita edições/)
    play(f('command.rejected', null, { request_id: modeFrames()[0].request_id, code: 'process_error', message: 'x' }))
    expect(screen.getByRole('alert')).toBeTruthy()

    play(f('mode.changed', nextSeq(), { permission_mode: 'acceptEdits' }))

    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Aceita edições. Alterar')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getAllByRole('status').some((node) => node.textContent === 'Modo: Aceita edições.')).toBe(true)
  })

  it('says the mode in the composer, in words, while it is not the default', async () => {
    await ready()
    expect(document.querySelector('.v3-chat-composer__mode-note')).toBeNull()

    play(f('mode.changed', nextSeq(), { permission_mode: 'acceptEdits' }))
    expect(document.querySelector('.v3-chat-composer__mode-note').textContent).toBe(
      'Aceita edições ligado. Edições de arquivo passam sem perguntar; comandos de shell continuam pedindo.',
    )

    play(f('mode.changed', nextSeq(), { permission_mode: 'plan' }))
    expect(document.querySelector('.v3-chat-composer__mode-note').textContent).toBe(
      'Modo plano ligado. O agente só planeja até você aprovar o plano.',
    )

    play(f('mode.changed', nextSeq(), { permission_mode: 'default' }))
    expect(document.querySelector('.v3-chat-composer__mode-note')).toBeNull()
  })

  it('tells the menu that a pending request is not decided by the change', async () => {
    await ready()
    play(f('permission.request', nextSeq(), {
      id: 'p1', kind: 'tool', tool_name: 'Bash', tool_use_id: 't1', input: { command: 'ls' }, allow_session: false, connector: null,
    }))
    fireEvent.click(modeButton())

    expect(within(screen.getByRole('menu')).getByText('Há um pedido aguardando. Trocar o modo não decide o pedido.')).toBeTruthy()
  })

  it('a conversation the server refused (failure banner) cannot change the mode', async () => {
    await ready()
    play(f('status', nextSeq(), { code: 'spawn_failed', reason: 'cli_not_found', detail: 'x' }))

    expect(modeButton().getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(modeButton())
    expect(screen.queryByRole('menu')).toBeNull()
  })
})

describe('ChatScreen: "Liberar tudo" (card 316)', () => {
  it('choosing it sends fullAccess and the header changes only when the server confirms', async () => {
    await ready()
    chooseMode(/Liberar tudo/)

    expect(modeFrames()).toHaveLength(1)
    expect(modeFrames()[0]).toMatchObject({ type: 'set_permission_mode', mode: 'fullAccess' })
    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
    expect(modeButton().className).not.toContain('v3-chat-mode--fullAccess')

    play(f('mode.changed', nextSeq(), { permission_mode: 'fullAccess' }))

    // regular header: the label; compact header (CSS keeps only the icon): the class of the tone and the composer line
    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Liberar tudo. Alterar')
    expect(modeButton().querySelector('.v3-chat-mode__label').textContent).toBe('Liberar tudo')
    expect(modeButton().className).toContain('v3-chat-mode--fullAccess')
    expect(document.querySelector('.v3-chat-composer__mode-note').textContent).toBe(
      'Liberar tudo ligado. Comandos, edições e ferramentas rodam direto, inclusive em .claude e .git. Com mais de um navegador, a escolha ainda pede aprovação.',
    )
  })

  it('a conversation stored in it opens showing it, and the start of the process does not turn it back into "Aceita edições"', async () => {
    await ready({ ...META, permission_mode: 'fullAccess' })
    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Liberar tudo. Alterar')

    play(f('session.started', nextSeq(), { model: 'haiku', permission_mode: 'fullAccess', cwd: 'C:/work' }))

    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Liberar tudo. Alterar')
  })

  it('leaving it goes back to the chosen mode once confirmed', async () => {
    await ready({ ...META, permission_mode: 'fullAccess' })
    chooseMode(/Aceita edições/)
    expect(modeFrames()[0]).toMatchObject({ mode: 'acceptEdits' })
    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Liberar tudo. Alterar')

    play(f('mode.changed', nextSeq(), { permission_mode: 'acceptEdits' }))

    expect(modeButton().getAttribute('aria-label')).toBe('Modo de permissão: Aceita edições. Alterar')
    expect(modeButton().className).not.toContain('v3-chat-mode--fullAccess')
  })
})
