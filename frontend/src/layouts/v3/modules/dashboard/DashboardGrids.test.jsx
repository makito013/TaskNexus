// The "Grade de chats" widgets on the screen, with the provider, the toasts and the announcer of the shell. The client of
// the monitor is a stub over an in-memory server; the terminal and the chat socket are fakes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { monitorApi } from '../../../../services/monitorApi.js'
import ScreenReportAnnouncer from '../../components/StatusAnnouncer/ScreenReportAnnouncer.jsx'
import StatusAnnouncer from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import ToastHost from '../../components/Toast/ToastHost.jsx'
import { IslandProvider } from '../../IslandContext.jsx'
import { AttentionContext, INERT_ATTENTION } from '../../sessions/useAttention.js'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import DashboardProvider from './DashboardProvider.jsx'
import DashboardScreen from './DashboardScreen.jsx'
import { createDashboardServer, installServer, noAnswer, refusal, widget } from './dashboardFixtures.js'

const frames = vi.hoisted(() => ({ open: [] }))
vi.mock('../chat/terminal/TerminalFrame.jsx', async () => {
  const { useEffect } = await import('react')
  return {
    default: function FakeFrame({ connection }) {
      const { label } = connection
      useEffect(() => {
        frames.open.push(label)
        return () => { frames.open.splice(frames.open.indexOf(label), 1) }
      }, [label])
      return <div data-testid="terminal" data-label={label} />
    },
  }
})
vi.mock('../../../../services/chatSocket.js', () => ({ connect: () => ({ close: () => {} }) }))
vi.mock('../../../../services/workspacesApi.js', () => ({ workspacesApi: { fetchWorkspaces: async () => ({ workspaces: [] }) } }))
const runsApi = vi.hoisted(() => ({ fetchRuns: vi.fn(), retryNow: vi.fn(), ackRun: vi.fn(), cancelRun: vi.fn(), switchAgent: vi.fn(), fetchAgentOptions: vi.fn() }))
vi.mock('../../../../services/automationsApi.js', () => ({ automationsApi: runsApi }))

installDialogElementStub()

const chatRow = (key, extra = {}) => ({
  kind: 'chat', id: key, title: `Chat ${key}`, status: 'idle', origin: 'manual', agent_kind: 'claude', panel: 'chat',
  refs: { chat_session_key: key }, started_at: 1, ...extra,
})
const terminalRun = (id, extra = {}) => ({
  kind: 'run', id, title: `Run ${id}`, status: 'running', origin: 'automation', agent_kind: 'codex', panel: 'terminal',
  refs: { run_id: id, attempt_id: `att-${id}` }, started_at: 1, ...extra,
})
const processRow = (key, extra = {}) => ({
  kind: 'process', id: key, title: `Shell ${key}`, status: 'running', origin: 'manual', agent_kind: 'terminal', panel: null,
  refs: { pty_session_key: key }, started_at: 1, ...extra,
})
const grid = (id, panel_keys, overflow_keys = []) => ({ id, panel_keys, overflow_keys })
const AUTO = { origins: { projects: 1 }, workspace_keys: null }
const autoWidget = (id, extra = {}) => widget(id, { auto: AUTO, ...extra })

let server
let api
let activity
let said
let observer
let goTo
let requests
let search = ''
let replace
let saved = []

function Shell() {
  const [report, setReport] = useState(null)
  return (
    <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, goTo }}>
      <AttentionContext.Provider value={{ ...INERT_ATTENTION, items: requests }}>
      <IslandProvider value={setReport}>
        <StatusAnnouncer>
          <ScreenReportAnnouncer report={report} />
          <ToastHost>
            <DashboardProvider>
              <main className="v3-shell__screen"><DashboardScreen search={search} replace={replace} /></main>
            </DashboardProvider>
          </ToastHost>
        </StatusAnnouncer>
      </IslandProvider>
      </AttentionContext.Provider>
    </ProjectsSessionsContext.Provider>
  )
}

const advance = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const nextRead = () => advance(3000)
const settle = async () => { for (let step = 0; step < 6; step += 1) await advance(300) }
const answer = async () => structuredClone({ ...activity, generated_at: 1 })

async function open(layouts, initial = { rows: [], grids: [] }) {
  server = createDashboardServer(...layouts)
  api = installServer(vi, monitorApi, server)
  server.saved = saved
  activity = initial
  api.fetchActivity.mockImplementation(answer)
  render(<Shell />)
  const region = document.querySelector('.v3-status-announcer')
  said = []
  observer = new MutationObserver(() => { if (region.textContent) said.push(region.textContent) })
  observer.observe(region, { childList: true, characterData: true, subtree: true })
  await advance()
  await advance(1)
}

const press = (node) => act(async () => { node.focus(); fireEvent.click(node) })
const button = (name) => screen.getByRole('button', { name })
const widgetOf = (name) => screen.getByRole('heading', { level: 2, name }).closest('li')
const panelTitles = (name) => [...widgetOf(name).querySelectorAll('.v3-mon-panel__title')].map((node) => node.textContent)
const toasts = () => [...document.querySelectorAll('.v3-toast__text')].map((node) => node.textContent)
const heard = () => said.join(' | ')

