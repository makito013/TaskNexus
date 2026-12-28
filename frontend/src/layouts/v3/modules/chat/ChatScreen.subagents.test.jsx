import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { chatApi } from '../../../../services/chatApi.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ChatScreen from './ChatScreen.jsx'
import ChatSessionHost from './ChatSessionHost.jsx'
import { FakeWebSocket, frames, lastSocket, replayed, resetSockets } from './chatTestKit.js'

// The sub-agents on the screen (fatia 4): the header entry, the strip, the detail in three levels, the links from
// the thread and from a permission card, and the keyboard (Esc in the detail never interrupts the turn).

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
const P = 'toolu_agent'

beforeEach(() => {
  resetSockets()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(chatApi, 'openSession').mockResolvedValue({ status: 'idle' })
  vi.spyOn(chatApi, 'fetchSubagentEvents').mockResolvedValue({ events: [], last_seq: 0, has_more: false })
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const SESSIONS = { ...INERT_SESSIONS, chats: [META], graceKeys: [], loaded: true, liveAvailable: true, goTo: vi.fn(), openChat: vi.fn(), registerCreated: vi.fn(), refresh: vi.fn(), setFocusedKey: vi.fn() }
const tree = () => (
  <IslandProvider value={() => {}}>
    <ProjectsSessionsContext.Provider value={SESSIONS}>
      <ChatSessionHost activeKey={KEY}>
        <ChatScreen sessionKey={KEY} />
      </ChatSessionHost>
    </ProjectsSessionsContext.Provider>
  </IslandProvider>
)

const play = (...events) => act(() => events.forEach((event) => lastSocket().receive(event)))

async function ready(...history) {
  const view = render(tree())
  await act(async () => {})
  act(() => lastSocket().open())
  play(...history, f('replay.complete', null, { last_seq: history.length }))
  return view
}

const userMessage = (seq) => f('message.user', seq, { client_msg_id: 'c1', message_id: 'id-c1', text: 'investigue', origin: 'ui', delivery: 'sent' })
const spawn = (seq) => f('message.assistant', seq, {
  message_id: 'm1', model: 'haiku', origin: 'live',
  blocks: [{ type: 'tool_use', id: P, name: 'Agent', input: { description: 'Explorar auth', subagent_type: 'Explore', prompt: 'p' } }],
})
const started = (seq) => f('subagent.started', seq, {
  parent_tool_use_id: P, task_id: 'a1', description: 'Explorar o módulo de autenticação', task_type: 'local_agent', subagent_type: 'Explore', background: false,
})
const subCall = (seq, id = 't1', name = 'Read', input = { file_path: 'src/auth.py' }) => f('message.assistant', seq, {
  message_id: `s-${id}`, model: 'haiku', origin: 'live', parent_tool_use_id: P, blocks: [{ type: 'tool_use', id, name, input }],
})
const subResult = (seq, id = 't1') => f('tool.result', seq, { tool_use_id: id, is_error: false, summary: 'conteúdo', content: 'conteúdo do arquivo', truncated: false, parent_tool_use_id: P })
const ended = (seq, extra = {}) => f('subagent.ended', seq, { parent_tool_use_id: P, task_id: 'a1', status: 'completed', summary: 's', usage: { tool_uses: 1 }, dropped: 0, ...extra })
const running = [userMessage(1), spawn(2), started(3), subCall(4), subResult(5)]

const agentsButton = () => screen.queryByRole('button', { name: /^Subagentes: / })
const thread = () => screen.getByRole('log', { hidden: true })
const startedAs = (parent, description, seq) => f('subagent.started', seq, {
  parent_tool_use_id: parent, task_id: `task-${parent}`, description, task_type: 'local_agent', subagent_type: 'Explore', background: true, ts: 1000 + seq,
})
const rows = () => [...document.querySelectorAll('[data-agent-id]')].map((row) => row.getAttribute('data-agent-id'))
const strip = () => screen.queryByRole('region', { name: 'Subagentes' })
const composer = () => screen.getByRole('combobox', { name: 'Mensagem para o agente' })

describe('the entry of the header', () => {
  it('is not rendered with no sub-agent running, and the menu still opens the empty strip', async () => {
    await ready(userMessage(1))
    expect(agentsButton()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mais ações do chat' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Subagentes' }))
    expect(within(strip()).getByText('Nenhum subagente rodando agora.')).toBeTruthy()
    expect(within(strip()).getByText('Quando houver um rodando, ele aparece aqui. Os encerrados ficam em “Ver subagente”, na conversa.')).toBeTruthy()
  })

  it('names how many run, and toggles the strip', async () => {
    await ready(...running)
    const button = agentsButton()
    expect(button.getAttribute('aria-label')).toBe('Subagentes: 1 rodando')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(within(strip()).getByText('1 rodando')).toBeTruthy()
    fireEvent.click(button)
    expect(strip()).toBeNull()
  })

  it('goes away once the last sub-agent ended', async () => {
    await ready(...running, ended(6))
    expect(agentsButton()).toBeNull()
  })

  it('counts and lists only the ones running among many that ended', async () => {
    const pair = (index) => [
      startedAs(`toolu_old_${index}`, `Antigo ${index}`, 2 * index + 2),
      ended(2 * index + 3, { parent_tool_use_id: `toolu_old_${index}`, task_id: `task-toolu_old_${index}` }),
    ]
    await ready(userMessage(1), ...Array.from({ length: 40 }, (_, index) => pair(index)).flat(), startedAs('toolu_x', 'Varrer logs', 82), startedAs('toolu_y', 'Ler testes', 83))
    expect(agentsButton().getAttribute('aria-label')).toBe('Subagentes: 2 rodando')
    fireEvent.click(agentsButton())
    expect(rows()).toEqual(['toolu_y', 'toolu_x'])
    expect(within(strip()).getByText('2 rodando')).toBeTruthy()

    play(ended(84, { parent_tool_use_id: 'toolu_y', task_id: 'task-toolu_y' }))
    expect(rows()).toEqual(['toolu_x'])
    expect(agentsButton().getAttribute('aria-label')).toBe('Subagentes: 1 rodando')
  })

  it('counts a resumed sub-agent again, and announces its new end', async () => {
    await ready(...running, ended(6))
    const announced = () => screen.getAllByRole('status').filter((node) => node.textContent.includes('concluído')).length
    play(started(7))
    expect(agentsButton().getAttribute('aria-label')).toBe('Subagentes: 1 rodando')
    expect(announced()).toBe(0)
    play(ended(8))
    expect(agentsButton()).toBeNull()
    expect(announced()).toBe(1)
  })
})

