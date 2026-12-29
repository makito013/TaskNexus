import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { createChatState, reduceChat } from '../../../../utils/chatEvents.js'
import PermissionCard from './PermissionCard.jsx'

// Browser access (card 349): the card goes from the frame of the server to the screen, with the real tool names, because
// what an MCP tool looks like (a "connector") is what would hide the button. Names and ids are made up.
installDialogElementStub()
afterEach(() => cleanup())

const PREFIX = 'mcp__claude-in-chrome__'
const GRANT = 'Permitir o navegador nesta conversa'
const HINT = 'Vale até a conversa ficar parada ou você trocar de navegador. O agente clica sem pedir, até na tela do TaskNexus.'

function cardOf(tool, input, extra = {}) {
  const event = {
    type: 'permission.request', seq: 1, ts: 1, id: 'p1', kind: 'tool', tool_name: PREFIX + tool, tool_use_id: 't1', input,
    suggestions_available: false, allow_session: false, connector: null, reason: 'browser_action', agent_id: null,
    browser_name: 'Work Chrome', other_browser_names: ['Home Chrome'], ...extra,
  }
  return reduceChat(createChatState(), event).cards[0]
}

const SELECT = (extra) => cardOf('select_browser', { deviceId: 'device-0001' }, extra)
const CLICK = (extra) => cardOf('computer', { action: 'left_click', coordinate: [1, 2] }, { allow_session: true, ...extra })

function setup(card, phone) {
  const onDecide = vi.fn()
  const view = render(<PermissionCard card={card} agentName="Claude" onDecide={onDecide} focusAfterDecision={vi.fn()} phone={phone} />)
  if (phone) fireEvent.click(screen.getByRole('button', { name: /Ver pedido completo/ }))
  return { onDecide, view, surface: within(phone ? screen.getByRole('dialog') : view.container) }
}

describe.each([['the card', false], ['the sheet of a phone', true]])('browser access on %s', (_name, phone) => {
  it('a selection names the browser and the others, and can only be allowed once', () => {
    const { surface, onDecide } = setup(SELECT({ allow_session: true }), phone)
    expect(surface.getByText('Work Chrome')).toBeTruthy()
    expect(surface.getByRole('note').textContent).toBe('Outros navegadores conectados: Home Chrome.')
    expect(surface.queryByRole('button', { name: /nesta conversa/ })).toBeNull()
    fireEvent.click(surface.getByRole('button', { name: 'Permitir' }))
    expect(onDecide).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), { behavior: 'allow' })
  })

  it('a selection with no known name says so and still shows the id in the details', () => {
    const { surface } = setup(SELECT({ browser_name: null, other_browser_names: [] }), phone)
    expect(surface.getByRole('note').textContent).toMatch(/nome deste navegador não foi confirmado/)
    if (!phone) fireEvent.click(surface.getByRole('button', { name: 'Ver detalhes' }))
    expect(surface.getByText(/device-0001/)).toBeTruthy()
  })

  it('a selection with no known name still names the others, in the same note', () => {
    const { surface } = setup(SELECT({ browser_name: null }), phone)
    expect(surface.getByRole('note').textContent).toMatch(/nome deste navegador não foi confirmado.*Outros navegadores conectados: Home Chrome\.$/)
  })

  it('a selection of the only browser has no note', () => {
    const { surface } = setup(SELECT({ other_browser_names: [] }), phone)
    expect(surface.getByText('Work Chrome')).toBeTruthy()
    expect(surface.queryByRole('note')).toBeNull()
  })

  it('an action offers the grant of the browser, with its own label and hint, and is not an account connector', () => {
    const { surface, onDecide } = setup(CLICK(), phone)
    const grant = surface.getByRole('button', { name: GRANT })
    expect(surface.getByText(HINT)).toBeTruthy()
    expect(surface.getByRole('note').textContent).toBe('Navegador: Work Chrome.')
    expect(surface.queryByText(/Conector da sua conta/)).toBeNull()
    expect(surface.queryByRole('button', { name: 'Permitir nesta conversa' })).toBeNull()
    fireEvent.click(grant)
    expect(onDecide).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), { behavior: 'allow', scope: 'session' })
  })

  it('an action the server does not let be granted (JavaScript, plan mode) has no such button', () => {
    const { surface } = setup(cardOf('javascript_tool', { text: 'document.title' }), phone)
    expect(surface.getByText('document.title')).toBeTruthy()
    expect(surface.queryByRole('button', { name: GRANT })).toBeNull()
    expect(surface.queryByText(HINT)).toBeNull()
  })

  it('an action with no known browser name says so', () => {
    const { surface } = setup(CLICK({ browser_name: null }), phone)
    expect(surface.getByRole('note').textContent).toBe('O nome do navegador em uso não foi confirmado.')
  })

  it('any other request keeps the general label and hint', () => {
    const { surface } = setup(cardOf('x', {}, {
      tool_name: 'Write', input: { file_path: 'a.txt', content: 'x' }, reason: null, allow_session: true,
      browser_name: undefined, other_browser_names: undefined,
    }), phone)
    expect(surface.getByRole('button', { name: 'Permitir nesta conversa' })).toBeTruthy()
    expect(surface.getByText('Vale só até encerrar esta conversa.')).toBeTruthy()
  })
})

describe('what a browser card says is asked', () => {
  it.each([
    ['navigate', { url: 'https://example.test/a' }, 'abrir no navegador', 'https://example.test/a'],
    ['computer', { action: 'type', text: 'hello' }, 'agir na página do navegador', 'type: hello'],
    ['computer', {}, 'agir na página do navegador', 'computer'],
    ['form_input', { ref: 'r1', value: true }, 'preencher um campo no navegador', 'true'],
    ['form_input', { ref: 'r1', value: false }, 'preencher um campo no navegador', 'false'],
    ['navigate', { url: { odd: 1 } }, 'abrir no navegador', 'navigate'],
    ['file_upload', { paths: 'x' }, 'enviar arquivo pelo navegador', 'file_upload'],
    ['file_upload', { paths: ['C:/w/a.txt', 'C:/w/b.txt'] }, 'enviar arquivo pelo navegador', 'C:/w/a.txt\nC:/w/b.txt'],
    ['browser_batch', { actions: [{ name: 'navigate', input: {} }, { name: 'javascript_tool', input: {} }] }, 'executar várias ações no navegador', 'navigate, javascript_tool'],
    ['something_new', null, 'usar o navegador', 'something_new'],
  ])('%s %j', (tool, input, verb, object) => {
    const { view } = setup(cardOf(tool, input), false)
    expect(view.container.querySelector('.v3-approval__quer').textContent).toBe(`quer ${verb}`)
    expect(view.container.querySelector('.v3-approval__object-text').textContent).toBe(object)
  })

  it('shows the invisible characters of a browser name instead of hiding them', () => {
    const { view } = setup(CLICK({ browser_name: 'Work\u202EChrome' }), false)
    expect(within(view.container).getByRole('note').textContent).not.toContain('\u202E')
  })

  it('tells what was decided once it is', () => {
    render(<PermissionCard card={{ ...SELECT(), status: 'allowed', scope: 'once' }} agentName="Claude" onDecide={vi.fn()} />)
    expect(screen.getByRole('status').textContent).toContain('Você permitiu · usar o navegador Work Chrome')
  })
})
