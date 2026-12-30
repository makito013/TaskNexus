// The screen with its provider, the toasts and the announcer of the shell; only the client of the grids is a stub.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { monitorApi } from '../../../../services/monitorApi.js'
import ScreenReportAnnouncer from '../../components/StatusAnnouncer/ScreenReportAnnouncer.jsx'
import StatusAnnouncer from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import ToastHost from '../../components/Toast/ToastHost.jsx'
import { IslandProvider } from '../../IslandContext.jsx'
import DashboardProvider, { useDashboard } from './DashboardProvider.jsx'
import DashboardScreen from './DashboardScreen.jsx'
import { createDashboardServer, installServer, noAnswer, refusal, waitingWidget, widget } from './dashboardFixtures.js'

installDialogElementStub()

let server
let api
let said
let observer
let goToScreen
let lastReport

function Shell() {
  const [report, setReport] = useState(null)
  lastReport = report
  const [home, setHome] = useState(true)
  goToScreen = (name) => act(async () => setHome(name === 'home'))
  return (
    <IslandProvider value={setReport}>
      <StatusAnnouncer>
        <ScreenReportAnnouncer report={report} />
        <ToastHost>
          <DashboardProvider>
            <main className="v3-shell__screen">{home ? <DashboardScreen /> : <h1 tabIndex={-1}>Outra tela</h1>}</main>
          </DashboardProvider>
        </ToastHost>
      </StatusAnnouncer>
    </IslandProvider>
  )
}

const advance = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
// Long enough for the announcer to say what is queued, short of the next poll.
const settle = async () => { for (let step = 0; step < 5; step += 1) await advance(600) }

async function open(...rows) {
  server = createDashboardServer(...rows)
  api = installServer(vi, monitorApi, server)
  await mount()
  await advance(1) // "Dashboard carregado." is said on its own
}

async function mount() {
  render(<Shell />)
  const region = document.querySelector('.v3-status-announcer')
  said = []
  observer = new MutationObserver(() => { if (region.textContent) said.push(region.textContent) })
  observer.observe(region, { childList: true, characterData: true, subtree: true })
  await advance()
}

const press = (node) => act(async () => { node.focus(); fireEvent.click(node) })
const button = (name) => screen.getByRole('button', { name })
const title = (name) => screen.getByRole('heading', { level: 2, name })
const titles = () => screen.queryAllByRole('heading', { level: 2 }).map((node) => node.textContent)
const chooseInMenu = async (widgetName, item) => {
  await press(button(`Opções de ${widgetName}`))
  await press(screen.getByRole('menuitem', { name: item }))
}
const focused = () => document.activeElement
const pageTitle = () => screen.getByRole('heading', { level: 1 })
const toasts = () => [...document.querySelectorAll('.v3-toast__text')].map((node) => node.textContent)

