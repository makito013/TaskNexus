import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { BoardViewProvider } from '../../BoardViewContext.jsx'
import { IslandProvider } from '../../IslandContext.jsx'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { warmBoardChunk } from '../../../../test/warmLazyTabChunks.js'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { resetProjectScopeMemoryForTests, writeProjectScope } from '../projects/projectScopeStorage.js'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import BoardScreen from './BoardScreen.jsx'
import { CARDS, COLUMNS } from './boardFixtures.js'

installDialogElementStub()

const workspace = (id, key, name) => ({ id, key, name, origin: 'v3', archived: false, projects: [] })
const REGISTRY = { workspaces: [workspace(1, 'Pessoal', 'Pessoal'), workspace(2, 'podesubir', 'Pode Subir')] }

const reset = () => {
  localStorage.clear()
  resetProjectScopeMemoryForTests()
}
beforeAll(() => warmBoardChunk())
beforeEach(() => {
  reset()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue(COLUMNS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue(CARDS)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  reset()
})

const registryAnswers = (response = REGISTRY) => vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(response)
// The lazy chunk of the board is warmed in the beforeAll above; the longer timeout is only slack for a loaded machine.
const loaded = () => screen.findByRole('region', { name: 'Board' }, { timeout: 5000 })
const button = (name) => screen.getByRole('button', { name })
const ready = async () => {
  await loaded()
  await waitFor(() => expect(button('Novo card').getAttribute('aria-disabled')).toBeNull())
}

describe('BoardScreen: what it reports to the shell', () => {
  const lastOf = (report) => report.mock.lastCall[0]

  it('a registry that fails is told once on the screen; the report is loading, not settled, while it is read again', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockRejectedValue(new Error('down'))
    const report = vi.fn()
    render(<IslandProvider value={report}><BoardScreen /></IslandProvider>)
    expect(lastOf(report)).toMatchObject({ moduleId: 'board', state: 'idle', loading: true })
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    expect(lastOf(report)).toMatchObject({ message: 'Não consegui carregar o cadastro de projetos.', bubble: 'sticky' })
    expect(lastOf(report)).not.toHaveProperty('announce')

    let answer
    workspacesApi.fetchWorkspaces.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    act(() => { lastOf(report).actions[0].onClick() })
    expect(lastOf(report)).toMatchObject({ state: 'idle', loading: true })
    await waitFor(() => expect(workspacesApi.fetchWorkspaces).toHaveBeenCalledTimes(2))
    await act(async () => answer(REGISTRY))
    await loaded()
    expect(lastOf(report)).not.toHaveProperty('loading')
    expect(lastOf(report)).not.toHaveProperty('bubble')
  })

  it('on a phone, where the screen shows only its notice, the failure is announced', async () => {
    vi.stubGlobal('matchMedia', (query) => ({
      matches: query === '(max-width: 767px)', addEventListener: () => {}, removeEventListener: () => {},
    }))
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockRejectedValue(new Error('down'))
    const report = vi.fn()
    render(<IslandProvider value={report}><BoardScreen /></IslandProvider>)
    await waitFor(() => expect(lastOf(report)).toMatchObject({ state: 'alert', bubble: 'sticky', failed: true, announce: true }))
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('BoardScreen', () => {
  it('has one h1 "Board" in every state and sets the document title', async () => {
    registryAnswers()
    render(<BoardScreen />)
    expect(screen.getByRole('heading', { level: 1, name: 'Board' })).toBeTruthy()
    await loaded()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.queryByRole('heading', { level: 2, name: 'Board' })).toBeNull()
    expect(document.title).toBe('Board · TaskNexus')
  })

  it('"Novo card" with several projects and "Todos" asks where the card goes and sends nothing without it', async () => {
    registryAnswers()
    const create = vi.spyOn(api, 'createCard').mockResolvedValue({})
    render(<BoardScreen />)
    await ready()
    const trigger = button('Novo card')
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'Novo card' })
    fireEvent.change(within(dialog).getByLabelText('Título'), { target: { value: 'x' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Criar card' }))
    const place = within(dialog).getByRole('combobox', { name: 'Projeto' })
    expect(within(dialog).getByText('Escolha onde o card fica.')).toBeTruthy()
    expect(document.activeElement).toBe(place)
    expect(create).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(document.activeElement).toBe(trigger)
  })

  it('"Resumo do board" counts the cards and names the scope', async () => {
    registryAnswers()
    render(<BoardScreen />)
    await ready()
    fireEvent.click(button('Resumo do board'))
    const dialog = screen.getByRole('dialog', { name: 'Board · resumo' })
    expect(dialog.textContent).toContain('todos os projetos')
    expect(within(dialog).queryByRole('button', { name: 'Abrir board' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
    expect(document.activeElement).toBe(button('Resumo do board'))
    fireEvent.click(button('Resumo do board'))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(button('Resumo do board'))
  })

  it('"Resumo do board" of a project names it (and the folder refined), with a row and count per column', async () => {
    const folder = { id: 9, key: 'Pessoal/tn-sandbox', name: 'tn-sandbox', archived: false }
    registryAnswers({ workspaces: [{ ...REGISTRY.workspaces[0], projects: [folder] }, REGISTRY.workspaces[1]] })
    render(<BoardScreen />)
    await ready()
    fireEvent.click(screen.getByRole('combobox', { name: /Projeto/ }))
    fireEvent.click(screen.getByRole('option', { name: 'Pessoal' }))
    await ready()
    const openSummary = () => {
      fireEvent.click(button('Resumo do board'))
      return screen.getByRole('dialog', { name: 'Board · resumo' })
    }
    let dialog = openSummary()
    expect(within(dialog).getByText('Pessoal')).toBeTruthy()
    const row = within(dialog).getByText('A fazer').closest('.v3-board-summary__row')
    const expected = CARDS.filter((entry) => entry.status === 'a_fazer' && entry.parent_id == null
      && entry.projeto_id.split('/')[0] === 'Pessoal').length
    expect(expected).toBeGreaterThan(0)
    expect(row.querySelector('.v3-board-summary__value').textContent).toBe(String(expected))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))

    fireEvent.change(screen.getByRole('combobox', { name: 'Pasta' }), { target: { value: 'Pessoal/tn-sandbox' } })
    await ready()
    dialog = openSummary()
    expect(within(dialog).getByText('Pessoal · tn-sandbox')).toBeTruthy()
  })

  it('without any project, creating is unavailable, with the reason and a link to Projetos', async () => {
    registryAnswers({ workspaces: [] })
    render(<BoardScreen />)
    await loaded()
    const create = button('Novo card')
    expect(create.getAttribute('aria-disabled')).toBe('true')
    expect(document.getElementById(create.getAttribute('aria-describedby')).textContent)
      .toBe('Novo card indisponível. Cadastre um projeto para criar cards.')
    const add = button('Adicionar card na coluna A fazer')
    expect(document.getElementById(add.getAttribute('aria-describedby')).textContent).toBe('Cadastre um projeto para criar cards.')
    expect(screen.getByRole('link', { name: 'Abrir Projetos, para criar o primeiro projeto' }).getAttribute('href')).toBe('/projects')
  })

  it('a registry that fails shows the failure and reads again on "Tentar de novo"', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockRejectedValueOnce(new Error('down')).mockResolvedValue(REGISTRY)
    render(<BoardScreen />)
    fireEvent.click(await screen.findByRole('button', { name: 'Tentar de novo' }))
    await loaded()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('below 768 px (a phone) shows only the title and the notice', async () => {
    vi.stubGlobal('matchMedia', (query) => ({
      matches: query === '(max-width: 767px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
    }))
    registryAnswers()
    render(<BoardScreen />)
    expect(await screen.findByRole('heading', { name: 'Abra no computador' })).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('a portrait tablet (768-1023 px) shows the board, not the notice', async () => {
    vi.stubGlobal('matchMedia', (query) => ({
      matches: query === '(max-width: 1023px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
    }))
    registryAnswers()
    render(<BoardScreen />)
    expect(await loaded()).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Abra no computador' })).toBeNull()
  })

  it('a saved "Sem projeto" falls back to "Todos" only when the cards say nothing is outside', async () => {
    writeProjectScope('board.default', '__none')
    registryAnswers()
    api.fetchCards.mockResolvedValue(CARDS.filter((entry) => entry.projeto_id.startsWith('Pessoal')))
    render(<BoardScreen />)
    await loaded()
    await waitFor(() => expect(screen.getByRole('combobox', { name: /Projeto/ }).textContent).toContain('Todos'))
  })

  it('crossing 768 px swaps board and notice, but never under an open dialog', async () => {
    const listeners = new Set()
    let narrow = false
    vi.stubGlobal('matchMedia', (query) => ({
      media: query,
      get matches() { return query === '(max-width: 767px)' && narrow },
      addEventListener: (_type, listener) => listeners.add(listener),
      removeEventListener: (_type, listener) => listeners.delete(listener),
    }))
    const resize = (value) => act(() => {
      narrow = value
      for (const listener of [...listeners]) listener({ matches: value })
    })
    registryAnswers()
    render(<BoardScreen />)
    await ready()
    fireEvent.click(button('Novo card'))
    const dialog = await screen.findByRole('dialog', { name: 'Novo card' })
    resize(true)
    expect(screen.queryByRole('heading', { name: 'Abra no computador' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(screen.getByRole('heading', { name: 'Abra no computador' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Board' })).toBeNull()
    resize(false)
    expect(await loaded()).toBeTruthy()
  })

  it('keeps the project, the folder refinement and "Sem projeto" across a trip out of the screen', async () => {
    function Host() {
      const [show, setShow] = useState(true)
      return (
        <BoardViewProvider>
          <button type="button" onClick={() => setShow((value) => !value)}>away and back</button>
          {show && <BoardScreen />}
        </BoardViewProvider>
      )
    }
    const folder = { id: 9, key: 'Pessoal/tn-sandbox', name: 'tn-sandbox', archived: false }
    registryAnswers({ workspaces: [{ ...REGISTRY.workspaces[0], projects: [folder] }, REGISTRY.workspaces[1]] })
    render(<Host />)
    await ready()
    const scope = () => screen.getByRole('combobox', { name: /Projeto/ })
    const pick = (name) => {
      fireEvent.click(scope())
      fireEvent.click(screen.getByRole('option', { name }))
    }
    pick('Sem projeto')
    pick('Pessoal')
    const folderSelect = () => screen.getByRole('combobox', { name: 'Pasta' })
    await ready()
    fireEvent.change(folderSelect(), { target: { value: 'Pessoal/tn-sandbox' } })
    fireEvent.click(button('away and back'))
    fireEvent.click(button('away and back'))
    await ready()
    expect(scope().textContent).toContain('Pessoal')
    expect(folderSelect().value).toBe('Pessoal/tn-sandbox')
    fireEvent.click(scope())
    expect(screen.getByRole('option', { name: 'Sem projeto' })).toBeTruthy()
  })

  it('a chunk that does not load keeps the title and offers to reload', async () => {
    vi.resetModules()
    vi.doMock('./BoardTab.jsx', () => { throw new Error('chunk failed') })
    const { default: Broken } = await import('./BoardScreen.jsx')
    const { workspacesApi: fresh } = await import('../../../../services/workspacesApi.js')
    vi.spyOn(fresh, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<Broken />)
    expect((await screen.findByRole('alert')).textContent).toContain('Não carregou.')
    expect(screen.getByRole('heading', { level: 1, name: 'Board' })).toBeTruthy()
    vi.doUnmock('./BoardTab.jsx')
  })
})

describe('BoardScreen: who waits for you (card 413)', () => {
  const KEY = 'Pessoal::claude::auto1'
  const waitingNames = async (hiddenKeys) => {
    registryAnswers()
    render(
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, ptyPersisted: { [KEY]: { needs_attention: true } }, hiddenKeys }}>
        <BoardScreen />
      </ProjectsSessionsContext.Provider>,
    )
    await ready()
    fireEvent.click(screen.getByRole('combobox', { name: /Projeto/ }))
    return screen.getAllByRole('option').map((option) => option.textContent).join('|')
  }

  it('counts a waiting session, but not one of an automation chat', async () => {
    expect(await waitingNames(new Set())).toMatch(/espera/)
    cleanup()
    expect(await waitingNames(new Set([KEY]))).not.toMatch(/espera/)
  })
})

describe('BoardScreen: /board?card=<id>', () => {
  it('opens the card and clears the address when it closes', async () => {
    registryAnswers()
    const replace = vi.fn()
    render(<BoardScreen search="?card=1" replace={replace} />)
    const dialog = await screen.findByRole('dialog', {}, { timeout: 5000 })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/board', window.history.state))
  })

  it.each(['', '?card=', '?card=abc', '?card=-1', '?other=1'])('asks for no card with %j', async (search) => {
    registryAnswers()
    render(<BoardScreen search={search} />)
    await ready()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
