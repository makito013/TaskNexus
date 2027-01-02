import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { chatApi } from '../../../../services/chatApi.js'
import ChatPanel from './ChatPanel.jsx'

// The socket of the chat is a stand-in: each connect() is recorded with its options and the handle it returned.
const sockets = []
vi.mock('../../../../services/chatSocket.js', () => ({
  connect: vi.fn((sessionKey, options) => {
    const handle = { sessionKey, options, close: vi.fn(), send: vi.fn() }
    sockets.push(handle)
    return handle
  }),
}))

// IntersectionObserver stand-in: the test decides whether the panel is on screen.
let observers = []
class FakeObserver {
  constructor(callback) {
    this.callback = callback
    observers.push(this)
  }
  observe() {}
  disconnect() {}
}
const setOnScreen = (visible) => act(() => {
  for (const observer of observers) observer.callback([{ isIntersecting: visible }])
})

beforeEach(() => {
  observers = []
  sockets.length = 0
  vi.stubGlobal('IntersectionObserver', FakeObserver)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const KEY = 'Pessoal/a::claude::k1'
const row = (extra = {}) => ({
  kind: 'run', id: 'r1', title: 'Revisar PR', status: 'running', origin: 'automation', agent_kind: 'claude', panel: 'chat',
  refs: { run_id: 'r1', chat_session_key: KEY }, ...extra,
})

function renderPanel(props = {}) {
  const onOpenFull = vi.fn()
  render(
    <ChatPanel panelId="p1" row={props.row === undefined ? row() : props.row} title="Revisar PR" caption="Automação · Claude"
      sessionKey={props.sessionKey === undefined ? KEY : props.sessionKey} onUnpin={vi.fn()} onOpenFull={props.onOpenFull ?? onOpenFull} onSeeDenied={vi.fn()} waiting={props.waiting} />,
  )
  return { onOpenFull }
}

describe('ChatPanel', () => {
  it('replays only the last 200 events: since = last_seq - 200', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 950 })
    renderPanel()
    await waitFor(() => expect(sockets).toHaveLength(1))
    expect(chatApi.fetchEvents).toHaveBeenCalledWith(KEY, { since: 0, limit: 1 })
    expect(sockets[0].options.since).toBe(750)
    // Joins mid-log: the first event is seq 751, its turn started before the tail, and the reducer still folds it.
    act(() => sockets[0].options.onEvent({ type: 'message.user', seq: 751, text: 'continua', client_msg_id: null }))
    expect(await screen.findByText(/Mostrando os últimos 200 eventos/)).toBeTruthy()
  })

  it('a short conversation is replayed from the start, with no truncation note', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 12 })
    renderPanel()
    await waitFor(() => expect(sockets).toHaveLength(1))
    expect(sockets[0].options.since).toBe(0)
    expect(screen.queryByText(/Mostrando os últimos/)).toBeNull()
  })

  it('folds the events with the chat reducer into a read-only, non-live log, and never sends', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 0 })
    renderPanel()
    await waitFor(() => expect(sockets).toHaveLength(1))
    act(() => sockets[0].options.onEvent({ type: 'message.user', seq: 1, text: 'Revise o PR 12', client_msg_id: 'c1' }))
    const log = screen.getByRole('log', { name: 'Conversa de Revisar PR' })
    expect(log.getAttribute('aria-live')).toBe('off')
    expect(log.textContent).toContain('Revise o PR 12')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(sockets[0].send).not.toHaveBeenCalled()
    expect(screen.getByText('Execução de automação: só acompanhamento.')).toBeTruthy()
  })

  it('shows the tail and what comes live after the replay that covered the end of the log (card 423)', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 950 })
    renderPanel()
    await waitFor(() => expect(sockets).toHaveLength(1))
    const { onEvent, subagentDetail } = sockets[0].options
    expect(subagentDetail).toBeUndefined()
    act(() => {
      onEvent({ type: 'message.user', seq: 949, text: 'Do trecho final', client_msg_id: 'c1' })
      onEvent({ type: 'replay.complete', seq: null, last_seq: 950 })
      onEvent({ type: 'message.user', seq: 951, text: 'Ao vivo', client_msg_id: 'c2' })
    })
    const log = screen.getByRole('log', { name: 'Conversa de Revisar PR' })
    expect(log.textContent).toContain('Do trecho final')
    expect(log.textContent).toContain('Ao vivo')
  })

  it('closes the socket off screen and opens it again on the way back', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 0 })
    renderPanel()
    await waitFor(() => expect(sockets).toHaveLength(1))
    setOnScreen(false)
    expect(sockets[0].close).toHaveBeenCalled()
    expect(screen.getByText('Pausado: fora da tela. Volta sozinho ao rolar até aqui.')).toBeTruthy()
    setOnScreen(true)
    await waitFor(() => expect(sockets).toHaveLength(2))
  })

  it('released from the grid (unmounted), it closes its socket (CA22)', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 0 })
    const { unmount } = render(
      <ChatPanel panelId="p1" row={row()} title="Revisar PR" caption="c" sessionKey={KEY} onUnpin={vi.fn()} onOpenFull={vi.fn()} onSeeDenied={vi.fn()} />,
    )
    await waitFor(() => expect(sockets).toHaveLength(1))
    expect(sockets[0].close).not.toHaveBeenCalled()
    unmount()
    expect(sockets[0].close).toHaveBeenCalled()
  })

  it('a failure offers "Tentar de novo", which reads again', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockRejectedValueOnce(Object.assign(new Error('x'), { status: 500 }))
      .mockResolvedValue({ events: [], last_seq: 0 })
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }))
    await waitFor(() => expect(sockets).toHaveLength(1))
  })

  it('a chat that was erased (404 on the read) says it was removed, with nothing to retry or open', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }))
    renderPanel({ row: row({ kind: 'chat', origin: 'automation', status: 'stopped' }) })
    expect(await screen.findByText('Este chat foi removido. Execuções de automação antigas são apagadas depois de 30 dias.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Abrir completo/ })).toBeNull()
    expect(screen.queryByText('Não consegui acompanhar este chat.')).toBeNull()
    expect(sockets).toHaveLength(0)
  })

  it('a chat erased while the socket was open (4404) says it was removed too', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 3 })
    renderPanel({ row: row({ kind: 'chat', origin: 'manual', status: 'idle' }) })
    await waitFor(() => expect(sockets).toHaveLength(1))
    expect(screen.getByRole('button', { name: /Abrir completo/ })).toBeTruthy()

    act(() => sockets[0].options.onStatus({ state: 'not_found' }))

    expect(await screen.findByText(/Este chat foi removido/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Abrir completo/ })).toBeNull()
  })

  it('any other failure still offers "Tentar de novo"', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 3 })
    renderPanel()
    await waitFor(() => expect(sockets).toHaveLength(1))
    act(() => sockets[0].options.onStatus({ state: 'failed' }))
    expect(await screen.findByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    expect(screen.queryByText(/Este chat foi removido/)).toBeNull()
  })

  it('a queued run has no chat yet, and nothing is read', () => {
    const spy = vi.spyOn(chatApi, 'fetchEvents')
    renderPanel({ row: row({ status: 'queued', refs: { run_id: 'r1' } }), sessionKey: null })
    expect(screen.getByText('Na fila. Esperando vaga para abrir o chat.')).toBeTruthy()
    expect(spy).not.toHaveBeenCalled()
  })

  it('a manual chat says where to answer; "Abrir completo" opens it', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 0 })
    const { onOpenFull } = renderPanel({ row: row({ kind: 'chat', origin: 'manual', status: 'idle' }) })
    expect(screen.getByText('Só leitura. Abra completo para responder.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Abrir completo/ }))
    expect(onOpenFull).toHaveBeenCalled()
    await waitFor(() => expect(sockets).toHaveLength(1))
  })

  it('an ended run shows its result at the foot', async () => {
    vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 0 })
    renderPanel({ row: row({ status: 'failed', failure_kind: 'timeout', max_duration_seconds: 600 }) })
    expect(document.querySelector('.v3-mon-result')).not.toBeNull()
    await waitFor(() => expect(sockets).toHaveLength(1))
  })
})