beforeEach(() => {
  vi.useFakeTimers()
  resetDialogElementStubState()
  frames.open.length = 0
  goTo = vi.fn()
  requests = []
})
afterEach(() => {
  observer?.disconnect()
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Dashboard grids: panels', () => {
  it('shows the computed panels of each grid, with one activity read, never only the pinned ones', async () => {
    await open(
      [autoWidget('a', { auto: { origins: { automations: 1 }, workspace_keys: null } }), autoWidget('p')],
      { rows: [terminalRun('r1'), chatRow('c1')], grids: [grid('a', ['r1']), grid('p', ['c1'])] },
    )
    expect(panelTitles('Grade a')).toEqual(['Run r1'])
    expect(panelTitles('Grade p')).toEqual(['Chat c1'])
    expect(api.fetchActivity).toHaveBeenCalledTimes(1)
    expect(api.fetchActivity).toHaveBeenCalledWith({ source: 'dashboard', workspaceKey: null })
  })

  it('a manual terminal is a compact card with "Abrir"; a stopped one does not say "Aberto"', async () => {
    await open([autoWidget('a')], { rows: [processRow('t1', { status: 'stopped' })], grids: [grid('a', ['t1'])] })
    expect(panelTitles('Grade a')).toEqual(['Shell t1'])
    expect(within(widgetOf('Grade a')).queryByText('Aberto')).toBeNull()
    expect(within(widgetOf('Grade a')).getByText('Parado')).toBeTruthy()
    await press(button('Abrir Shell t1'))
    expect(goTo).toHaveBeenCalledWith('/projects/chat/t1')
    expect(frames.open).toEqual([])
  })

  it('says loading, failed with a retry, and the two empty texts', async () => {
    server = createDashboardServer(autoWidget('a'), widget('m'))
    api = installServer(vi, monitorApi, server)
    const read = vi.spyOn(monitorApi, 'fetchActivity').mockRejectedValueOnce(noAnswer())
    activity = { rows: [], grids: [grid('a', []), grid('m', [])] }
    read.mockImplementation(answer)
    render(<Shell />)
    await advance()
    await advance(1)
    expect(document.querySelector('.v3-status-announcer').textContent).toContain('Não consegui carregar a grade.')
    expect(within(widgetOf('Grade a')).getByText('Não consegui carregar a grade.')).toBeTruthy()
    await press(within(widgetOf('Grade a')).getByRole('button', { name: 'Tentar de novo' }))
    await advance()
    expect(within(widgetOf('Grade a')).getByText('Nada por aqui ainda. O próximo chat aberto entra sozinho.')).toBeTruthy()
    expect(within(widgetOf('Grade m')).getByText('Nenhum chat nesta grade.')).toBeTruthy()
  })

  it('a collapsed grid connects nothing, and expands again', async () => {
    await open([autoWidget('a')], { rows: [terminalRun('r1')], grids: [grid('a', ['r1'])] })
    expect(frames.open).toEqual(['Run r1'])
    await press(button('Recolher grade Grade a'))
    expect(frames.open).toEqual([])
    await press(button('Expandir grade Grade a'))
    expect(frames.open).toEqual(['Run r1'])
  })
})

describe('Dashboard grids: terminals', () => {
  const twoGrids = { rows: [terminalRun('r1'), terminalRun('r2')], grids: [grid('a', ['r1', 'r2']), grid('b', ['r1'])] }

  it('the same terminal in two grids has one reader, and "Mostrar aqui" moves it', async () => {
    await open([autoWidget('a'), autoWidget('b')], twoGrids)
    expect(frames.open).toEqual(['Run r1', 'Run r2'])
    expect(within(widgetOf('Grade b')).getByText('Este terminal está aberto na grade “Grade a”.')).toBeTruthy()
    await press(button('Mostrar Run r1 aqui'))
    expect(frames.open).toEqual(['Run r2', 'Run r1'])
    expect(within(widgetOf('Grade b')).getByTestId('terminal')).toBeTruthy()
    expect(within(widgetOf('Grade a')).getByText('Este terminal está aberto na grade “Grade b”.')).toBeTruthy()
    expect(document.activeElement.textContent).toBe('Run r1')
    await press(button('Mostrar Run r1 aqui'))
    await press(button('Mostrar Run r1 aqui'))
    expect(document.activeElement.textContent).toBe('Run r1')
  })

  it('the phone connects one terminal in the whole screen', async () => {
    vi.stubGlobal('matchMedia', (query) => ({
      matches: query === '(max-width: 767px)', addEventListener: () => {}, removeEventListener: () => {},
    }))
    await open([autoWidget('a'), autoWidget('b')], {
      rows: [terminalRun('r1'), terminalRun('r2')], grids: [grid('a', ['r1']), grid('b', ['r2'])],
    })
    expect(frames.open).toEqual([])
    await press(screen.getAllByRole('button', { name: 'Tocar para conectar' })[0])
    expect(frames.open).toEqual(['Run r1'])
    await press(screen.getByRole('button', { name: 'Tocar para conectar' }))
    expect(frames.open).toEqual(['Run r2'])
  })
})

describe('Dashboard grids: taking out', () => {
  const pinned = [{ kind: 'chat', ref: { chat_session_key: 'c1' } }]

  it('"Tirar" removes at once, even with a read in flight, and "Desfazer" pins what was there', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1', 'c2'])] })
    let late
    api.fetchActivity.mockImplementationOnce(() => new Promise((resolve) => { late = resolve }))
    await nextRead() // this read stays in flight
    const stale = await answer()
    api.fetchActivity.mockImplementation(() => new Promise(() => {}))
    await press(button('Tirar Chat c1 da grade'))
    expect(api.unpinGrid).toHaveBeenCalledWith('a', ['c1'])
    expect(panelTitles('Grade a')).toEqual(['Chat c2'])
    await act(async () => late(stale))
    expect(panelTitles('Grade a')).toEqual(['Chat c2'])
    expect(toasts()).toContain('“Chat c1” saiu da grade.')

    api.fetchActivity.mockImplementation(answer)
    await press(button('Desfazer'))
    await advance()
    expect(api.pinGrid).toHaveBeenCalledWith('a', pinned, { overflow: true })
    expect(panelTitles('Grade a')).toContain('Chat c1')
    await settle()
    expect(heard()).toContain('“Chat c1” voltou para a grade.')
    expect(heard()).not.toContain('entrou na grade')
    expect(heard()).not.toContain('foi encerrado')
  })

  it('a refused "Desfazer" is offered again', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1')], grids: [grid('a', ['c1'])] })
    await press(button('Tirar Chat c1 da grade'))
    api.pinGrid.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 409, code: 'too_many_panels' }))
    await press(button('Desfazer'))
    await advance()
    expect(toasts()).toContain('Não consegui trazer “Chat c1” de volta. Tente de novo.')
    expect(button('Desfazer')).toBeTruthy()
  })

  it('"Desfazer" of a grid that is gone says so and is not offered again', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1')], grids: [grid('a', ['c1'])] })
    await press(button('Tirar Chat c1 da grade'))
    server.rows = []
    await press(button('Desfazer'))
    await advance()
    expect(toasts()).toContain('Esta grade não está mais no Dashboard.')
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
  })

  it('a panel that leaves by itself does not drop the focus on the page', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1')], grids: [grid('a', ['c1'])] })
    screen.getByRole('button', { name: 'Tirar Chat c1 da grade' }).focus()
    activity = { rows: [], grids: [grid('a', [])] }
    await nextRead()
    expect(document.activeElement.textContent).toBe('Grade a')
  })

  it('a manual grid hides what the list no longer pins', async () => {
    await open([widget('m', { panels: pinned })], { rows: [chatRow('c1')], grids: [grid('m', ['c1'])] })
    api.fetchActivity.mockImplementation(() => new Promise(() => {}))
    await press(button('Tirar Chat c1 da grade'))
    expect(panelTitles('Grade m')).toEqual([])
  })

  it('"Sem espaço" lists who has no seat, with who is waiting, and takes one out', async () => {
    await open([autoWidget('a')], {
      rows: [chatRow('c1'), chatRow('c2', { status: 'awaiting_permission' })], grids: [grid('a', ['c1'], ['c2'])],
    })
    expect(within(widgetOf('Grade a')).getByText('1 esperando você')).toBeTruthy()
    await press(button('Sem espaço (1)'))
    const row = within(widgetOf('Grade a')).getByText('Chat c2').closest('li')
    expect(row.textContent).toContain('Chat · Precisa de você')
    await press(button('Tirar Chat c2 da grade'))
    expect(api.unpinGrid).toHaveBeenCalledWith('a', ['c2'])
  })

  it('"Tirar encerrados" takes every ended run in batches of 12', async () => {
    const ids = Array.from({ length: 14 }, (_, index) => `r${index}`)
    await open([autoWidget('a')], {
      rows: ids.map((id) => terminalRun(id, { status: 'succeeded', panel: 'chat', refs: { run_id: id } })),
      grids: [grid('a', ids.slice(0, 12), ids.slice(12))],
    })
    await press(button('Tirar encerrados (14)'))
    expect(api.unpinGrid.mock.calls.map(([, keys]) => keys.length)).toEqual([12, 2])
    expect(toasts()).toContain('14 chats saíram da grade.')
  })
})

