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

// QA phase 4: adverse sequences on the screen (a request while the detail is open, a dropped socket, out of order
// events, nested sub-agents, leaks into the thread).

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
const strip = () => screen.queryByRole('region', { name: 'Subagentes' })
const detailRegion = () => screen.queryByRole('region', { name: /^Subagente / })
const openDetailFromStrip = () => {
  fireEvent.click(agentsButton())
  fireEvent.click(within(strip()).getByRole('button', { name: /Explorar/ }))
}

describe('a request that arrives while the detail is open', () => {
  const request = (seq, extra = {}) => f('permission.request', seq, {
    id: 'perm-9', kind: 'tool', tool_name: 'Write', tool_use_id: 'tw', input: { file_path: 'c.txt', content: 'x' },
    allow_session: true, suggestions_available: false, connector: null, reason: null, ...extra,
  })

  // QA phase 4, bug 2 (fixed): the thread is hidden while a detail is open, so "Ver pedido" first closes the detail
  // and then focuses the waiting card.
  it('the pending strip stays visible and "Ver pedido" brings the card into view instead of doing nothing', async () => {
    await ready(...running)
    openDetailFromStrip()
    play(request(6, { tool_use_id: 'tw-main' }))
    expect(screen.getAllByText('1 aprovação pendente').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'Ver pedido' }))

    const wrap = thread().closest('.v3-chat-thread-wrap')
    expect(wrap.hidden).toBe(false)
    expect(document.activeElement.getAttribute('data-pending')).toBe('true')
  })
})

describe('a dropped socket and replay with the detail open', () => {
  it('keeps the detail of a known sub-agent while the socket reconnects and replays the same events', async () => {
    await ready(...running)
    openDetailFromStrip()
    expect(detailRegion()).not.toBeNull()

    act(() => lastSocket().drop())
    expect(detailRegion()).not.toBeNull()
    expect(screen.getByRole('region', { name: /^Subagente / }).querySelector('[data-tool-id="t1"]')).not.toBeNull()
  })

  // QA phase 4, bug 3 (fixed): a replayed end that lands in the same render as `replay.complete` is history, not a
  // live end to announce.
  it('a replayed history shows no announcement and no duplicate entry', async () => {
    await ready(...running, ended(6))
    expect(agentsButton()).toBeNull()
    expect(within(thread()).getAllByRole('button', { name: 'Ver subagente' })).toHaveLength(1)
    expect(screen.getAllByRole('status').map((node) => node.textContent).join('')).not.toContain('concluído')
  })
})

describe('events out of order and nesting', () => {
  it('an end that came with no start still gives a detail, readable without a description, and no row', async () => {
    const plainSpawn = f('message.assistant', 2, {
      message_id: 'm1', model: 'haiku', origin: 'live', blocks: [{ type: 'tool_use', id: P, name: 'Agent', input: {} }],
    })
    await ready(userMessage(1), plainSpawn, ended(3, { status: 'failed' }))
    expect(agentsButton()).toBeNull()
    fireEvent.click(within(thread()).getByRole('button', { name: 'Ver subagente' }))
    expect(within(detailRegion()).getByRole('heading', { level: 2 }).textContent).toBe('Subagente')
    expect(within(detailRegion()).getByText(/falh/i)).toBeTruthy()
  })

  it('a sub-agent inside a sub-agent is a second row and its call stays out of the thread', async () => {
    const INNER = 'toolu_inner'
    const innerCall = f('message.assistant', 4, {
      message_id: 'mi', model: 'haiku', origin: 'live', parent_tool_use_id: P,
      blocks: [{ type: 'tool_use', id: INNER, name: 'Agent', input: { description: 'Ler testes', subagent_type: 'Explore', prompt: 'p' } }],
    })
    const innerStarted = f('subagent.started', 5, {
      parent_tool_use_id: INNER, task_id: 'a2', description: 'Ler os testes', task_type: 'local_agent', subagent_type: 'Explore', background: false,
    })
    await ready(userMessage(1), spawn(2), started(3), innerCall, innerStarted)

    fireEvent.click(agentsButton())
    expect(strip().querySelectorAll('[data-agent-id]')).toHaveLength(2)
    expect(within(thread()).queryByText('Ler os testes', { exact: false })).toBeNull()
  })

  it('Esc with the focus on the detail body closes only the detail', async () => {
    await ready(...running)
    openDetailFromStrip()
    const body = within(detailRegion()).getByLabelText('Ações do subagente')
    fireEvent.keyDown(body, { key: 'Escape' })

    expect(detailRegion()).toBeNull()
    expect(lastSocket().sent.filter((frame) => frame.type === 'interrupt')).toHaveLength(0)
  })

  it('opening a detail, then the conversation ending, keeps the detail readable with the stopped state', async () => {
    await ready(...running)
    openDetailFromStrip()
    play(f('status', 6, { code: 'closed', reason: 'idle' }))

    expect(detailRegion()).not.toBeNull()
    expect(within(detailRegion()).getByText(/Interrompido|Parado|Encerrado/i)).toBeTruthy()
  })
})