beforeEach(() => {
  vi.useFakeTimers()
  resetDialogElementStubState()
})
afterEach(() => {
  observer?.disconnect()
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('Dashboard: loading and failing', () => {
  it('has its heading from the start, shows the loading text and says when it is loaded', async () => {
    server = createDashboardServer(widget('a'))
    api = installServer(vi, monitorApi, server)
    let answer
    api.fetchGrids.mockReturnValueOnce(new Promise((resolve) => { answer = resolve }))
    await mount()
    expect(pageTitle().textContent).toBe('Dashboard')
    expect(pageTitle().tabIndex).toBe(-1)
    expect(document.title).toBe('Dashboard · TaskNexus')
    expect(screen.getByText('Carregando o seu Dashboard…')).toBeTruthy()
    answer(await server.fetchGrids())
    await settle()
    expect(titles()).toEqual(['Grade a'])
    expect(said).toEqual(['Dashboard carregado.'])
  })

  it('announces each failure, keeps the button while it tries, and lands on the heading when it works', async () => {
    server = createDashboardServer()
    api = installServer(vi, monitorApi, server)
    api.fetchGrids.mockRejectedValueOnce(noAnswer())
    await mount()
    await settle()
    expect(said).toEqual(['Não consegui carregar o Dashboard.'])
    expect(screen.queryByRole('alert')).toBeNull()

    let fail
    api.fetchGrids.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    const retry = button('Tentar de novo')
    await press(retry)
    expect(retry.isConnected).toBe(true)
    expect(retry.textContent).toBe('Tentando…')
    expect(retry.getAttribute('aria-disabled')).toBe('true')
    expect(focused()).toBe(retry)
    fail(noAnswer())
    await settle()
    expect(said).toEqual(['Não consegui carregar o Dashboard.', 'Não consegui carregar o Dashboard.'])
    expect(focused()).toBe(retry)

    await press(button('Tentar de novo'))
    await settle()
    expect(said.at(-1)).toBe('Dashboard carregado.')
    expect(focused()).toBe(pageTitle())
    expect(title('Monte o seu Dashboard')).toBeTruthy()
  })
})

describe('Dashboard: adding', () => {
  it('adds a grid from the empty state, with the suggested name selected and the focus on its heading', async () => {
    await open()
    await press(button('Adicionar'))
    expect(screen.getByRole('dialog', { name: 'Adicionar ao Dashboard' })).toBeTruthy()
    expect(focused()).toBe(button('Grade de chats'))
    await press(button('Grade de chats'))
    const field = screen.getByLabelText('Nome da grade')
    expect(focused()).toBe(field)
    expect(field.value).toBe('Grade 1')
    expect(field.selectionEnd - field.selectionStart).toBe('Grade 1'.length)
    await press(button('Criar grade'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(focused()).toBe(title('Grade 1'))
    expect(screen.getByText('Carregando a grade…')).toBeTruthy()
    await settle()
    expect(said.at(-1)).toBe('“Grade 1” entrou no Dashboard.')
  })

  it('suggests the smallest free number', async () => {
    await open(widget('a', { name: 'Grade 1' }), widget('b', { name: 'Grade 3' }))
    await press(button('Adicionar'))
    await press(button('Grade de chats'))
    expect(screen.getByLabelText('Nome da grade').value).toBe('Grade 2')
  })

  it('adds "Esperando você" once: then it is unavailable and says why', async () => {
    await open()
    await press(button('Adicionar'))
    await press(button('Esperando você'))
    expect(focused()).toBe(title('Esperando você'))
    await press(button('Adicionar'))
    const option = button('Esperando você')
    expect(option.getAttribute('aria-disabled')).toBe('true')
    expect(option.disabled).toBe(false)
    expect(document.getElementById(option.getAttribute('aria-describedby')).textContent).toBe('Já está no Dashboard')
    await press(option)
    expect(api.createGrid).toHaveBeenCalledTimes(1)
  })

  it('while one option is being added the other one waits', async () => {
    await open()
    await press(button('Adicionar'))
    let finish
    api.createGrid.mockImplementationOnce(async (body) => {
      await new Promise((resolve) => { finish = resolve })
      return server.createGrid(body)
    })
    await press(button('Esperando você'))
    await press(button('Grade de chats'))
    expect(screen.getByRole('dialog', { name: 'Adicionar ao Dashboard' })).toBeTruthy()
    await act(async () => finish())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(focused()).toBe(title('Esperando você'))
  })

  it('at eight widgets both options are unavailable, with the limit', async () => {
    await open(...Array.from({ length: 8 }, (_, index) => widget(`g${index}`)))
    await press(button('Adicionar'))
    for (const name of ['Grade de chats', 'Esperando você']) {
      const option = button(name)
      expect(option.getAttribute('aria-disabled')).toBe('true')
      const reasons = option.getAttribute('aria-describedby').split(' ').map((id) => document.getElementById(id).textContent)
      expect(reasons).toContain('Limite de 8 widgets no Dashboard. Tire um para adicionar outro.')
      await press(option)
    }
    expect(screen.getByRole('dialog', { name: 'Adicionar ao Dashboard' })).toBeTruthy()
    expect(api.createGrid).not.toHaveBeenCalled()
  })

  it('checks the name as the server counts it', async () => {
    await open()
    await press(button('Adicionar'))
    await press(button('Grade de chats'))
    const field = screen.getByLabelText('Nome da grade')
    fireEvent.change(field, { target: { value: '   ' } })
    expect(screen.queryByRole('alert')).toBeNull()
    await press(button('Criar grade'))
    expect(screen.getByRole('alert').textContent).toBe('Digite um nome para a grade.')
    expect(focused()).toBe(field)
    fireEvent.change(field, { target: { value: 'x'.repeat(25) } })
    expect(screen.getByRole('alert').textContent).toBe('Use até 24 caracteres. Este tem 25.')
    expect(screen.getByText('25/24')).toBeTruthy()
    expect(api.createGrid).not.toHaveBeenCalled()
    fireEvent.change(field, { target: { value: ` ${'🙂'.repeat(24)} ` } })
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('24/24')).toBeTruthy()
  })

  it('a name the server refuses stays in the field with the reason, until it changes', async () => {
    await open()
    await press(button('Adicionar'))
    await press(button('Grade de chats'))
    api.createGrid.mockRejectedValueOnce(refusal(422, 'layout_name_invalid'))
    await press(button('Criar grade'))
    const field = screen.getByLabelText('Nome da grade')
    expect(screen.getByRole('alert').textContent).toBe('Use um nome de 1 a 24 caracteres, sem caracteres invisíveis.')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    fireEvent.change(field, { target: { value: 'Dev' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a failure keeps the dialog, the name and the message inside it; Enter sends once', async () => {
    await open()
    await press(button('Adicionar'))
    await press(button('Grade de chats'))
    const field = screen.getByLabelText('Nome da grade')
    fireEvent.change(field, { target: { value: 'Dev' } })
    api.createGrid.mockRejectedValueOnce(noAnswer())
    await press(button('Criar grade'))
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('Não consegui salvar a grade. Tente de novo.')
    expect(field.value).toBe('Dev')
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter' })
      fireEvent.keyDown(field, { key: 'Enter' })
    })
    expect(api.createGrid).toHaveBeenCalledTimes(2)
    expect(titles()).toEqual(['Dev'])
  })

  it.each([
    ['a refused name', () => refusal(422, 'layout_name_invalid'), 'Não consegui salvar a grade. Tente de novo.'],
    ['the limit', () => refusal(409, 'too_many_layouts'), 'Limite de 8 widgets no Dashboard. Tire um para adicionar outro.'],
  ])('a create that fails after the dialog was closed is said by a toast: %s', async (_label, error, text) => {
    await open()
    await press(button('Adicionar'))
    await press(button('Grade de chats'))
    let fail
    api.createGrid.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await press(button('Criar grade'))
    await press(button('Cancelar'))
    await act(async () => fail(error()))
    expect(toasts()).toEqual([text])
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('giving up goes back to the "Adicionar" on the screen, also when the widgets arrived meanwhile', async () => {
    await open()
    await press(button('Adicionar'))
    server.rows = [widget('other')]
    await advance(7000)
    await press(button('Fechar'))
    expect(focused()).toBe(button('Adicionar'))
    expect(focused().closest('header')).toBeTruthy()
  })
})

describe('Dashboard: moving', () => {
  it('moves by the menu, says the position and keeps the focus on the menu button', async () => {
    await open(widget('a'), widget('b'), widget('c'))
    await chooseInMenu('Grade a', 'Mover para baixo')
    expect(titles()).toEqual(['Grade b', 'Grade a', 'Grade c'])
    expect(focused()).toBe(button('Opções de Grade a'))
    await settle()
    expect(said.at(-1)).toBe('“Grade a” foi para a posição 2 de 3.')
  })

  it('at the edges the item stays reachable and does nothing', async () => {
    await open(widget('a'), widget('b'))
    await press(button('Opções de Grade a'))
    const up = screen.getByRole('menuitem', { name: 'Mover para cima' })
    expect(up.getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(focused(), { key: 'ArrowDown' }) // past "Adicionar chats"
    fireEvent.keyDown(focused(), { key: 'ArrowDown' }) // past "Configurar"
    expect(focused()).toBe(up)
    await press(up)
    expect(api.moveGrid).not.toHaveBeenCalled()
    fireEvent.keyDown(up, { key: 'Escape' })
    await press(button('Opções de Grade b'))
    expect(screen.getByRole('menuitem', { name: 'Mover para baixo' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('menuitem', { name: 'Mover para cima' }).getAttribute('aria-disabled')).toBeNull()
  })

  it('the menu follows the keyboard: arrows, Home, End, Esc and Tab', async () => {
    await open(widget('a'))
    const trigger = button('Opções de Grade a')
    await press(trigger)
    const items = screen.getAllByRole('menuitem')
    const key = (name) => fireEvent.keyDown(focused(), { key: name })
    key('ArrowDown')
    expect(focused()).toBe(items[1])
    key('End')
    expect(focused()).toBe(items[4])
    key('ArrowDown')
    expect(focused()).toBe(items[0])
    key('ArrowUp')
    expect(focused()).toBe(items[4])
    key('Home')
    expect(focused()).toBe(items[0])
    key('Escape')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(focused()).toBe(trigger)
    await press(trigger)
    key('Tab')
    expect(screen.queryByRole('menu')).toBeNull()
    await press(trigger)
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a move that fails says so and changes nothing', async () => {
    await open(widget('a'), widget('b'))
    api.moveGrid.mockRejectedValueOnce(noAnswer())
    await chooseInMenu('Grade a', 'Mover para baixo')
    expect(screen.getByRole('alert').textContent).toContain('Não consegui mover. Tente de novo.')
    expect(titles()).toEqual(['Grade a', 'Grade b'])
  })
})

describe('Dashboard: taking out and undoing', () => {
  it.each([
    ['the middle one', 'b', ['Grade a', 'Grade c'], 'Grade c'],
    ['the last one', 'c', ['Grade a', 'Grade b'], 'Grade b'],
  ])('takes %s out: the focus goes to the neighbour, and the undo puts it back in place', async (_label, id, left, neighbour) => {
    await open(widget('a'), widget('b'), widget('c'))
    await chooseInMenu(`Grade ${id}`, 'Tirar do Dashboard')
    expect(titles()).toEqual(left)
    expect(focused()).toBe(title(neighbour))
    expect(toasts()).toEqual([`Grade “Grade ${id}” saiu do Dashboard.`])
    await settle()
    expect(said.at(-1)).toBe(`Grade “Grade ${id}” saiu do Dashboard. Para trazer de volta, use o botão Desfazer no fim da página.`)

    await press(button('Desfazer'))
    expect(titles()).toEqual(['Grade a', 'Grade b', 'Grade c'])
    expect(focused()).toBe(title(`Grade ${id}`))
    expect(toasts()).toEqual([])
    await settle()
    expect(said.at(-1)).toBe(`“Grade ${id}” voltou para o Dashboard.`)
  })

  it('takes the only one out: the focus goes to the "Adicionar" of the empty state', async () => {
    await open(waitingWidget())
    await chooseInMenu('Esperando você', 'Tirar do Dashboard')
    expect(focused()).toBe(button('Adicionar'))
    expect(toasts()).toEqual(['“Esperando você” saiu do Dashboard.'])
    await press(button('Desfazer'))
    expect(titles()[0]).toBe('Esperando você')
  })

  it('the undo never expires, and each one brings back its own widget', async () => {
    await open(widget('a'), widget('b'))
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await chooseInMenu('Grade b', 'Tirar do Dashboard')
    await advance(60 * 60 * 1000)
    const [first] = screen.getAllByRole('button', { name: 'Desfazer' })
    await press(first)
    expect(titles()).toEqual(['Grade a'])
    expect(toasts()).toEqual(['Grade “Grade b” saiu do Dashboard.'])
  })

  it('closing the undo goes to the heading of the screen', async () => {
    await open(widget('a'), widget('b'))
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await press(button('Dispensar aviso'))
    expect(focused()).toBe(pageTitle())
    expect(toasts()).toEqual([])
  })

  it('works from another screen', async () => {
    await open(widget('a'), widget('b'))
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await goToScreen('other')
    await press(button('Desfazer'))
    expect(focused()).toBe(pageTitle())
    expect(pageTitle().textContent).toBe('Outra tela')
    await goToScreen('home')
    expect(titles()).toEqual(['Grade a', 'Grade b'])
  })

  it('an undo with no answer or with a full Dashboard offers the button again', async () => {
    await open(widget('a'), widget('b'))
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    api.createGrid.mockRejectedValueOnce(noAnswer())
    await press(button('Desfazer'))
    expect(toasts()).toEqual(['Não consegui trazer “Grade a” de volta. Tente de novo.'])
    expect(screen.getByRole('alert')).toBeTruthy()

    const rows = server.rows
    server.rows = Array.from({ length: 8 }, (_, index) => widget(`g${index}`))
    await press(button('Desfazer'))
    expect(toasts()).toEqual(['Não deu para trazer “Grade a” de volta: já há 8 widgets. Tire um e toque em Desfazer.'])
    await advance(60000)
    server.rows = rows
    await press(button('Desfazer'))
    expect(titles()).toEqual(['Grade a', 'Grade b'])
    expect(toasts()).toEqual([])
  })

  it('a widget changed or removed on another device is said, with no undo', async () => {
    await open(widget('a'), widget('b'), widget('c'))
    server.rows[0].revision = 9
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    expect(toasts()).toEqual(['“Grade a” mudou em outro aparelho. Confira e tire de novo.'])
    server.rows.splice(1, 1)
    await chooseInMenu('Grade b', 'Tirar do Dashboard')
    expect(toasts().at(-1)).toBe('“Grade b” já tinha saído em outro aparelho.')
    expect(titles()).toEqual(['Grade a', 'Grade c'])
    expect(screen.queryByRole('button', { name: 'Desfazer' })).toBeNull()
    api.deleteGrid.mockRejectedValueOnce(noAnswer())
    await chooseInMenu('Grade c', 'Tirar do Dashboard')
    expect(toasts().at(-1)).toBe('Não consegui tirar. Tente de novo.')
  })
})

describe('Dashboard: a removal nobody confirmed', () => {
  // The DELETE gets no answer and the read right after it fails. `landed`: it reached the server.
  const loseRemoval = async ({ landed }) => {
    api.deleteGrid.mockImplementationOnce(async (...args) => {
      if (landed) await server.deleteGrid(...args)
      api.fetchGrids.mockRejectedValueOnce(noAnswer())
      throw noAnswer()
    })
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    expect(toasts()).toEqual(['Não consegui tirar. Tente de novo.'])
  }
  const undos = () => screen.queryAllByRole('button', { name: 'Desfazer' })

  it('that did land is told by the next list, and the undo brings the whole widget back', async () => {
    const panels = [{ kind: 'chat', ref: { run_id: 'r1' } }]
    await open(widget('a', { panels }), widget('b'))
    await loseRemoval({ landed: true })
    await advance(7000)
    await settle()
    expect(said.at(-1)).toContain('Grade “Grade a” saiu do Dashboard.')
    await press(undos()[0])
    expect(server.rows.map((row) => [row.name, row.panels])).toEqual([['Grade a', panels], ['Grade b', []]])
  })

  it.each([
    ['landed', true],
    ['did not land', false],
  ])('that %s and is tried again offers one undo', async (_label, landed) => {
    await open(widget('a'), widget('b'))
    await loseRemoval({ landed })
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    expect(toasts().join()).not.toContain('outro aparelho') // before the toast expires
    await advance(7000)
    expect(undos()).toHaveLength(1)
  })

  it('that landed does not blame another device when the widget is moved, not even if the list cannot be read', async () => {
    await open(widget('a'), widget('b'))
    await loseRemoval({ landed: true })
    api.fetchGrids.mockRejectedValueOnce(noAnswer())
    await chooseInMenu('Grade a', 'Mover para baixo')
    expect(toasts().join()).not.toContain('outro aparelho') // before the toast expires
    await advance(7000)
    expect(undos()).toHaveLength(1)
  })

  it('that did not land is forgotten: a later removal on another device offers no undo', async () => {
    await open(widget('a'), widget('b'))
    await loseRemoval({ landed: false })
    await advance(7000)
    expect(titles()).toEqual(['Grade a', 'Grade b'])
    server.rows.shift()
    await advance(7000)
    expect(titles()).toEqual(['Grade b'])
    expect(undos()).toEqual([])
  })

  it('survives a change made on this device to the rest of the list', async () => {
    await open(widget('a'), widget('b'))
    await loseRemoval({ landed: true })
    server.rows = []
    api.fetchGrids.mockRejectedValueOnce(noAnswer())
    await chooseInMenu('Grade b', 'Tirar do Dashboard')
    expect(titles()).toEqual(['Grade a'])
    await advance(7000)
    expect(undos()).toHaveLength(1)
  })
})

describe('Dashboard: a toast button pressed with the "Adicionar" dialog open', () => {
  const openWithUndo = async () => {
    await open(widget('a'), widget('b'))
    await chooseInMenu('Grade a', 'Tirar do Dashboard')
    await press(button('Adicionar'))
  }

  // jsdom has no `inert`: what is checked is that the focus is never sent behind the dialog.
  it.each([
    ['catalog', async () => {}, () => button('Grade de chats')],
    ['name', () => press(button('Grade de chats')), () => screen.getByLabelText('Nome da grade')],
  ])('the undo keeps the focus in the dialog, before and after the answer: %s', async (_step, advanceStep, target) => {
    await openWithUndo()
    await advanceStep()
    let finish
    api.createGrid.mockImplementationOnce(async (body) => {
      await new Promise((resolve) => { finish = resolve })
      return server.createGrid(body)
    })
    await press(button('Desfazer'))
    expect(focused()).toBe(target())
    await act(async () => finish())
    expect(titles()).toContain('Grade a')
    expect(focused()).toBe(target())
    await press(button('Fechar'))
    expect(focused()).toBe(button('Adicionar'))
  })

  it('closing the undo keeps the focus in the dialog', async () => {
    await openWithUndo()
    await press(button('Dispensar aviso'))
    expect(focused()).toBe(button('Grade de chats'))
  })
})

describe('Dashboard: another device', () => {
  it('shows what the other device assembled, in its order', async () => {
    await open(widget('a'))
    server.rows = [waitingWidget(), widget('b'), widget('a')]
    await advance(7000)
    expect(titles()).toEqual(['Esperando você', 'Grade b', 'Grade a'])
  })

  it('the focus never falls on the page when the other device takes the focused widget out', async () => {
    await open(widget('a'), widget('b'), widget('c'))
    act(() => button('Opções de Grade b').focus())
    server.rows.splice(1, 1)
    await advance(7000)
    expect(focused()).toBe(title('Grade c'))
    server.rows = []
    await advance(7000)
    expect(focused()).toBe(button('Adicionar'))
  })

  it('does not touch a focus that is elsewhere, nor one that was never in the list', async () => {
    await open(widget('a'), widget('b'))
    server.rows.shift()
    await advance(7000)
    expect(focused()).toBe(document.body)
    act(() => button('Adicionar').focus())
    server.rows = [widget('z')]
    await advance(7000)
    expect(focused()).toBe(button('Adicionar'))
  })
})

describe('useDashboard without the provider', () => {
  it('is inert: no network, and every write fails', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    let value
    function Probe() {
      value = useDashboard()
      return null
    }
    render(<Probe />)
    value.watch()()
    await value.retry()
    expect(await value.addGrid('x')).toEqual({ ok: false, code: 'request_failed' })
    expect(value.status).toBe('loading')
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('Dashboard: report of a failure', () => {
  it('flags a failed load as a real failure', async () => {
    server = createDashboardServer()
    api = installServer(vi, monitorApi, server)
    api.fetchGrids.mockRejectedValueOnce(noAnswer())
    await mount()
    await settle()
    expect(lastReport.failed).toBe(true)
  })
})