describe('Dashboard grids: announcements', () => {
  it('says what enters on the next read, not the first one nor a seat taken from the tray', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1'], ['c2'])] })
    activity = { rows: activity.rows, grids: [grid('a', ['c1', 'c2'])] }
    await nextRead()
    await settle()
    expect(heard()).not.toContain('entrou')

    activity = { rows: [...activity.rows, chatRow('c3')], grids: [grid('a', ['c1', 'c2', 'c3'])] }
    await nextRead()
    await settle()
    expect(panelTitles('Grade a')).toEqual(['Chat c1', 'Chat c2', 'Chat c3'])
    expect(heard()).toContain('“Chat c3” entrou na grade “Grade a”.')

    activity = { rows: [...activity.rows, chatRow('c4'), chatRow('c5')], grids: [grid('a', ['c1', 'c2', 'c3', 'c4', 'c5'])] }
    await nextRead()
    await settle()
    expect(heard()).toContain('2 chats entraram na grade “Grade a”.')
  })

  it('says that a chat ended and left the grid, unless the grid was edited elsewhere', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1', 'c2'])] })
    activity = { rows: [chatRow('c2')], grids: [grid('a', ['c2'])] }
    await nextRead()
    await settle()
    expect(heard()).toContain('“Chat c1” foi encerrado e saiu da grade.')

    server.rows[0] = { ...server.rows[0], removed_keys: ['c2'], revision: 2 }
    activity = { rows: [], grids: [grid('a', [])] }
    await nextRead()
    await settle()
    expect(heard()).not.toContain('“Chat c2” foi encerrado')
  })
})

