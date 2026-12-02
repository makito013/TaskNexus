import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'

// The message queue on the screen (ADR-06): what the user sees from the send to the discard.

vi.mock('shiki', () => ({
  codeToTokens: vi.fn(async (code) => ({
    tokens: code.replace(/\n$/, '').split('\n').map((line) => [{ content: line, color: '#aa0000', fontStyle: 0 }]),
  })),
}))

installDialogElementStub()

const KEY = 'Pessoal/tn-sandbox::claude::k3x9q2'
const f = frames(KEY)
const META = {
  session_key: KEY, project_ref: 'Pessoal/tn-sandbox', agent_id: 'claude', display_name: 'Revisar o deploy', engine: 'chat',
  origin: 'v3', status: 'idle', live_status: 'idle', pending_permissions: 0, needs_attention: false, model: 'haiku',
  permission_mode: 'default', last_error: null, updated_at: Date.now() / 1000,
}

beforeEach(() => {
  resetSockets()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(chatApi, 'openSession').mockResolvedValue({ status: 'idle' })
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const SESSIONS = { ...INERT_SESSIONS, chats: [META], graceKeys: [], loaded: true, liveAvailable: true, goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
// The host (and its socket and state) is above the screen; `screenKey` remounts only the screen.
const tree = (screenKey = 'a') => (
  <IslandProvider value={() => {}}>
    <ProjectsSessionsContext.Provider value={SESSIONS}>
      <ChatSessionHost activeKey={KEY}>
        <ChatScreen key={screenKey} sessionKey={KEY} />
      </ChatSessionHost>
    </ProjectsSessionsContext.Provider>
  </IslandProvider>
)

async function ready() {
  const view = render(tree())
  await act(async () => {})
  act(() => lastSocket().open())
  play(f('replay.complete', null, { last_seq: 0 }))
  return view
}

const play = (...events) => act(() => events.forEach((event) => lastSocket().receive(event)))
const composer = () => screen.getByRole('combobox', { name: 'Mensagem para o agente' })
const sentFrames = () => lastSocket().sent.filter((frame) => frame.type === 'send')
const userMessage = (seq, clientId, text, extra = {}) => f('message.user', seq, { client_msg_id: clientId, message_id: `id-${clientId}`, text, origin: 'ui', delivery: 'sent', ...extra })
const queuedEcho = (seq, clientId, text) => userMessage(seq, clientId, text, { delivery: 'queued' })
const type = (text) => fireEvent.change(composer(), { target: { value: text } })
const enter = () => fireEvent.keyDown(composer(), { key: 'Enter' })
const group = () => screen.queryByRole('region', { name: 'Mensagens na fila' })

describe('sending while a turn runs', () => {
  it('shows the message in the group "Na fila", confirmed by the echo, and moves it to the thread when its turn starts', async () => {
    await ready()
    play(userMessage(1, 'c1', 'primeira'))
    type('segunda')
    enter()
    expect(within(group()).getByText('segunda')).toBeTruthy()
    play(queuedEcho(2, sentFrames()[0].client_msg_id, 'segunda'))
    expect(within(group()).getByText('Você · Na fila (1ª)')).toBeTruthy()

    play(
      f('turn.ended', 3, { subtype: 'success', is_error: false, terminal_reason: 'end_turn' }),
    )
    // Between the turns the chat is not idle: the indicator and "Interromper" stay.
    expect(screen.getByText(/Respondendo · turno/)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Interromper turno/ })).toHaveLength(2)

    play(f('message.dequeued', 4, { message_id: 'id-' + sentFrames()[0].client_msg_id }))
    expect(group()).toBeNull()
    const thread = screen.getByRole('log', { name: 'Mensagens do chat' })
    expect(within(thread).getByText('segunda')).toBeTruthy()
    expect(screen.getByText(/Respondendo · turno/)).toBeTruthy()
  })

  it('numbers the waiting messages in send order and updates the header and composer buttons', async () => {
    await ready()
    play(userMessage(1, 'c1', 'primeira'))
    for (const text of ['b', 'c', 'd']) {
      type(text)
      enter()
    }
    const bubbles = within(group()).getAllByRole('article')
    expect(bubbles.map((node) => node.textContent)).toEqual([
      'bVocê · Na fila (1ª)', 'cVocê · Na fila (2ª)', 'dVocê · Na fila (3ª)',
    ])
    expect(within(group()).getByText('Na fila · 3')).toBeTruthy()
    const stops = screen.getAllByRole('button', { name: 'Interromper turno e descartar 3 mensagens da fila' })
    expect(stops).toHaveLength(2)
  })

  it('announces the new size of the queue when the user sends, and not when a turn consumes it', async () => {
    await ready()
    play(userMessage(1, 'c1', 'primeira'))
    const regions = () => screen.getAllByRole('status').map((node) => node.textContent)
    expect(regions()).not.toContain('1 na fila')

    type('segunda')
    enter()
    expect(regions()).toContain('1 na fila')

    play(queuedEcho(2, sentFrames()[0].client_msg_id, 'segunda'), f('turn.ended', 3, { subtype: 'success', is_error: false }))
    play(f('message.dequeued', 4, { message_id: 'id-' + sentFrames()[0].client_msg_id }))
    expect(regions().filter((text) => /na fila/.test(text))).toEqual([]) // the queue is empty: the region no longer says it has one
  })
})

describe('Interromper with a queue', () => {
  async function withTwoWaiting() {
    await ready()
    play(userMessage(1, 'c1', 'rodando'))
    for (const text of ['uma', 'duas']) {
      type(text)
      enter()
    }
    const [one, two] = sentFrames().map((frame) => frame.client_msg_id)
    play(queuedEcho(2, one, 'uma'), queuedEcho(3, two, 'duas'))
    return { one, two }
  }

  it('shows the discarded messages in the thread with the reason, one system line, and no second divider', async () => {
    const { one, two } = await withTwoWaiting()
    fireEvent.click(screen.getAllByRole('button', { name: /^Interromper turno e descartar 2 mensagens/ })[0])
    play(
      f('message.discarded', 4, { message_ids: [`id-${one}`, `id-${two}`], reason: 'interrupted' }),
      f('turn.ended', 5, { subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' }),
    )

    expect(group()).toBeNull()
    const thread = screen.getByRole('log', { name: 'Mensagens do chat' })
    expect(within(thread).getAllByText('Você · Descartada ao interromper')).toHaveLength(2)
    expect(within(thread).getByText('Turno interrompido. 2 mensagens da fila foram descartadas.')).toBeTruthy()
    expect(within(thread).queryByText('Turno interrompido.')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Interromper turno/ })).toBeNull()
  })

  it('does not keep saying "N na fila" once the queue is discarded, and says nothing new about it', async () => {
    const { one, two } = await withTwoWaiting()
    const regions = () => screen.getAllByRole('status').map((node) => node.textContent)
    expect(regions()).toContain('2 na fila')

    fireEvent.click(screen.getAllByRole('button', { name: /^Interromper turno e descartar 2 mensagens/ })[0])
    play(f('message.discarded', 4, { message_ids: [`id-${one}`, `id-${two}`], reason: 'interrupted' }))

    expect(regions().filter((text) => /^\d+ na fila$/.test(text))).toEqual([])
    expect(regions()).toContain('Turno interrompido. 2 mensagens da fila foram descartadas.')
  })

  it('"Enviar de novo" on a discarded message sends its text again as a new message', async () => {
    const { one, two } = await withTwoWaiting()
    play(
      f('message.discarded', 4, { message_ids: [`id-${one}`, `id-${two}`], reason: 'interrupted' }),
      f('turn.ended', 5, { subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming' }),
    )
    const before = sentFrames().length

    fireEvent.click(screen.getAllByRole('button', { name: 'Enviar de novo' })[0])

    expect(sentFrames()).toHaveLength(before + 1)
    expect(sentFrames().at(-1)).toMatchObject({ text: 'uma' })
  })

  it('a chat that closed with messages waiting says so and offers no "Enviar de novo"', async () => {
    const { one } = await withTwoWaiting()
    play(
      f('message.discarded', 4, { message_ids: [`id-${one}`], reason: 'closed' }),
      f('status', 5, { code: 'closed', reason: 'idle' }),
    )

    const thread = screen.getByRole('log', { name: 'Mensagens do chat' })
    expect(within(thread).getAllByText('Você · Descartada: o chat foi encerrado')).toHaveLength(2) // the one the server named, and the other the screen held
    expect(within(thread).getByText('O chat foi encerrado. 1 mensagem da fila foi descartada.')).toBeTruthy()
    expect(within(thread).getByText('rodando')).toBeTruthy()
    expect(within(thread).queryByRole('button', { name: 'Enviar de novo' })).toBeNull()
  })
})

describe('a queued message the process refused', () => {
  it('says it could not be sent (the chat is not closed), and offers "Enviar de novo"', async () => {
    await ready()
    play(userMessage(1, 'c1', 'rodando'))
    type('doomed')
    enter()
    const id = sentFrames()[0].client_msg_id
    play(queuedEcho(2, id, 'doomed'), f('turn.ended', 3, { subtype: 'success', is_error: false }))
    play(
      f('message.dequeued', 4, { message_id: `id-${id}` }),
      f('message.discarded', 5, { message_ids: [`id-${id}`], reason: 'dispatch_failed' }),
    )
    play({ type: 'session.state', session_key: KEY, process: 'running', turn: 'idle', queued: 0 }) // the server frees the chat

    const thread = screen.getByRole('log', { name: 'Mensagens do chat' })
    expect(within(thread).getByText('Você · Não foi possível enviar')).toBeTruthy()
    expect(within(thread).getByText('Não foi possível enviar. 1 mensagem da fila foi descartada.')).toBeTruthy()
    expect(within(thread).queryByText(/o chat foi encerrado/i)).toBeNull()
    const before = sentFrames().length
    fireEvent.click(within(thread).getByRole('button', { name: 'Enviar de novo' }))
    expect(sentFrames()).toHaveLength(before + 1)
    expect(sentFrames().at(-1)).toMatchObject({ text: 'doomed' })
  })
})

describe('the server refuses a message because the queue is full', () => {
  const refuse = (requestId) => play({ type: 'command.rejected', session_key: KEY, seq: null, ts: 1, request_id: requestId, code: 'queue_full', message: 'queue_full' })

  it('takes the bubble out and puts the text back in the empty field', async () => {
    await ready()
    play(userMessage(1, 'c1', 'rodando'))
    type('minha mensagem longa')
    enter()
    const requestId = sentFrames()[0].request_id
    expect(composer().value).toBe('')

    refuse(requestId)

    expect(group()).toBeNull()
    expect(composer().value).toBe('minha mensagem longa')
    expect(screen.queryByText('Não enviada')).toBeNull()
    expect(within(screen.getByRole('log', { name: 'Mensagens do chat' })).queryByText('minha mensagem longa')).toBeNull()
  })

  it('touches nothing the user typed meanwhile: the refused message stays as "Não enviada"', async () => {
    await ready()
    play(userMessage(1, 'c1', 'rodando'))
    type('recusada')
    enter()
    const requestId = sentFrames()[0].request_id
    type('outra coisa')

    refuse(requestId)

    expect(composer().value).toBe('outra coisa')
    const thread = screen.getByRole('log', { name: 'Mensagens do chat' })
    expect(within(thread).getByText('recusada')).toBeTruthy()
    expect(within(thread).getByText('Não enviada')).toBeTruthy()
  })

  it('hands the text back once: coming back to the chat does not put it in the field again', async () => {
    const view = await ready()
    play(userMessage(1, 'c1', 'rodando'))
    type('só uma vez')
    enter()
    refuse(sentFrames()[0].request_id)
    expect(composer().value).toBe('só uma vez')

    type('')
    view.rerender(tree('b')) // the screen is mounted again under the same host, as when another module is visited

    expect(composer().value).toBe('')
  })
})