describe('the thread and the detail', () => {
  it('keeps the tools of the sub-agent out of the thread', async () => {
    await ready(...running)
    expect(within(thread()).queryByText('src/auth.py', { exact: false })).toBeNull()
    expect(within(thread()).getByRole('button', { name: 'Ver subagente' })).toBeTruthy()
  })

  it('a sub-agent the server gave up on reads "sem resposta" in its thread chip and its detail, never as running or done', async () => {
    await ready(...running, ended(6, { status: 'unresponsive', summary: '', usage: null }))
    const chip = thread().querySelector(`[data-tool-id="${P}"] .v3-chat-chip__state`)
    expect(chip.textContent).toContain('sem resposta')
    expect(chip.textContent).not.toMatch(/em execução|feito/)
    expect(agentsButton()).toBeNull()
    fireEvent.click(within(thread()).getByRole('button', { name: 'Ver subagente' }))
    expect(within(screen.getByRole('region', { name: /^Subagente / })).getByText(/^Sem resposta/)).toBeTruthy()
  })

  it('a row opens the detail in place of the strip and the thread, and "Subagentes" goes back to the row', async () => {
    await ready(...running)
    fireEvent.click(agentsButton())
    const row = within(strip()).getByRole('button', { name: /Explorar o módulo de autenticação/ })
    expect(row.textContent).toContain('Rodando · ')
    expect(row.textContent).toContain('Explore · 1 ação')
    fireEvent.click(row)

    const detail = screen.getByRole('region', { name: 'Subagente Explorar o módulo de autenticação' })
    expect(document.activeElement).toBe(within(detail).getByRole('heading', { level: 2 }))
    expect(within(detail).getByText('Somente leitura. Você não pode parar nem responder a este subagente.')).toBeTruthy()
    expect(detail.querySelector('[data-tool-id="t1"]')).not.toBeNull()
    expect(thread().closest('.v3-chat-thread-wrap').hidden).toBe(true)
    expect(document.getElementById('v3-chat-agents-panel').hidden).toBe(true)
    expect(agentsButton().getAttribute('aria-expanded')).toBe('true')

    fireEvent.click(within(detail).getByRole('button', { name: 'Subagentes' }))
    expect(screen.queryByRole('region', { name: /^Subagente / })).toBeNull()
    expect(strip().hidden).toBe(false)
    expect(document.activeElement.getAttribute('data-agent-id')).toBe(P)
  })

  it('Esc inside the detail closes only the detail and never interrupts the running turn', async () => {
    await ready(...running)
    fireEvent.click(agentsButton())
    fireEvent.click(within(strip()).getByRole('button', { name: /Explorar/ }))
    const detail = screen.getByRole('region', { name: /^Subagente / })
    fireEvent.keyDown(within(detail).getByRole('heading', { level: 2 }), { key: 'Escape' })

    expect(screen.queryByRole('region', { name: /^Subagente / })).toBeNull()
    expect(lastSocket().sent.filter((frame) => frame.type === 'interrupt')).toHaveLength(0)
    fireEvent.keyDown(composer(), { key: 'Escape' })
    expect(lastSocket().sent.filter((frame) => frame.type === 'interrupt')).toHaveLength(1)
  })

  it('"Ver subagente" in the thread opens the detail and the way back returns the focus there, strip closed', async () => {
    await ready(...running)
    const link = within(thread()).getByRole('button', { name: 'Ver subagente' })
    fireEvent.click(link)
    const detail = screen.getByRole('region', { name: /^Subagente / })
    fireEvent.click(within(detail).getByRole('button', { name: 'Subagentes' }))

    expect(strip()).toBeNull()
    expect(document.activeElement).toBe(link)
  })

  it('the detail follows the live actions, says when nothing ran yet and counts what the ceiling left out', async () => {
    await ready(userMessage(1), spawn(2), started(3))
    fireEvent.click(within(thread()).getByRole('button', { name: 'Ver subagente' }))
    const detail = () => screen.getByRole('region', { name: /^Subagente / })
    expect(await within(detail()).findByText('Esse subagente ainda não chamou nenhuma ferramenta.')).toBeTruthy()
    play(subCall(4), f('subagent.truncated', 5, { parent_tool_use_id: P, dropped: 3 }))
    expect(detail().querySelector('[data-tool-id="t1"]')).not.toBeNull()
    expect(within(detail()).getByText('mais 3 eventos não exibidos')).toBeTruthy()
  })

  it('announces the end of a sub-agent seen live once, never the replayed ones', async () => {
    await ready(...running)
    const regions = () => screen.getAllByRole('status').map((node) => node.textContent)
    expect(regions()).not.toContain('Subagente "Explorar o módulo de autenticação" concluído.')
    play(ended(6))
    expect(regions()).toContain('Subagente "Explorar o módulo de autenticação" concluído.')
  })
})