describe('Dashboard grids: create and configure', () => {
  it('creates a grid with the checked origins as a list', async () => {
    await open([])
    await press(button('Adicionar'))
    await press(button('Grade de chats'))
    expect(screen.getByText('Sem nada marcado, você escolhe os chats um a um.')).toBeTruthy()
    await press(screen.getByRole('checkbox', { name: 'Chats de Projetos' }))
    await press(screen.getByRole('checkbox', { name: 'Execuções de automações' }))
    await press(button('Criar grade'))
    expect(api.createGrid).toHaveBeenCalledWith({
      source: 'dashboard', name: 'Grade 1', kind: 'chat_grid', auto: { origins: ['automations', 'projects'] },
    })
  })

  const configure = async () => {
    await press(button('Opções de Grade a'))
    await press(screen.getByRole('menuitem', { name: 'Configurar' }))
  }

  it('"Configurar" sends only what changed, with the folders of the grid', async () => {
    await open([autoWidget('a', { auto: { origins: { projects: 1 }, workspace_keys: ['acme'] } })])
    await configure()
    fireEvent.change(screen.getByLabelText('Nome da grade'), { target: { value: 'Time' } })
    await press(button('Salvar'))
    expect(api.updateGrid).toHaveBeenLastCalledWith('a', { name: 'Time' })

    await press(button('Opções de Time'))
    await press(screen.getByRole('menuitem', { name: 'Configurar' }))
    await press(screen.getByRole('checkbox', { name: 'Execuções de automações' }))
    await press(button('Salvar'))
    expect(api.updateGrid).toHaveBeenLastCalledWith('a', { auto: { origins: ['automations', 'projects'], workspace_keys: ['acme'] } })

    await press(button('Opções de Time'))
    await press(screen.getByRole('menuitem', { name: 'Configurar' }))
    await press(screen.getByRole('checkbox', { name: 'Execuções de automações' }))
    await press(screen.getByRole('checkbox', { name: 'Chats de Projetos' }))
    await press(button('Salvar'))
    expect(api.updateGrid).toHaveBeenLastCalledWith('a', { auto: null })
  })

  it('a field nobody touched never undoes an edit made elsewhere meanwhile', async () => {
    await open([autoWidget('a')])
    await configure()
    server.rows[0] = { ...server.rows[0], revision: 2, auto: { origins: { projects: 1, automations: 2 }, workspace_keys: null } }
    await advance(7000)
    fireEvent.change(screen.getByLabelText('Nome da grade'), { target: { value: 'Time' } })
    await press(button('Salvar'))
    expect(api.updateGrid).toHaveBeenLastCalledWith('a', { name: 'Time' })
  })

  it('a save that fails keeps the dialog open and says it', async () => {
    await open([autoWidget('a')])
    await configure()
    api.updateGrid.mockRejectedValueOnce(Object.assign(new Error('x'), { status: 400, code: 'validation_error' }))
    fireEvent.change(screen.getByLabelText('Nome da grade'), { target: { value: 'Time' } })
    await press(button('Salvar'))
    expect(screen.getByRole('dialog', { name: 'Configurar grade' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Não consegui salvar a grade. Tente de novo.')
  })
})

describe('Dashboard grids: adding by hand', () => {
  // The read of the dialogs answers with everything open; the poll keeps answering `activity`.
  const withCandidates = (rows) => api.fetchActivity.mockImplementation(async ({ includeAll }) => (
    includeAll ? { rows: structuredClone(rows), grids: [], open_keys: rows.map((row) => row.refs.chat_session_key ?? row.id) } : answer()
  ))
  const openPicker = async () => {
    await press(within(widgetOf('Grade m')).getByRole('button', { name: 'Adicionar chats' }))
    await advance()
  }

  it('"Adicionar chats" searches, marks who is already there and pins what was chosen', async () => {
    const rows = [chatRow('c1'), chatRow('c2'), processRow('t1')]
    await open([widget('m')], { rows: [], grids: [grid('m', [])] })
    withCandidates(rows)
    await openPicker()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar por chat ou projeto' }), { target: { value: 'nothing' } })
    expect(screen.getByText('Nenhum chat ou projeto com esse nome.')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Buscar por chat ou projeto' }), { target: { value: '' } })
    await press(screen.getByRole('checkbox', { name: /Chat c1/ }))
    await press(screen.getByRole('checkbox', { name: /Shell t1/ }))
    await press(button('Adicionar (2)'))
    expect(api.pinGrid).toHaveBeenCalledWith('m', [
      { kind: 'chat', ref: { chat_session_key: 'c1' } }, { kind: 'process', ref: { pty_session_key: 't1' } },
    ], { overflow: true })
    expect(screen.queryByRole('dialog')).toBeNull()

    await press(button('Opções de Grade m'))
    await press(screen.getByRole('menuitem', { name: 'Adicionar chats' }))
    await advance()
    expect(screen.getByRole('checkbox', { name: /Chat c1/ }).disabled).toBe(true)
    expect(screen.getByRole('checkbox', { name: /Chat c1/ }).closest('label').textContent).toContain('Já está na grade')
  })

  it('says before confirming who will find no seat', async () => {
    const seated = Array.from({ length: 12 }, (_, index) => `c${index}`)
    await open([widget('m', { panels: seated.map((key) => ({ kind: 'chat', ref: { chat_session_key: key } })) })], {
      rows: seated.map((key) => chatRow(key)), grids: [grid('m', seated)],
    })
    withCandidates([chatRow('extra')])
    await press(button('Opções de Grade m'))
    await press(screen.getByRole('menuitem', { name: 'Adicionar chats' }))
    await advance()
    await press(screen.getByRole('checkbox', { name: /Chat extra/ }))
    expect(screen.getByText('1 vai para Sem espaço.')).toBeTruthy()
  })

  it('a read that fails can be tried again, and nothing open says so', async () => {
    await open([widget('m')], { rows: [], grids: [grid('m', [])] })
    api.fetchActivity.mockImplementation(async () => { throw noAnswer() })
    await openPicker()
    const dialog = screen.getByRole('dialog', { name: 'Adicionar chats' })
    expect(within(dialog).getByText('Não consegui carregar os chats.')).toBeTruthy()
    withCandidates([])
    await press(within(dialog).getByRole('button', { name: 'Tentar de novo' }))
    await advance()
    expect(within(dialog).getByText('Nenhum chat aberto agora.')).toBeTruthy()
  })

  it('"Configurar" lists who was taken out and brings one back', async () => {
    await open([autoWidget('a', { removed_keys: ['c1', 'gone'] })], { rows: [], grids: [grid('a', [])] })
    withCandidates([chatRow('c1')])
    await press(button('Opções de Grade a'))
    await press(screen.getByRole('menuitem', { name: 'Configurar' }))
    await advance()
    expect(screen.getByRole('heading', { name: 'Tirados desta grade (1)' })).toBeTruthy()
    await press(button('Voltar Chat c1 para a grade'))
    await advance()
    expect(api.pinGrid).toHaveBeenCalledWith('a', [{ kind: 'chat', ref: { chat_session_key: 'c1' } }], { overflow: true })
    expect(screen.queryByRole('button', { name: 'Voltar Chat c1 para a grade' })).toBeNull()
    const dialog = screen.getByRole('dialog', { name: 'Configurar grade' })
    expect(document.activeElement.textContent).toBe('“Chat c1” voltou para a grade.')
    expect(dialog.contains(document.activeElement)).toBe(true)
  })
})

describe('Dashboard grids: swapping and waiting', () => {
  it('"Trocar por um painel" asks which one leaves and sends both keys', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1'], ['c2'])] })
    await press(button('Sem espaço (1)'))
    await press(button('Trocar Chat c2 por um painel'))
    await press(button('Tirar Chat c1 da tela e mostrar Chat c2'))
    expect(api.swapGrid).toHaveBeenCalledWith('a', 'c2', 'c1')
    await settle()
    expect(heard()).toContain('“Chat c2” entrou no lugar de “Chat c1”, que foi para Sem espaço.')
  })

  it('"Cancelar" of the swap gives the focus back to the button that asked', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1'], ['c2'])] })
    await press(button('Sem espaço (1)'))
    await press(button('Trocar Chat c2 por um painel'))
    await press(button('Cancelar'))
    expect(document.activeElement).toBe(button('Trocar Chat c2 por um painel'))
  })

  it('a terminal that finds the terminals full only trades with a terminal', async () => {
    const runs = Array.from({ length: 7 }, (_, index) => terminalRun(`r${index}`))
    await open([autoWidget('a')], {
      rows: [chatRow('c1'), ...runs],
      grids: [grid('a', ['c1', ...runs.slice(0, 6).map((row) => row.id)], ['r6'])],
    })
    await press(button('Sem espaço (1)'))
    await press(button('Trocar Run r6 por um painel'))
    expect(screen.queryByRole('button', { name: 'Tirar Chat c1 da tela e mostrar Run r6' })).toBeNull()
    expect(button('Tirar Run r0 da tela e mostrar Run r6')).toBeTruthy()
  })

  it('a run waiting for a new attempt has "Retentar agora"', async () => {
    runsApi.fetchRuns.mockResolvedValue({
      runs: [{ id: 'r1', status: 'waiting_retry', automation_name: 'Nightly', attempt_count: 1, retry_max: 2 }], summary: null,
    })
    runsApi.retryNow.mockResolvedValue({})
    await open([autoWidget('a')], { rows: [terminalRun('r1', { status: 'waiting_retry' })], grids: [grid('a', ['r1'])] })
    await advance()
    expect(within(widgetOf('Grade a')).getByText(/Tentativa 2 de 3/)).toBeTruthy()
    await press(button('Retentar agora a execução de Nightly'))
    expect(runsApi.retryNow).toHaveBeenCalledWith('r1')
  })
})

const fullReadOf = (rows) => api.fetchActivity.mockImplementation(async ({ includeAll }) => (
  includeAll ? { rows: structuredClone(rows), grids: [], open_keys: rows.map((row) => row.id) } : answer()
))
const openMenuItem = async (grid, item) => {
  await press(button(`Opções de ${grid}`))
  await press(screen.getByRole('menuitem', { name: item }))
  await advance()
}
// The answer of an add that stored nothing (`gone`) or left the new ones waiting.
const pinAnswer = ({ waiting = [], gone = false } = {}) => api.pinGrid.mockImplementationOnce(async (id, panels) => {
  const row = server.rows.find((item) => item.id === id)
  const written = gone ? { layout: row, layouts: server.rows } : await server.pinGrid(id, panels)
  return structuredClone({ ...written, waiting_keys: waiting })
})

describe('Dashboard grids: what the screen says about a write', () => {
  const oneChat = { rows: [chatRow('c1')], grids: [grid('a', ['c1'])] }

  it('two presses on "Tirar" take the panel out once, with one "Desfazer"', async () => {
    await open([autoWidget('a')], oneChat)
    const remove = button('Tirar Chat c1 da grade')
    await act(async () => { fireEvent.click(remove); fireEvent.click(remove) })
    await advance()
    expect(api.unpinGrid).toHaveBeenCalledTimes(1)
    expect(toasts()).toEqual(['“Chat c1” saiu da grade.'])
  })

  it.each([
    ['found no seat', { waiting: ['c1'] }, '“Chat c1” voltou para Sem espaço: a grade está cheia.'],
    ['had ended', { gone: true }, '“Chat c1” já foi encerrado e não voltou para a grade.'],
  ])('"Desfazer" of a chat that %s says it, never that it is back', async (_label, outcome, text) => {
    await open([autoWidget('a')], oneChat)
    await press(button('Tirar Chat c1 da grade'))
    pinAnswer(outcome)
    await press(button('Desfazer'))
    await settle()
    expect(toasts()).toContain(text)
    expect(heard()).not.toContain('voltou para a grade')
  })

  it.each([
    ['found no seat', { waiting: ['c1'] }, '1 chat adicionado à grade. 1 foi para Sem espaço: a grade está cheia.'],
    ['had ended', { gone: true }, 'Esse chat já foi encerrado e não foi adicionado.'],
  ])('adding a chat that %s says it', async (_label, outcome, text) => {
    await open([widget('m')], { rows: [], grids: [grid('m', [])] })
    fullReadOf([chatRow('c1')])
    await openMenuItem('Grade m', 'Adicionar chats')
    await press(screen.getByRole('checkbox', { name: /Chat c1/ }))
    pinAnswer(outcome)
    await press(button('Adicionar (1)'))
    await settle()
    expect(`${heard()} ${toasts().join(' ')}`).toContain(text)
  })

  it('"Voltar para a grade" takes the old "Desfazer" away, and keeps the one of what is still out', async () => {
    const ids = ['c1', 'c2']
    await open([autoWidget('a')], {
      rows: ids.map((id) => chatRow(id, { status: 'idle' })), grids: [grid('a', ids)],
    })
    await press(button('Tirar Chat c1 da grade'))
    await press(button('Tirar Chat c2 da grade'))
    fullReadOf(ids.map((id) => chatRow(id)))
    await openMenuItem('Grade a', 'Configurar')
    await press(button('Voltar Chat c1 para a grade'))
    await advance()
    expect(toasts()).toEqual(['“Chat c2” saiu da grade.'])
  })

  it('a refused "Tirar" says it and offers no "Desfazer"', async () => {
    await open([autoWidget('a')], oneChat)
    api.unpinGrid.mockRejectedValueOnce(refusal(409, 'x'))
    await press(button('Tirar Chat c1 da grade'))
    expect(toasts()).toEqual(['Não consegui tirar. Tente de novo.'])
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
  })

  it('a second batch refused offers back only what left', async () => {
    const ids = Array.from({ length: 14 }, (_, index) => `r${index}`)
    await open([autoWidget('a')], {
      rows: ids.map((id) => terminalRun(id, { status: 'succeeded', panel: 'chat', refs: { run_id: id } })),
      grids: [grid('a', ids.slice(0, 12), ids.slice(12))],
    })
    api.unpinGrid.mockImplementationOnce((...args) => server.unpinGrid(...args)).mockRejectedValueOnce(refusal(409, 'x'))
    await press(button('Tirar encerrados (14)'))
    expect(toasts()).toEqual(['12 chats saíram da grade.', 'Não consegui tirar. Tente de novo.'])
  })

  it('a refused swap says it, and nothing about a trade', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1'], ['c2'])] })
    await press(button('Sem espaço (1)'))
    await press(button('Trocar Chat c2 por um painel'))
    api.swapGrid.mockRejectedValueOnce(refusal(409, 'swap_unavailable'))
    await press(button('Tirar Chat c1 da tela e mostrar Chat c2'))
    await settle()
    expect(toasts()).toContain('Não consegui trocar. Tente de novo.')
    expect(heard()).not.toContain('entrou no lugar')
  })

  const addOne = async () => {
    await open([widget('m')], { rows: [], grids: [grid('m', [])] })
    fullReadOf([chatRow('c1')])
    await openMenuItem('Grade m', 'Adicionar chats')
    await press(screen.getByRole('checkbox', { name: /Chat c1/ }))
  }

  it('a refused add stays in the dialog with the reason', async () => {
    await addOne()
    api.pinGrid.mockRejectedValueOnce(refusal(409, 'too_many_panels'))
    await press(button('Adicionar (1)'))
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('Não consegui adicionar. Tente de novo.')
  })

  it('adding to a grid deleted elsewhere is said, although the dialog leaves with it', async () => {
    await addOne()
    server.rows = []
    await press(button('Adicionar (1)'))
    await advance()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(toasts()).toContain('Esta grade não está mais no Dashboard.')
  })
})

describe('Dashboard grids: "Tirados desta grade"', () => {
  const configureA = async () => open([autoWidget('a', { removed_keys: ['c1'] })], { rows: [], grids: [grid('a', [])] })

  it('a read that fails says so and can be tried again', async () => {
    await configureA()
    api.fetchActivity.mockImplementation(async () => { throw noAnswer() })
    await openMenuItem('Grade a', 'Configurar')
    const dialog = screen.getByRole('dialog', { name: 'Configurar grade' })
    expect(within(dialog).getByText('Não consegui carregar os tirados desta grade.')).toBeTruthy()
    fullReadOf([chatRow('c1')])
    await press(within(dialog).getByRole('button', { name: 'Tentar de novo' }))
    await advance()
    expect(screen.getByRole('heading', { name: 'Tirados desta grade (1)' })).toBeTruthy()
  })

  it('a restore that fails after the dialog closed is still said', async () => {
    await configureA()
    fullReadOf([chatRow('c1')])
    await openMenuItem('Grade a', 'Configurar')
    let fail
    api.pinGrid.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    await press(button('Voltar Chat c1 para a grade'))
    await press(button('Cancelar'))
    await act(async () => fail(refusal(409, 'too_many_panels')))
    await advance()
    expect(toasts()).toContain('Não consegui trazer “Chat c1” de volta. Tente de novo.')
  })
})

describe('Dashboard grids: who waits in "Sem espaço"', () => {
  it('counts what "Esperando você" lists: a manual terminal, a question and the terminal of a run', async () => {
    requests = ['t1', 'c2', 'automation:att-r1'].map((key) => ({ id: `chat:${key}`, type: 'request' }))
    requests.push({ id: 'chat:c3', type: 'done' })
    await open([autoWidget('a')], {
      rows: [processRow('t1'), chatRow('c2'), terminalRun('r1'), chatRow('c3'), chatRow('c4')],
      grids: [grid('a', [], ['t1', 'c2', 'r1', 'c3', 'c4'])],
    })
    expect(within(widgetOf('Grade a')).getByText('3 esperando você')).toBeTruthy()
  })
})

describe('Dashboard grids: phone', () => {
  it('the name of a grid takes its own line, so it never breaks letter by letter', async () => {
    await open([autoWidget('a')])
    expect(widgetOf('Grade a').querySelector('.v3-dash-widget__head--grid .v3-dash-widget__title')).toBeTruthy()
    const css = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'Dashboard.css'), 'utf8')
    expect(css).toMatch(/@media \(max-width: 767px\) \{\s*\.v3-dash-widget__head--grid \{\s*flex-wrap: wrap;\s*\}\s*\.v3-dash-widget__head--grid \.v3-dash-widget__title \{\s*flex-basis: 100%;/)
  })
})

describe('Dashboard grids: what this device changes and what the others change', () => {
  it('"Desfazer" shows the chat at once and is no arrival; the next arrival is said again', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1', 'c2'])] })
    await press(button('Tirar Chat c1 da grade'))
    activity = { rows: [chatRow('c2')], grids: [grid('a', ['c2'])] }
    await nextRead()
    await settle()
    expect(panelTitles('Grade a')).toEqual(['Chat c2'])

    activity = { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1', 'c2'])] }
    await press(button('Desfazer'))
    await advance() // no poll in between: the write reads the activity again
    expect(panelTitles('Grade a')).toEqual(['Chat c1', 'Chat c2'])
    await settle()
    expect(heard()).not.toContain('entrou na grade')

    activity = { rows: [...activity.rows, chatRow('c3')], grids: [grid('a', ['c1', 'c2', 'c3'])] }
    await nextRead()
    await settle()
    expect(heard()).toContain('“Chat c3” entrou na grade “Grade a”.')
  })

  it('a run that leaves by age is not a chat that ended', async () => {
    await open([autoWidget('a')], { rows: [terminalRun('r1'), chatRow('c1')], grids: [grid('a', ['r1', 'c1'])] })
    activity = { rows: [chatRow('c1')], grids: [grid('a', ['c1'])] }
    await nextRead()
    await settle()
    expect(heard()).not.toContain('foi encerrado')
  })

  it('a collapsed grid gives its terminal to the other one that shows it', async () => {
    await open([autoWidget('a'), autoWidget('b')], { rows: [terminalRun('r1')], grids: [grid('a', ['r1']), grid('b', ['r1'])] })
    await press(button('Recolher grade Grade a'))
    expect(within(widgetOf('Grade b')).getByTestId('terminal')).toBeTruthy()
    expect(frames.open).toEqual(['Run r1'])
  })

  it('a read that fails after a good one keeps the panels and says it, until one works', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1')], grids: [grid('a', ['c1'])] })
    const stale = () => within(widgetOf('Grade a')).queryByText('A última atualização falhou. Tentando de novo…')
    expect(stale()).toBeNull()
    api.fetchActivity.mockRejectedValueOnce(noAnswer())
    await nextRead()
    expect(stale()).toBeTruthy()
    expect(panelTitles('Grade a')).toEqual(['Chat c1'])
    await nextRead()
    expect(stale()).toBeNull()
  })

  it('"Tirar" and the swap of a grid deleted elsewhere say that it is gone', async () => {
    const full = { rows: [chatRow('c1'), chatRow('c2')], grids: [grid('a', ['c1'], ['c2']), grid('b', ['c1'], ['c2'])] }
    await open([autoWidget('a'), autoWidget('b')], full)
    await press(within(widgetOf('Grade b')).getByRole('button', { name: 'Sem espaço (1)' }))
    await press(button('Trocar Chat c2 por um painel'))
    server.rows = server.rows.filter((row) => row.id !== 'a')
    await press(within(widgetOf('Grade a')).getByRole('button', { name: 'Tirar Chat c1 da grade' }))
    await advance()
    expect(toasts()).toEqual(['Esta grade não está mais no Dashboard.'])

    server.rows = []
    await press(button('Tirar Chat c1 da tela e mostrar Chat c2'))
    await advance()
    expect(toasts()).toEqual(['Esta grade não está mais no Dashboard.', 'Esta grade não está mais no Dashboard.'])
  })
})

