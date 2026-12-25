// Adversarial cases of the Dashboard: slow and lost answers, two devices, the undo, focus. Same shell as
// DashboardScreen.test.jsx; only the client of the grids is a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { monitorApi } from '../../../../services/monitorApi.js'
import StatusAnnouncer from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import ToastHost from '../../components/Toast/ToastHost.jsx'
import { IslandProvider } from '../../IslandContext.jsx'
import DashboardProvider from './DashboardProvider.jsx'
import DashboardScreen from './DashboardScreen.jsx'
import { createDashboardServer, installServer, noAnswer, waitingWidget, widget } from './dashboardFixtures.js'

installDialogElementStub()

let server
let api
let goToScreen

function Shell() {
  const [, setReport] = useState(null)
  const [home, setHome] = useState(true)
  goToScreen = (name) => act(async () => setHome(name === 'home'))
  return (
    <IslandProvider value={setReport}>
      <StatusAnnouncer>
        <ToastHost>
          <DashboardProvider>
            <main className="v3-shell__screen">{home ? <DashboardScreen /> : <h1 tabIndex={-1}>Other screen</h1>}</main>
          </DashboardProvider>
        </ToastHost>
      </StatusAnnouncer>
    </IslandProvider>
  )
}

const advance = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

async function open(...rows) {
  server = createDashboardServer(...rows)
  api = installServer(vi, monitorApi, server)
  render(<Shell />)
  await advance(1)
}

const press = (node) => act(async () => { node.focus(); fireEvent.click(node) })
const button = (name) => screen.getByRole('button', { name })
const title = (name) => screen.getByRole('heading', { level: 2, name })
const titles = () => screen.queryAllByRole('heading', { level: 2 }).map((node) => node.textContent)
const chooseInMenu = async (widgetName, item) => {
  await press(button(`Opções de ${widgetName}`))
  await press(screen.getByRole('menuitem', { name: item }))
}
const toasts = () => [...document.querySelectorAll('.v3-toast__text')].map((node) => node.textContent)
const undoButtons = () => screen.queryAllByRole('button', { name: 'Desfazer' })
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.useFakeTimers()
  resetDialogElementStubState()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Dashboard: a write whose answer is lost', () => {
  it('does not lose the only copy of a deleted widget when the list cannot be read right after', async () => {
    await open(widget('a', { panels: [{ kind: 'chat', ref: { chat_session_key: 'k' } }] }), widget('b'))
    // The server deletes, the connection drops before the answer and the reconciliation read fails too.
    api.deleteGrid.mockImplementationOnce(async (id, revision) => {
      await server.deleteGrid(id, revision)
      api.fetchGrids.mockRejectedValueOnce(noAnswer())
      throw noAnswer()
    })
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await advance(7000) // the connection is back
    expect(titles()).toEqual(['Grade b'])
    expect(undoButtons()).toHaveLength(1)
  })

  it('does not blame another device when the person tries that lost removal again', async () => {
    await open(widget('a'), widget('b'))
    api.deleteGrid.mockImplementationOnce(async (id, revision) => {
      await server.deleteGrid(id, revision)
      api.fetchGrids.mockRejectedValueOnce(noAnswer())
      throw noAnswer()
    })
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    expect(toasts()).not.toContain('“Grade a” já tinha saído em outro aparelho.')
  })
})