describe('the process stopped with a sub-agent the log left running', () => {
  const processStopped = { type: 'session.state', session_key: KEY, process: 'stopped', turn: 'idle', queued: 0, background_tasks: 0 }

  it('counts and lists nobody, and the chip and the detail read "parado" with no clock and no announced end', async () => {
    await ready(...running)
    fireEvent.click(agentsButton())
    play(processStopped)
    expect(agentsButton()).toBeNull()
    expect(within(strip()).getByText('Nenhum subagente rodando agora.')).toBeTruthy()
    expect(thread().querySelector(`[data-tool-id="${P}"] .v3-chat-chip__state`).textContent).toContain('parado')
    expect(screen.getAllByRole('status').map((node) => node.textContent).join('')).not.toContain('parado')

    fireEvent.click(within(thread()).getByRole('button', { name: 'Ver subagente' }))
    expect(within(screen.getByRole('region', { name: /^Subagente / })).getByText('Parado')).toBeTruthy()
  })
})

describe('the focus when a sub-agent ends (card 423)', () => {
  const two = [userMessage(1), startedAs('toolu_a', 'Varrer A', 2), startedAs('toolu_b', 'Varrer B', 3), startedAs('toolu_c', 'Varrer C', 4)]
  const end = (id, seq) => ended(seq, { parent_tool_use_id: id, task_id: `task-${id}` })
  const row = (id) => document.querySelector(`[data-agent-id="${id}"]`)
  const focusedRow = () => document.activeElement.getAttribute('data-agent-id')
  const title = () => within(strip()).getByRole('heading', { name: 'Subagentes' })
  const menuButton = () => screen.getByRole('button', { name: 'Mais ações do chat' })
  const focus = (element) => act(() => element.focus())

  it('goes from the row that left to the next one, then the one before, then the title of the empty list', async () => {
    await ready(...two)
    fireEvent.click(agentsButton())
    expect(rows()).toEqual(['toolu_c', 'toolu_b', 'toolu_a'])
    focus(row('toolu_b'))
    play(end('toolu_b', 5))
    expect(focusedRow()).toBe('toolu_a')
    play(end('toolu_a', 6))
    expect(focusedRow()).toBe('toolu_c')
    play(end('toolu_c', 7))
    expect(within(strip()).getByText('Nenhum subagente rodando agora.')).toBeTruthy()
    expect(document.activeElement).toBe(title())
  })

  it('stays in the composer when it is there', async () => {
    await ready(...two)
    fireEvent.click(agentsButton())
    focus(row('toolu_b'))
    focus(composer())
    play(end('toolu_b', 5), end('toolu_a', 6), end('toolu_c', 7))
    expect(document.activeElement).toBe(composer())
  })

  it('is not taken by a row that had already lost it to nothing', async () => {
    await ready(...two)
    fireEvent.click(agentsButton())
    focus(row('toolu_b'))
    act(() => row('toolu_b').blur())
    play(end('toolu_b', 5))
    expect(document.activeElement).toBe(document.body)
  })

  it('goes from the header button that left to the title of the open list, or to the menu when it is closed', async () => {
    await ready(...running)
    focus(agentsButton())
    play(ended(6))
    expect(document.activeElement).toBe(menuButton())

    play(started(7))
    fireEvent.click(agentsButton())
    focus(agentsButton())
    play(ended(8))
    expect(document.activeElement).toBe(title())
  })

  it('goes from the "working" line that left to the menu, also when a shell keeps the line as plain text', async () => {
    await ready(...running, f('shell.started', 6, { task_id: 'b1', tool_use_id: 'toolu_bash', description: 'Sleep' }))
    focus(document.querySelector('.v3-chat-working__open'))
    play(ended(7))
    expect(document.querySelector('.v3-chat-working').textContent).toBe('1 shell rodando…')
    expect(document.activeElement).toBe(menuButton())
  })

  it('the detail stays open when its sub-agent ends, and the way back lands on the first row or the title', async () => {
    await ready(...two)
    const detail = () => screen.queryByRole('region', { name: /^Subagente / })
    const back = () => fireEvent.click(within(detail()).getByRole('button', { name: 'Subagentes' }))
    fireEvent.click(agentsButton())
    fireEvent.click(row('toolu_b'))
    play(end('toolu_b', 5))
    expect(within(detail()).getByText(/^Concluído/)).toBeTruthy()
    back()
    expect(focusedRow()).toBe('toolu_c')

    fireEvent.click(row('toolu_a'))
    play(end('toolu_a', 6), end('toolu_c', 7))
    back()
    expect(detail()).toBeNull()
    expect(document.activeElement).toBe(title())
  })

  it('"Recolher" with no sub-agent running gives the focus to the menu of the header', async () => {
    await ready(userMessage(1))
    fireEvent.click(menuButton())
    fireEvent.click(screen.getByRole('menuitem', { name: 'Subagentes' }))
    fireEvent.click(within(strip()).getByRole('button', { name: 'Recolher' }))
    expect(document.activeElement).toBe(menuButton())
  })
})