describe('Dashboard grids: what the panels of the monitor do', () => {
  it('"Abrir completo" opens the chat and "Ver o que foi negado" opens the run', async () => {
    const denied = terminalRun('r1', {
      status: 'succeeded', panel: 'chat', refs: { run_id: 'r1', chat_session_key: 'k1' }, warnings: [{ code: 'tools_denied' }],
    })
    await open([autoWidget('a')], { rows: [chatRow('c1'), denied], grids: [grid('a', ['c1', 'r1'])] })
    await press(screen.getAllByRole('button', { name: 'Abrir completo' })[0])
    expect(goTo).toHaveBeenLastCalledWith('/projects/chat/c1')
    await press(button('Ver o que foi negado'))
    expect(goTo).toHaveBeenLastCalledWith('/automations/runs?run=r1')
  })

  it('a run waiting for a new attempt can be cancelled and given to another agent', async () => {
    runsApi.fetchRuns.mockResolvedValue({
      runs: [{ id: 'r1', status: 'waiting_retry', automation_name: 'Nightly', attempt_count: 1, retry_max: 2 }], summary: null,
    })
    runsApi.cancelRun.mockResolvedValue({})
    runsApi.switchAgent.mockResolvedValue({})
    runsApi.fetchAgentOptions.mockResolvedValue({ agents: [
      { id: 'one', name: 'One', kind: 'claude', current: true, compatible: true },
      { id: 'two', name: 'Two', kind: 'claude', current: false, compatible: true },
    ] })
    await open([autoWidget('a')], { rows: [terminalRun('r1', { status: 'waiting_retry' })], grids: [grid('a', ['r1'])] })
    await advance()
    await press(button('Trocar o agente da execução de Nightly'))
    await advance()
    await press(screen.getByRole('radio', { name: /Two/ }))
    await press(within(screen.getByRole('group', { name: 'Trocar o agente desta execução' })).getByRole('button', { name: /^Trocar/ }))
    await advance()
    expect(runsApi.switchAgent).toHaveBeenCalledWith('r1', 'two')
    await press(button('Cancelar a espera da execução de Nightly'))
    expect(runsApi.cancelRun).toHaveBeenCalledWith('r1')
  })
})