describe('the panel title as a focus destination', () => {
  it('is focusable by script only, out of the Tab order', () => {
    renderPanel()
    expect(screen.getByRole('heading', { name: 'Revisar PR' }).getAttribute('tabindex')).toBe('-1')
  })
})

describe('ChatPanel, paused run (card 465)', () => {
  const paused = (pending) => ({
    kind: 'run', id: 'r1', status: 'waiting_answers', origin: 'automation', title: 'Refinar', card_id: 465,
    automation_name: 'Refinar', refs: { chat_session_key: KEY }, pause: { pending_count: pending },
  })

  it('asks for the answers in the card and still opens the chat', () => {
    const onOpenFull = vi.fn()
    const actions = { continueRun: vi.fn().mockResolvedValue({}), cancel: vi.fn().mockResolvedValue({}) }
    renderPanel({ row: paused(2), sessionKey: KEY, onOpenFull, waiting: { actions, notify: vi.fn() } })
    expect(screen.getByText('Responda no card para continuar.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Continuar agora/ })).toBeNull()
    expect(screen.getByRole('button', { name: /Cancelar a execução pausada/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Abrir completo/ }))
    expect(onOpenFull).toHaveBeenCalled()
    expect(sockets).toHaveLength(0)
  })

  it('offers to continue once everything was answered', async () => {
    const actions = { continueRun: vi.fn().mockResolvedValue({}) }
    renderPanel({ row: paused(0), sessionKey: KEY, waiting: { actions, notify: vi.fn() } })
    fireEvent.click(screen.getByRole('button', { name: /Continuar agora/ }))
    await waitFor(() => expect(actions.continueRun).toHaveBeenCalledWith('r1'))
  })
})
