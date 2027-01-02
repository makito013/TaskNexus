import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import { useState } from 'react'
import Composer from './Composer.jsx'
import { selectableCommands } from './slashCommands.js'

afterEach(cleanup)

const RAW = [
  { name: 'compact', description: 'Resumir a conversa', argument_hint: '', source: 'builtin', handling: 'dispatch' },
  { name: 'model', description: 'Trocar o modelo da conversa', argument_hint: '', source: 'builtin', handling: 'ui' },
  { name: 'orquestrador-status', description: 'Mostra o pipeline', argument_hint: '[fase]', source: 'project', handling: 'dispatch' },
  { name: 'deploy', description: 'Publicar', argument_hint: '', source: 'user', handling: 'dispatch' },
  { name: 'login', description: '', argument_hint: '', source: 'builtin', handling: 'hidden' },
]
const READY = { status: 'ready', items: selectableCommands(RAW) }

function Harness({ initial = '', commands = READY, ...props }) {
  const [value, setValue] = useState(initial)
  return <Composer value={value} onChange={setValue} commands={commands} {...props} />
}
const box = () => screen.getByRole('combobox', { name: 'Mensagem para o agente' })
const type = (text) => fireEvent.change(box(), { target: { value: text } })

describe('Composer', () => {
  it('is a combobox with the Designer placeholder and a hints line', () => {
    render(<Harness />)
    expect(box().getAttribute('aria-autocomplete')).toBe('list')
    expect(box().getAttribute('aria-expanded')).toBe('false')
    expect(box().getAttribute('placeholder')).toBe('Mensagem para o agente, ou / para comandos')
    expect(screen.getByText(/comandos ·/).textContent).toContain('Esc')
  })

  it('Enter sends, Shift+Enter does not, an IME composition does not', () => {
    const onSend = vi.fn()
    render(<Harness initial="oi" onSend={onSend} />)
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 })
    expect(onSend).not.toHaveBeenCalled()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('an empty draft cannot be sent; the button says so', () => {
    const onSend = vi.fn()
    render(<Harness onSend={onSend} />)
    const send = screen.getByRole('button', { name: 'Enviar mensagem' })
    expect(send.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(send)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('while a turn runs Enter and Enviar both send, and Interromper sits beside them', () => {
    const onSend = vi.fn()
    const onInterrupt = vi.fn()
    render(<Harness initial="oi" running onSend={onSend} onInterrupt={onInterrupt} />)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }))
    expect(onSend).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('button', { name: 'Interromper turno' }))
    expect(onInterrupt).toHaveBeenCalled()
    expect(screen.getByText('Sua mensagem fica na fila e é enviada quando o agente terminar o turno atual.')).toBeTruthy()
  })

  it('an empty field sends nothing during a turn either, and Esc with no menu is left to the screen', () => {
    const onSend = vi.fn()
    render(<Harness running onSend={onSend} />)
    fireEvent.keyDown(box(), { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensagem' }))
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Enviar mensagem' }).getAttribute('aria-disabled')).toBe('true')
  })

  it('"Interromper" says how many waiting messages it discards, singular and plural, with the count beside it', () => {
    const { rerender } = render(<Composer value="" onChange={() => {}} running queueCount={1} />)
    expect(screen.getByRole('button', { name: 'Interromper turno e descartar 1 mensagem da fila' })).toBeTruthy()
    rerender(<Composer value="" onChange={() => {}} running queueCount={3} />)
    const stop = screen.getByRole('button', { name: 'Interromper turno e descartar 3 mensagens da fila' })
    expect(stop.querySelector('.v3-chat-stop__count').textContent).toBe('3')
    rerender(<Composer value="" onChange={() => {}} running queueCount={0} />)
    expect(screen.getByRole('button', { name: 'Interromper turno' }).querySelector('.v3-chat-stop__count')).toBeNull()
  })

  it('the support line follows the queue and the pending approvals', () => {
    const line = (props) => {
      const view = render(<Composer value="" onChange={() => {}} running {...props} />)
      const text = view.container.querySelector('.v3-chat-composer__note')?.textContent
      view.unmount()
      return text
    }
    expect(line({ queueCount: 1 })).toBe('1 mensagem na fila, enviada ao fim do turno. Esc interrompe e descarta a fila.')
    expect(line({ queueCount: 4 })).toBe('4 mensagens na fila, enviadas uma por vez ao fim de cada turno. Esc interrompe e descarta a fila.')
    expect(line({ queueCount: 8 })).toBe('8 de 10 mensagens na fila. Esc interrompe e descarta a fila.')
    expect(line({ queueCount: 9 })).toBe('9 de 10 mensagens na fila. Esc interrompe e descarta a fila.')
    expect(line({ pendingCount: 1 })).toBe('Há um pedido aguardando. Sua mensagem entra na fila; decida o pedido no cartão.')
    expect(line({ queueCount: 2, pendingCount: 1 })).toMatch(/^2 mensagens na fila/)
  })

  it('a full queue blocks the send locally: alert, danger border, text kept, Enviar aria-disabled', () => {
    const onSend = vi.fn()
    render(<Harness initial="mais uma" running queueCount={10} onSend={onSend} />)
    const send = screen.getByRole('button', { name: 'Enviar mensagem' })
    expect(send.getAttribute('aria-disabled')).toBe('true')
    expect(screen.queryByRole('alert')).toBeNull() // it appears when the user tries
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toBe('A fila está cheia (10 mensagens). Espere o agente terminar ou interrompa. Seu texto foi mantido.')
    expect(send.getAttribute('aria-describedby')).toBe(alert.id)
    expect(box().closest('.v3-chat-composer__box').className).toContain('v3-chat-composer__box--full')
    expect(box().value).toBe('mais uma')
    fireEvent.click(send)
    expect(onSend).not.toHaveBeenCalled()
  })

  it('the full-queue warning goes away with the room or with the text', () => {
    const { rerender } = render(<Composer value="texto" onChange={() => {}} running queueCount={10} onSend={() => {}} />)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeTruthy()
    rerender(<Composer value="texto" onChange={() => {}} running queueCount={9} onSend={() => {}} />)
    expect(screen.queryByRole('alert')).toBeNull()
    rerender(<Composer value="texto" onChange={() => {}} running queueCount={10} onSend={() => {}} />)
    expect(screen.queryByRole('alert')).toBeNull() // gone for good until the user tries again
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(screen.getByRole('alert')).toBeTruthy()
    rerender(<Composer value="" onChange={() => {}} running queueCount={10} onSend={() => {}} />)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a ui command typed during a turn still opens its card and is never queued', () => {
    const onSend = vi.fn()
    const onUiCommand = vi.fn()
    render(<Harness initial="/model" running onSend={onSend} onUiCommand={onUiCommand} />)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onUiCommand).toHaveBeenCalledWith('model')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('a refused chat is readonly with the explanatory placeholder, and "/" opens no menu', () => {
    render(<Harness initial="/" disabled describedBy="banner" />)
    expect(box().readOnly).toBe(true)
    expect(box().getAttribute('aria-disabled')).toBe('true')
    expect(box().getAttribute('aria-describedby')).toBe('banner')
    expect(box().getAttribute('placeholder')).toBe('Chat indisponível. Veja o aviso acima.')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByText('Rascunho guardado. O envio volta quando reconectar.')).toBeTruthy()
  })
})

describe('Composer mode note', () => {
  it('shows the sentence of the mode above the shortcuts, and nothing without one', () => {
    const { rerender } = render(<Harness modeNote="Modo plano ligado. O agente só planeja até você aprovar o plano." />)
    const note = document.querySelector('.v3-chat-composer__mode-note')
    expect(note.textContent).toBe('Modo plano ligado. O agente só planeja até você aprovar o plano.')
    expect(note.compareDocumentPosition(document.querySelector('.v3-chat-composer__hints')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    rerender(<Harness modeNote={null} />)
    expect(document.querySelector('.v3-chat-composer__mode-note')).toBeNull()
  })
})

describe('Composer "/" menu', () => {
  it('opens on "/" at the start, asks the screen for the commands and groups them with origin seals', () => {
    const onCommandsWanted = vi.fn()
    render(<Harness onCommandsWanted={onCommandsWanted} />)
    expect(onCommandsWanted).not.toHaveBeenCalled()
    type('/')
    expect(onCommandsWanted).toHaveBeenCalled()
    expect(box().getAttribute('aria-expanded')).toBe('true')
    const list = screen.getByRole('listbox', { name: 'Comandos' })
    expect(box().getAttribute('aria-controls')).toBe(list.id)
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Da pasta', 'Seus comandos', 'Internos do chat'])
    const options = screen.getAllByRole('option')
    expect(options.map((option) => option.querySelector('.v3-chat-slash__name').textContent)).toEqual(['/orquestrador-status', '/deploy', '/compact', '/model'])
    expect(options.map((option) => option.querySelector('.v3-chip').textContent)).toEqual(['pasta', 'usuário', 'interno', 'interno'])
    expect(screen.queryByText('/login')).toBeNull() // hidden
    expect(screen.queryByText('Gerenciar comandos', { exact: false })).toBeNull()
    expect(document.activeElement === box() || document.activeElement === document.body).toBe(true)
  })

  it('does not open for a slash in the middle of the text or after a space', () => {
    render(<Harness />)
    type('veja /deploy')
    expect(box().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    type('/deploy arg')
    expect(box().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('typing filters into one flat list by relevance and the "ui" command shows it opens a card', () => {
    render(<Harness />)
    type('/mod')
    expect(screen.queryAllByRole('group')).toHaveLength(0)
    const options = screen.getAllByRole('option')
    expect(options).toHaveLength(1)
    expect(options[0].textContent).toContain('abre um cartão')
  })

  it('"/orq" finds the project command by name', () => {
    render(<Harness />)
    type('/orq')
    expect(screen.getByRole('option').textContent).toContain('/orquestrador-status')
    expect(screen.getByRole('option').textContent).toContain('[fase]')
  })

  it('no match says so; an error says the text can still be sent; loading says loading', () => {
    const { unmount } = render(<Harness />)
    type('/zzz')
    expect(screen.getByText('Nenhum comando encontrado para “/zzz”.')).toBeTruthy()
    unmount()
    render(<Harness initial="/" commands={{ status: 'error', items: [] }} />)
    expect(screen.getByText('Não foi possível carregar os comandos. Você ainda pode enviar a mensagem como texto.')).toBeTruthy()
    cleanup()
    render(<Harness initial="/" commands={{ status: 'loading', items: [] }} />)
    expect(screen.getByText('Carregando comandos…')).toBeTruthy()
  })

  it('arrows walk with wrap and aria-activedescendant follows; the focus stays in the textarea', () => {
    render(<Harness initial="/" />)
    box().focus()
    expect(box().getAttribute('aria-activedescendant')).toBe('chat-slash-opt-0')
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    expect(box().getAttribute('aria-activedescendant')).toBe('chat-slash-opt-3')
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    expect(box().getAttribute('aria-activedescendant')).toBe('chat-slash-opt-0')
    expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(box())
  })

  it('Enter picks the row (it does not send) and writes "/name " with the argument hint', () => {
    const onSend = vi.fn()
    render(<Harness initial="/orq" onSend={onSend} />)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(box().value).toBe('/orquestrador-status ')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(screen.getByText('[fase]')).toBeTruthy()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('Tab picks too', () => {
    render(<Harness initial="/dep" />)
    fireEvent.keyDown(box(), { key: 'Tab' })
    expect(box().value).toBe('/deploy ')
  })

  it('a click on a row picks it', () => {
    render(<Harness initial="/" />)
    fireEvent.click(screen.getByRole('option', { name: /\/deploy/ }))
    expect(box().value).toBe('/deploy ')
  })

  it('Esc closes the menu keeping the text and is consumed (the screen must not read it as "interrupt")', () => {
    render(<Harness initial="/mo" />)
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { box().dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(box().value).toBe('/mo')
    // typing again reopens it
    type('/mod')
    expect(screen.getByRole('listbox')).toBeTruthy()
  })

  it.each([
    ['isComposing with the menu', '/mo', { isComposing: true }],
    ['keyCode 229 with the menu', '/mo', { keyCode: 229 }],
    ['isComposing with no menu', 'oi', { isComposing: true }],
    ['keyCode 229 with no menu', 'oi', { keyCode: 229 }],
  ])('Esc of the input method never reaches the chat, where it interrupts the turn (%s)', (_, initial, composing) => {
    const onPanelKeyDown = vi.fn()
    render(<div onKeyDown={onPanelKeyDown}><Harness initial={initial} running /></div>)
    fireEvent.keyDown(box(), { key: 'Escape', ...composing })
    expect(onPanelKeyDown).not.toHaveBeenCalled()
  })

  it('a plain Esc with no menu still reaches the chat', () => {
    const onPanelKeyDown = vi.fn()
    render(<div onKeyDown={onPanelKeyDown}><Harness initial="oi" running /></div>)
    fireEvent.keyDown(box(), { key: 'Escape' })
    expect(onPanelKeyDown).toHaveBeenCalledTimes(1)
  })

  it('Esc with no menu is left alone', () => {
    render(<Harness initial="oi" />)
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    box().dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('a "ui" command picked from the menu opens its card and is never sent or kept as text', () => {
    const onUiCommand = vi.fn()
    const onSend = vi.fn()
    render(<Harness initial="/model" onUiCommand={onUiCommand} onSend={onSend} />)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onUiCommand).toHaveBeenCalledWith('model')
    expect(onSend).not.toHaveBeenCalled()
    expect(box().value).toBe('')
  })

  it('a typed "/model" that skipped the menu (Esc) still opens the card on Enter instead of being sent', () => {
    const onUiCommand = vi.fn()
    const onSend = vi.fn()
    render(<Harness initial="/model" onUiCommand={onUiCommand} onSend={onSend} />)
    fireEvent.keyDown(box(), { key: 'Escape' })
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onUiCommand).toHaveBeenCalledWith('model')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('with no rows to pick, Enter sends the text as it is', () => {
    const onSend = vi.fn()
    render(<Harness initial="/zzz" onSend={onSend} />)
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledTimes(1)
  })

  it('the descriptions and hints of a command are text, never markup', () => {
    const evil = selectableCommands([{ name: 'x', description: '<img src=x onerror="window.__pwned=1">', argument_hint: '<b>a</b>', source: 'project', handling: 'dispatch' }])
    const { container } = render(<Harness initial="/" commands={{ status: 'ready', items: evil }} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('.v3-chat-slash b')).toBeNull()
    expect(screen.getByText('<img src=x onerror="window.__pwned=1">')).toBeTruthy()
  })
})