describe('Dashboard: what came from the old monitors', () => {
  const focusedPanel = () => document.activeElement.closest('[data-panel-key]')?.dataset.panelKey

  beforeEach(() => {
    window.localStorage.clear()
    replace = vi.fn()
  })
  afterEach(() => {
    search = ''
    saved = []
  })

  it('"Marcar como vista" of an ended run', async () => {
    const run = { status: 'failed', attention_at: 9, ended_at: 9 }
    runsApi.fetchRuns.mockResolvedValue({ runs: [{ id: 'r1', ...run }], summary: null })
    runsApi.ackRun.mockResolvedValue({ id: 'r1', status: 'failed', attention_at: null })
    await open([autoWidget('a')], { rows: [terminalRun('r1', run)], grids: [grid('a', ['r1'])] })
    await advance()
    await press(button('Marcar como vista'))
    expect(runsApi.ackRun).toHaveBeenCalledWith('r1')
    activity = { rows: [terminalRun('r1', { ...run, attention_at: null })], grids: [grid('a', ['r1'])] }
    await nextRead()
    expect(screen.queryByRole('button', { name: 'Marcar como vista' })).toBeNull()
    expect(focusedPanel()).toBe('r1')
  })

  it('chooses how many panels per row, kept on this device', async () => {
    await open([autoWidget('a')], { rows: [chatRow('c1')], grids: [grid('a', ['c1'])] })
    await press(screen.getByRole('radio', { name: '2' }))
    expect(document.querySelector('.v3-mon-grid__list').dataset.columns).toBe('2')
    expect(window.localStorage.getItem('tasknexus.v3.monitor.panelsPerRow')).toBe('2')
  })

  it('"?run=" moves the focus to the panel of the run and leaves the address', async () => {
    search = '?run=r1'
    await open([autoWidget('a'), autoWidget('b')], { rows: [chatRow('c1'), terminalRun('r1')], grids: [grid('a', ['c1']), grid('b', ['c1', 'r1'])] })
    await advance()
    expect(replace).toHaveBeenCalledWith('/home')
    expect(focusedPanel()).toBe('r1')
    expect(document.activeElement.closest('[data-widget-id]').dataset.widgetId).toBe('b')
    expect(screen.queryByRole('region', { name: 'Execução fora do Dashboard' })).toBeNull()
  })

  it('"?run=" opens "Sem espaço" on the run that waits there', async () => {
    search = '?run=r1'
    await open([autoWidget('a')], { rows: [chatRow('c1'), terminalRun('r1')], grids: [grid('a', ['c1'], ['r1'])] })
    await advance()
    expect(button('Sem espaço (1)').getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement.textContent).toBe('Run r1')
  })

  it('"?run=" of a run in no grid is looked for again, then offered to a grid', async () => {
    search = '?run=r1'
    server = null
    await open([widget('m')], { rows: [], grids: [grid('m', [])] })
    await advance()
    // The first read of the poll and the one asked for the run; the third is of the notice.
    expect(api.fetchActivity.mock.calls.map(([args]) => Boolean(args.includeAll))).toEqual([false, false, true])
    expect(screen.getByText('Esta execução não está em nenhuma grade.')).toBe(document.activeElement)
    expect(screen.queryByRole('button', { name: /^Adicionar à grade/ })).toBeNull()
    await press(button('Ver em Execuções'))
    expect(goTo).toHaveBeenLastCalledWith('/automations/runs?run=r1')
    await press(button('Fechar'))
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  })

  it('an open run in no grid goes to the chosen one, with the focus on its panel', async () => {
    search = '?run=r1'
    const run = terminalRun('r1')
    server = createDashboardServer(widget('m'))
    api = installServer(vi, monitorApi, server)
    await open([widget('m')], { rows: [], grids: [grid('m', [])] })
    cleanup()
    api.fetchActivity.mockImplementation(async ({ includeAll }) => (
      includeAll ? { rows: [run], grids: [], open_keys: ['r1'] } : answer()
    ))
    render(<Shell />)
    await advance()
    await advance(1)
    activity = { rows: [run], grids: [grid('m', ['r1'])] }
    await press(button('Adicionar à grade “Grade m”'))
    await advance()
    await advance(1)
    expect(api.pinGrid).toHaveBeenCalledWith('m', [{ kind: 'terminal', ref: { run_id: 'r1' } }], { overflow: true })
    expect(focusedPanel()).toBe('r1')
    expect(screen.queryByRole('region', { name: 'Execução fora do Dashboard' })).toBeNull()
  })

  const old = (id, extra = {}) => ({ id, name: `Antiga ${id}`, source: 'automations', workspace_key: null, panel_count: 2, revision: 1, ...extra })
  const notice = () => screen.queryByRole('region', { name: 'Grades dos monitores antigos' })

  it('brings the saved grids, also to an empty Dashboard', async () => {
    saved = [old('1'), old('2', { source: 'project', workspace_key: 'Pessoal', panel_count: 1 })]
    await open([])
    expect(within(notice()).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Antiga 1 (Automações) · 2 painéis', 'Antiga 2 (Pessoal) · 1 painel'])
    await press(button('Trazer para o Dashboard'))
    await advance(1)
    expect(api.importSavedGrids).toHaveBeenCalledWith(['1', '2'])
    expect(notice()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Antiga 2' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  })

  it('says what does not fit and keeps offering it', async () => {
    saved = [old('1'), old('2')]
    await open(Array.from({ length: 7 }, (_, index) => widget(`w${index}`)))
    expect(notice().textContent).toContain('Só cabe 1 agora: o Dashboard tem até 8 widgets.')
    await press(button('Trazer para o Dashboard'))
    await advance(1)
    await settle()
    expect(heard()).toContain('1 grade veio para o Dashboard. 1 não coube e continua salva.')
    expect(within(notice()).getAllByRole('listitem')).toHaveLength(1)
    expect(button('Trazer para o Dashboard').getAttribute('aria-disabled')).toBe('true')
    await press(button('Trazer para o Dashboard'))
    expect(api.importSavedGrids).toHaveBeenCalledTimes(1)
  })

  it('discards them only after the question', async () => {
    saved = [old('1')]
    await open([])
    await press(button('Descartar'))
    expect(document.activeElement.textContent).toBe('Descartar esta grade? Não dá para desfazer. Os chats dela continuam abertos.')
    await press(button('Cancelar'))
    expect(document.activeElement).toBe(button('Descartar'))
    expect(api.discardSavedGrids).not.toHaveBeenCalled()
    await press(button('Descartar'))
    await press(button('Descartar'))
    await advance()
    expect(server.saved).toEqual([])
    expect(notice()).toBeNull()
  })

  it('a discard on its way can no longer be cancelled', async () => {
    saved = [old('1')]
    await open([])
    let finish
    api.discardSavedGrids.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve({ grids: [] }) }))
    await press(button('Descartar'))
    await press(button('Descartar'))
    await press(button('Cancelar'))
    expect(notice().textContent).toContain('Não dá para desfazer')
    finish()
    await advance()
    expect(notice()).toBeNull()
  })

  it('an import that arrived in part without an answer says what came', async () => {
    saved = [old('1'), old('2')]
    await open(Array.from({ length: 7 }, (_, index) => widget(`w${index}`)))
    api.importSavedGrids.mockImplementationOnce(async (ids) => {
      await server.importSavedGrids(ids)
      throw noAnswer()
    })
    await press(button('Trazer para o Dashboard'))
    await settle()
    await settle()
    expect(heard()).toContain('1 grade veio para o Dashboard. 1 não coube e continua salva.')
    expect(within(notice()).queryByRole('alert')).toBeNull()
  })

  it('without any chat grid, the run gets a new one', async () => {
    search = '?run=r1'
    const run = terminalRun('r1')
    await open([])
    cleanup()
    api.fetchActivity.mockImplementation(async ({ includeAll }) => (includeAll ? { rows: [run], grids: [], open_keys: ['r1'] } : answer()))
    render(<Shell />)
    await advance()
    await advance(1)
    await press(button('Criar grade com esta execução'))
    await settle()
    expect(server.rows).toHaveLength(1)
    expect(api.pinGrid).toHaveBeenCalledWith(server.rows[0].id, [{ kind: 'terminal', ref: { run_id: 'r1' } }], { overflow: true })
  })

  it('a failed second look does not call the run missing: the next good read finds it', async () => {
    search = '?run=r1'
    await open([])
    cleanup()
    server.rows.push(autoWidget('m'))
    activity = { rows: [], grids: [grid('m', [])] }
    let reads = 0
    api.fetchActivity.mockImplementation(async () => {
      reads += 1
      if (reads === 2) throw noAnswer()
      return answer()
    })
    render(<Shell />)
    await advance()
    await advance(1)
    expect(screen.queryByRole('region', { name: 'Execução fora do Dashboard' })).toBeNull()
    activity = { rows: [terminalRun('r1')], grids: [grid('m', ['r1'])] }
    await nextRead()
    await advance(1)
    expect(focusedPanel()).toBe('r1')
  })

  it('a refused import says so and can be tried again; one that arrived without an answer is seen as done', async () => {
    saved = [old('1')]
    await open([])
    api.importSavedGrids.mockRejectedValueOnce(refusal(500, 'internal_error'))
    await press(button('Trazer para o Dashboard'))
    await advance()
    expect(within(notice()).getByRole('alert').textContent).toBe('Não consegui trazer as grades. Tente de novo.')
    api.importSavedGrids.mockImplementationOnce(async (ids) => {
      await server.importSavedGrids(ids)
      throw noAnswer()
    })
    await press(button('Trazer para o Dashboard'))
    await advance(1)
    expect(notice()).toBeNull()
    expect(screen.getByRole('heading', { name: 'Antiga 1' })).toBeTruthy()
  })
})