describe('a permission card of a sub-agent', () => {
  const request = (seq) => f('permission.request', seq, {
    id: 'perm-1', kind: 'tool', tool_name: 'Write', tool_use_id: 'tw', input: { file_path: 'c.txt', content: 'x' },
    allow_session: true, suggestions_available: false, connector: null, reason: null, agent_id: 'a1', parent_tool_use_id: P,
  })

  it('names the sub-agent in a chip that opens its detail, and the card is still decided as before', async () => {
    await ready(...running, request(6))
    const card = screen.getByRole('group', { name: 'Pedido do subagente Explorar o módulo de autenticação. Pedido de permissão' })
    const chip = within(card).getByRole('button', { name: 'Subagente: Explorar o módulo de autent…' })
    expect(within(card).getByRole('button', { name: 'Permitir' })).toBeTruthy()
    fireEvent.click(chip)
    expect(screen.getByRole('region', { name: /^Subagente / }).querySelector('[data-tool-id="tw"]')).not.toBeNull()
  })

  it('"Ver pedido" with the detail opened from the card closes the detail and focuses the card in the thread', async () => {
    await ready(...running, request(6))
    fireEvent.click(screen.getByRole('button', { name: 'Subagente: Explorar o módulo de autent…' }))
    expect(screen.getByRole('region', { name: /^Subagente / })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Ver pedido' }))

    expect(screen.queryByRole('region', { name: /^Subagente / })).toBeNull()
    expect(thread().closest('.v3-chat-thread-wrap').hidden).toBe(false)
    expect(document.activeElement.getAttribute('data-pending')).toBe('true')
  })

  it('a card of the main agent has no chip', async () => {
    await ready(userMessage(1), f('permission.request', 2, {
      id: 'perm-2', kind: 'tool', tool_name: 'Write', tool_use_id: 'tw2', input: { file_path: 'd.txt', content: 'x' },
      allow_session: true, suggestions_available: false, connector: null, reason: null,
    }))
    const card = screen.getByRole('group', { name: 'Pedido de permissão' })
    expect(within(card).queryByRole('button', { name: /^Subagente:/ })).toBeNull()
  })
})

describe('the "working" line over the composer (card 334)', () => {
  const turnEnded = (seq) => f('turn.ended', seq, { subtype: 'success', is_error: false, terminal_reason: 'end_turn' })
  const backgroundStarted = (seq, parent = P, taskId = 'a1') => f('subagent.started', seq, {
    parent_tool_use_id: parent, task_id: taskId, description: 'Varrer os logs', task_type: 'local_agent', subagent_type: 'Explore', background: true,
  })
  const workingLine = () => screen.queryByRole('button', { name: /subagentes? trabalhando…$/ })

  it('is not there in a conversation without a running sub-agent', async () => {
    await ready(...running, ended(6))
    expect(workingLine()).toBeNull()
  })

  it('stays after the main turn ended while a sub-agent works in the background, and the composer is free', async () => {
    await ready(userMessage(1), spawn(2), backgroundStarted(3), turnEnded(4))
    expect(workingLine().textContent).toBe('1 subagente trabalhando…')
    expect(composer().disabled).toBe(false)
    expect(screen.queryByRole('button', { name: 'Interromper' })).toBeNull()
  })

  it('counts every running sub-agent and opens the list', async () => {
    await ready(userMessage(1), spawn(2), backgroundStarted(3), backgroundStarted(4, 'toolu_agent_two', 'a2'), turnEnded(5))
    const line = workingLine()
    expect(line.textContent).toBe('2 subagentes trabalhando…')
    expect(line.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(line)
    expect(strip()).toBeTruthy()
    expect(workingLine().getAttribute('aria-expanded')).toBe('true')
  })

  it('goes away when the last sub-agent ends', async () => {
    await ready(userMessage(1), spawn(2), backgroundStarted(3), turnEnded(4))
    play(ended(5))
    expect(workingLine()).toBeNull()
  })

  it('closes the list on a second click, like the header button', async () => {
    await ready(userMessage(1), spawn(2), backgroundStarted(3), turnEnded(4))
    fireEvent.click(workingLine())
    fireEvent.click(workingLine())
    expect(strip()).toBeNull()
    expect(workingLine().getAttribute('aria-expanded')).toBe('false')
  })

  it('does not stick after the conversation is reset', async () => {
    await ready(userMessage(1), spawn(2), backgroundStarted(3), turnEnded(4))
    play(f('session.reset', 5))
    expect(workingLine()).toBeNull()
  })

  it('does not stick when the server says there is no process, whatever the log left open', async () => {
    await ready(userMessage(1), spawn(2), backgroundStarted(3), turnEnded(4))
    play({ type: 'session.state', session_key: KEY, process: 'stopped', turn: 'idle', queued: 0, background_tasks: 0 })
    expect(workingLine()).toBeNull()
  })
})

describe('a shell running in the background (card 339)', () => {
  const turnEnded = (seq) => f('turn.ended', seq, { subtype: 'success', is_error: false, terminal_reason: 'end_turn' })
  const shellStarted = (seq) => f('shell.started', seq, { task_id: 'b1', tool_use_id: 'toolu_bash', description: 'Sleep 20 seconds' })
  const shellEnded = (seq) => f('shell.ended', seq, { task_id: 'b1', status: 'completed' })
  const backgroundStarted = (seq) => f('subagent.started', seq, {
    parent_tool_use_id: P, task_id: 'a1', description: 'Varrer os logs', task_type: 'local_agent', subagent_type: 'Explore', background: true,
  })
  const header = () => screen.getByRole('heading', { level: 1 }).closest('header')
  const line = () => document.querySelector('.v3-chat-working')

  it('keeps the chat "Rodando" after the turn and says "1 shell rodando…" in a line that opens nothing', async () => {
    await ready(userMessage(1), shellStarted(2), turnEnded(3))
    expect(within(header()).getByText('Rodando')).toBeTruthy()
    expect(line().textContent).toBe('1 shell rodando…')
    expect(within(line()).queryByRole('button')).toBeNull()
    expect(composer().disabled).toBe(false)
  })

  it('goes back to "Parado" when the shell ends', async () => {
    await ready(userMessage(1), shellStarted(2), turnEnded(3))
    play(shellEnded(4))
    expect(line()).toBeNull()
    expect(within(header()).getByText('Parado')).toBeTruthy()
  })

  it('with a sub-agent too, the line is the button of the list and names both', async () => {
    await ready(userMessage(1), spawn(2), backgroundStarted(3), shellStarted(4), turnEnded(5))
    const button = within(line()).getByRole('button')
    expect(button.textContent).toBe('1 subagente e 1 shell rodando…')
    expect(button.getAttribute('aria-controls')).toBeTruthy()
  })

  it('does not stick when the server says there is no process', async () => {
    await ready(userMessage(1), shellStarted(2), turnEnded(3))
    play({ type: 'session.state', session_key: KEY, process: 'stopped', turn: 'idle', queued: 0, background_tasks: 0, background_shells: 0 })
    expect(line()).toBeNull()
  })
})

describe('the actions of the detail, read when it opens (card 423)', () => {
  const rowOf = ({ type, session_key: _key, seq, ts, ...payload }) => ({ seq, ts, kind: type, payload })
  const page = (events, extra = {}) => ({ events: events.map(rowOf), last_seq: 99, has_more: false, ...extra })
  const LOADING = 'Carregando ações do subagente…'
  const NONE_YET = 'Esse subagente ainda não chamou nenhuma ferramenta.'
  const NONE = 'Esse subagente não chamou nenhuma ferramenta.'
  const GONE = 'As ações deste subagente não estão disponíveis.'
  const FAILED = 'Não foi possível carregar as ações deste subagente.'
  const opened = () => screen.getByRole('region', { name: /^Subagente / })
  const chips = () => [...opened().querySelectorAll('[data-tool-id]')].map((chip) => chip.getAttribute('data-tool-id'))
  const open = () => fireEvent.click(within(thread()).getByRole('button', { name: 'Ver subagente' }))
  const settle = () => act(async () => {})
  // An answer the test gives when it wants to.
  function pending() {
    let answer
    const promise = new Promise((resolve, reject) => { answer = { resolve, reject } })
    chatApi.fetchSubagentEvents.mockReturnValueOnce(promise)
    return (kind, value) => act(async () => answer[kind](value))
  }
  const withoutInterior = [userMessage(1), spawn(2), started(3), ended(8, { usage: { tool_uses: 2 } })]

  it('says it is loading, then shows what an ended sub-agent did, and asks once', async () => {
    const answer = pending()
    await ready(...withoutInterior)
    expect(chatApi.fetchSubagentEvents).not.toHaveBeenCalled()
    open()
    expect(within(opened()).getByRole('status').textContent).toBe(LOADING)
    expect(within(opened()).getByRole('status').getAttribute('aria-busy')).toBe('true')
    expect(chatApi.fetchSubagentEvents).toHaveBeenCalledWith(KEY, P, { since: 0 })

    await answer('resolve', page([subCall(4), subResult(5), subCall(6, 't2')]))
    expect(within(opened()).queryByText(LOADING)).toBeNull()
    expect(chips()).toEqual(['t1', 't2'])
    expect(opened().querySelector('[data-tool-id="t1"] .v3-chat-chip__state').textContent).toBe('feito')
    expect(opened().querySelector('[data-tool-id="t2"] .v3-chat-chip__state').textContent).toBe('cancelado')
    expect(within(opened()).queryByRole('button', { name: 'Novas ações ↓' })).toBeNull()

    fireEvent.click(within(opened()).getByRole('button', { name: 'Subagentes' }))
    open()
    await settle()
    expect(chips()).toEqual(['t1', 't2'])
    expect(chatApi.fetchSubagentEvents).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['running', [userMessage(1), spawn(2), started(3)], NONE_YET],
    ['ended', [userMessage(1), spawn(2), started(3), ended(4, { usage: { tool_uses: 0 } })], NONE],
    ['ended after actions the log does not hold', withoutInterior, GONE],
  ])('an empty list is said only once it was read: %s', async (_label, history, text) => {
    const answer = pending()
    await ready(...history)
    open()
    for (const other of [NONE_YET, NONE, GONE]) expect(within(opened()).queryByText(other)).toBeNull()
    await answer('resolve', page([]))
    expect(within(opened()).getByText(text)).toBeTruthy()
  })

  it('a reading that failed says so, keeps the way back and is tried again with the focus on the title', async () => {
    chatApi.fetchSubagentEvents.mockRejectedValueOnce(new Error('network'))
    await ready(...withoutInterior)
    open()
    await settle()
    expect(within(opened()).getByRole('alert').textContent).toContain(FAILED)
    expect(within(opened()).getByRole('button', { name: 'Subagentes' })).toBeTruthy()
    expect(chatApi.fetchSubagentEvents).toHaveBeenCalledTimes(1)

    const answer = pending()
    const again = within(opened()).getByRole('button', { name: 'Tentar de novo' })
    act(() => again.focus())
    fireEvent.click(again)
    const title = within(opened()).getByRole('heading', { level: 2 })
    expect(document.activeElement).toBe(title)
    expect(within(opened()).getByText(LOADING)).toBeTruthy()
    await answer('resolve', page([subCall(4), subResult(5)]))
    expect(within(opened()).queryByRole('alert')).toBeNull()
    expect(chips()).toEqual(['t1'])
    expect(document.activeElement).toBe(title)
  })

  it('keeps the known chips under the notice, without the ones whose call was not read', async () => {
    chatApi.fetchSubagentEvents.mockRejectedValueOnce(new Error('network'))
    await ready(...running, subResult(6, 't_nameless'))
    open()
    expect(chips()).toEqual(['t1'])
    await settle()
    expect(within(opened()).getByRole('alert')).toBeTruthy()
    expect(chips()).toEqual(['t1'])
  })

  it('the past that arrives does not offer "Novas ações ↓" to a reader away from the end; a live action does', async () => {
    const answer = pending()
    await ready(...running)
    open()
    const body = opened().querySelector('.v3-chat-agent-detail__body')
    Object.defineProperties(body, { scrollHeight: { value: 900 }, clientHeight: { value: 200 } })
    body.scrollTop = 0
    fireEvent.scroll(body)
    await answer('resolve', page([subCall(3, 't0'), subCall(4), subResult(5)]))
    expect(chips()).toEqual(['t0', 't1'])
    expect(within(opened()).queryByRole('button', { name: 'Novas ações ↓' })).toBeNull()
    play(subCall(6, 't2'))
    expect(within(opened()).getByRole('button', { name: 'Novas ações ↓' })).toBeTruthy()
  })

  it('a tool left open stops when the sub-agent ends, or its process is gone, with the detail open', async () => {
    const state = () => opened().querySelector('[data-tool-id="t1"] .v3-chat-chip__state').textContent
    await ready(userMessage(1), spawn(2), started(3), subCall(4))
    open()
    await settle()
    expect(state()).toBe('em execução')
    play({ type: 'session.state', session_key: KEY, process: 'stopped', turn: 'idle', queued: 0, background_tasks: 0 })
    expect(state()).toBe('cancelado')
    play({ type: 'session.state', session_key: KEY, process: 'running', turn: 'idle', queued: 0, background_tasks: 0 })
    expect(state()).toBe('em execução')
    play(ended(5, { status: 'stopped' }))
    expect(state()).toBe('cancelado')
  })

  it('an opening cut short reads what the detail needs, and reads it again once the replay ends', async () => {
    chatApi.fetchSubagentEvents.mockResolvedValueOnce(page([subCall(4)]))
    render(tree())
    await settle()
    act(() => lastSocket().open())
    play(userMessage(1), spawn(2), started(3))
    expect(screen.queryByRole('button', { name: 'Ver subagente' })).toBeNull()
    expect(chatApi.fetchSubagentEvents).not.toHaveBeenCalled()
    act(() => lastSocket().drop(4429))
    open()
    await settle()
    expect(chips()).toEqual(['t1'])
    expect(chatApi.fetchSubagentEvents).toHaveBeenCalledTimes(1)

    chatApi.fetchSubagentEvents.mockResolvedValueOnce(page([subCall(4), subResult(5), subCall(6, 't2'), subResult(7, 't2')]))
    fireEvent.click(screen.getByRole('button', { name: 'Tentar agora' }))
    act(() => lastSocket().open())
    play(...replayed(KEY, ended(8, { usage: { tool_uses: 2 } })))
    await settle()
    expect(chatApi.fetchSubagentEvents).toHaveBeenCalledTimes(2)
    expect(chips()).toEqual(['t1', 't2'])
    expect(opened().querySelector('[data-tool-id="t1"] .v3-chat-chip__state').textContent).toBe('feito')
  })
})
