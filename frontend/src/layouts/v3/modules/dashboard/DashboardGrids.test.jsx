// The "Grade de chats" widgets on the screen, with the provider, the toasts and the announcer of the shell. The client of
// the monitor is a stub over an in-memory server; the terminal and the chat socket are fakes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { monitorApi } from '../../../../services/monitorApi.js'
import ScreenReportAnnouncer from '../../components/StatusAnnouncer/ScreenReportAnnouncer.jsx'
import StatusAnnouncer from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import ToastHost from '../../components/Toast/ToastHost.jsx'
import { IslandProvider } from '../../IslandContext.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import DashboardProvider from './DashboardProvider.jsx'
import DashboardScreen from './DashboardScreen.jsx'
import { createDashboardServer, installServer, noAnswer, widget } from './dashboardFixtures.js'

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

function Shell() {
  const [report, setReport] = useState(null)
  return (
    <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, goTo }}>
      <IslandProvider value={setReport}>
        <StatusAnnouncer>
          <ScreenReportAnnouncer report={report} />
          <ToastHost>
            <DashboardProvider>
              <main className="v3-shell__screen"><DashboardScreen /></main>
            </DashboardProvider>
          </ToastHost>
        </StatusAnnouncer>
      </IslandProvider>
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
    expect(api.pinGrid).toHaveBeenCalledWith('a', pinned)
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
