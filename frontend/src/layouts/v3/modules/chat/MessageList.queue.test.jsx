import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, within, cleanup, fireEvent } from '@testing-library/react'
import MessageList from './MessageList.jsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const user = (id, text, extra = {}) => ({ id, kind: 'user', clientMsgId: id, text, status: 'sent', ts: 1000, ...extra })
const waiting = (id, text, extra = {}) => user(id, text, { status: 'queued', ts: null, ...extra })
const base = { toolsById: {}, cards: [], turn: { running: true, startedAt: Date.now(), tool: null, interrupting: false }, lastTurn: null, agentName: 'Claude', renderCard: () => null, live: true }

describe('the group of waiting messages', () => {
  it('sits at the end of the log, after the turn indicator, numbered in send order', () => {
    render(<MessageList {...base} messages={[user('u1', 'rodando')]} queue={[waiting('u2', 'primeira'), waiting('u3', 'segunda')]} />)

    const log = screen.getByRole('log', { name: 'Mensagens do chat' })
    const group = within(log).getByRole('region', { name: 'Mensagens na fila' })
    expect(within(group).getByText('Na fila · 2')).toBeTruthy()
    expect(within(group).getByText('Você · Na fila (1ª)')).toBeTruthy()
    expect(within(group).getByText('Você · Na fila (2ª)')).toBeTruthy()
    const indicator = within(log).getByText(/Respondendo · turno/)
    expect(indicator.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('does not exist without waiting messages', () => {
    render(<MessageList {...base} messages={[user('u1', 'oi')]} queue={[]} />)

    expect(screen.queryByRole('region', { name: 'Mensagens na fila' })).toBeNull()
  })

  it('waiting bubbles are dashed (a class) and carry no "Enviar de novo"', () => {
    render(<MessageList {...base} messages={[]} queue={[waiting('u2', 'primeira')]} onResend={() => {}} />)

    expect(screen.getByText('primeira').className).toContain('v3-chat-bubble--queued')
    expect(screen.queryByRole('button', { name: 'Enviar de novo' })).toBeNull()
  })
})

describe('discarded messages and the system line', () => {
  const discarded = (id, text, reason) => user(id, text, { status: 'discarded', discardReason: reason })
  const idle = { ...base.turn, running: false }

  it('a discarded message says why and offers "Enviar de novo" only with a handler', () => {
    const onResendDiscarded = vi.fn()
    const { rerender } = render(<MessageList {...base} turn={idle} messages={[discarded('u2', 'perdida', 'interrupted')]} onResendDiscarded={onResendDiscarded} />)
    expect(screen.getByText('Você · Descartada ao interromper')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Enviar de novo' }))
    expect(onResendDiscarded).toHaveBeenCalledWith('perdida')

    rerender(<MessageList {...base} turn={idle} messages={[discarded('u2', 'perdida', 'closed')]} />)
    expect(screen.getByText('Você · Descartada: o chat foi encerrado')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Enviar de novo' })).toBeNull()

    rerender(<MessageList {...base} turn={idle} messages={[discarded('u2', 'perdida', 'dispatch_failed')]} onResendDiscarded={onResendDiscarded} />)
    expect(screen.getByText('Você · Não foi possível enviar')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Enviar de novo' }))
    expect(onResendDiscarded).toHaveBeenCalledTimes(2)
  })

  it('a refused message keeps its own handler, apart from the one of the discarded', () => {
    const onResend = vi.fn()
    render(<MessageList {...base} turn={idle} messages={[user('u3', 'recusada', { status: 'failed' })]} onResend={onResend} />)

    fireEvent.click(screen.getByRole('button', { name: 'Enviar de novo' }))

    expect(onResend).toHaveBeenCalledWith('recusada')
  })

  it('the discard line is a status (announced) and its text follows the count and the reason', () => {
    const line = (reason, count) => ({ id: `d:${reason}${count}`, kind: 'divider', variant: 'queue_discarded', reason, count })
    render(<MessageList {...base} turn={idle} messages={[line('interrupted', 1), line('closed', 2)]} />)

    const lines = within(screen.getByRole('log', { name: 'Mensagens do chat' })).getAllByRole('status')
    expect(lines.map((node) => node.textContent)).toEqual([
      'Turno interrompido. 1 mensagem da fila foi descartada.',
      'O chat foi encerrado. 2 mensagens da fila foram descartadas.',
    ])
  })
})

describe('motion of the messages that change place', () => {
  const animateStub = () => {
    const animate = vi.fn(() => ({}))
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, writable: true, value: animate })
    return animate
  }
  afterEach(() => {
    delete HTMLElement.prototype.animate
  })

  it('a message that appears after the first render slides in, and none animates while reduced motion is on', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const animate = animateStub()
    const { rerender } = render(<MessageList {...base} messages={[user('u1', 'primeira')]} queue={[]} />)
    expect(animate).not.toHaveBeenCalled() // the opening render is history, not news

    rerender(<MessageList {...base} messages={[user('u1', 'primeira')]} queue={[waiting('u2', 'segunda')]} />)
    expect(animate).toHaveBeenCalledTimes(1)

    vi.stubGlobal('matchMedia', (query) => ({ matches: query.includes('prefers-reduced-motion') }))
    rerender(<MessageList {...base} messages={[user('u1', 'primeira')]} queue={[waiting('u2', 'segunda'), waiting('u3', 'terceira')]} />)
    expect(animate).toHaveBeenCalledTimes(1)
  })

  it('the rest of the history, arriving in the render that ends the replay, does not slide in (card 423)', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const animate = animateStub()
    const { rerender } = render(<MessageList {...base} live={false} messages={[user('u1', 'primeira')]} />)
    rerender(<MessageList {...base} messages={[user('u1', 'primeira'), user('u2', 'segunda')]} />)
    expect(animate).not.toHaveBeenCalled()

    rerender(<MessageList {...base} messages={[user('u1', 'primeira'), user('u2', 'segunda'), user('u3', 'nova')]} />)
    expect(animate).toHaveBeenCalledTimes(1)
  })
})