describe('Dashboard: the undo', () => {
  it('sends one DELETE and offers one undo when the same widget is taken out twice before the answer', async () => {
    await open(widget('a'), widget('b'))
    const slow = deferred()
    api.deleteGrid.mockImplementationOnce(async (id, revision) => {
      await slow.promise
      return server.deleteGrid(id, revision)
    })
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await act(async () => slow.resolve())
    await advance(1)
    expect(api.deleteGrid).toHaveBeenCalledTimes(1)
    expect(undoButtons()).toHaveLength(1)
    expect(toasts()).toEqual(['Grade “Grade a” saiu do Dashboard.'])
  })

  it('writes one grid when "Desfazer" is pressed twice', async () => {
    await open(widget('a'), widget('b'))
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    const slow = deferred()
    api.createGrid.mockImplementationOnce(async (body) => {
      await slow.promise
      return server.createGrid(body)
    })
    const undo = undoButtons()[0]
    await press(undo)
    await press(undo)
    await act(async () => slow.resolve())
    await advance(1)
    expect(api.createGrid).toHaveBeenCalledTimes(1)
    expect(server.rows.map((row) => row.name)).toEqual(['Grade a', 'Grade b'])
  })

  it('restores the rule, the dates and the removed keys of an automatic grid from another screen', async () => {
    const auto = { origins: { automations: 123.5 }, workspace_keys: null }
    const panels = [{ kind: 'chat', ref: { chat_session_key: 'pinned' } }]
    await open(widget('a'), widget('b', { auto, panels, removed_keys: ['gone-key'] }))
    await chooseInMenu('Grade b', 'Tirar do Dashboard')
    await goToScreen('other')
    await press(undoButtons()[0])
    await advance(1)
    expect(api.createGrid).toHaveBeenCalledWith({
      source: 'dashboard', name: 'Grade b', kind: 'chat_grid', panels, index: 1, auto, removedKeys: ['gone-key'],
    })
    expect(undoButtons()).toHaveLength(0)
  })

  it('runs two undos one after the other while the first is still being written', async () => {
    await open(widget('a'), widget('b'), widget('c'))
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await chooseInMenu('Grade b', 'Tirar do Dashboard')
    const slow = deferred()
    api.createGrid.mockImplementationOnce(async (body) => {
      await slow.promise
      return server.createGrid(body)
    })
    await press(undoButtons()[0])
    await press(undoButtons()[0])
    expect(api.createGrid).toHaveBeenCalledTimes(1)
    await act(async () => slow.resolve())
    await advance(1)
    expect(api.createGrid).toHaveBeenCalledTimes(2)
    expect(server.rows.map((row) => row.name).sort()).toEqual(['Grade a', 'Grade b', 'Grade c'])
    expect(titles()).toHaveLength(3)
  })

  it('does not duplicate "Esperando você" when it was added again before the undo', async () => {
    await open(waitingWidget(), widget('a'))
    await chooseInMenu('Esperando você', 'Tirar do Dashboard')
    await press(button('Adicionar'))
    await press(button('Esperando você'))
    await advance(1)
    await press(undoButtons()[0])
    await advance(1)
    expect(server.rows.filter((row) => row.kind === 'waiting')).toHaveLength(1)
    expect(undoButtons()).toHaveLength(0)
  })

  it('says which widget each failed undo is about, so two of them can be told apart', async () => {
    await open(widget('a'), widget('b'), widget('c'))
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await chooseInMenu('Grade b', 'Tirar do Dashboard')
    api.fetchGrids.mockRejectedValue(noAnswer())
    await press(undoButtons()[0])
    await press(undoButtons()[0])
    await advance(1)
    expect(toasts()).toHaveLength(2)
    expect(new Set(toasts()).size).toBe(2)
  })
})

describe('Dashboard: adding and leaving', () => {
  it('tells the person when a create fails after the dialog was closed', async () => {
    await open(widget('a'))
    const slow = deferred()
    api.createGrid.mockReturnValueOnce(slow.promise)
    await press(button('Adicionar'))
    await press(button('Grade de chats'))
    await press(button('Criar grade'))
    await press(button('Cancelar'))
    await act(async () => slow.reject(noAnswer()))
    await advance(1)
    expect(titles()).toEqual(['Grade a'])
    expect(document.body.textContent).toContain('Não consegui salvar a grade.')
  })
})

describe('Dashboard: focus when another device changes the order', () => {
  it('keeps the focus on the heading of the widget that was moved elsewhere', async () => {
    await open(widget('a'), widget('b'))
    act(() => title('Grade a').focus())
    server.rows = [server.rows[1], server.rows[0]]
    await advance(7000)
    expect(titles()).toEqual(['Grade b', 'Grade a'])
    expect(document.activeElement).toBe(title('Grade a'))
  })
})
