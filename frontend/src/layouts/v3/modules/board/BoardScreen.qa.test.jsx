// QA additions for the Board module: edges of the saved project, storage failures, the required destination,
// the old addresses and the single poll.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { warmBoardChunk } from '../../../../test/warmLazyTabChunks.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import AppV3 from '../../AppV3.jsx'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import { resetProjectScopeMemoryForTests, writeProjectScope } from '../projects/projectScopeStorage.js'
import BoardScreen from './BoardScreen.jsx'
import { CARDS, COLUMNS } from './boardFixtures.js'

installDialogElementStub()
// The board is a lazy chunk: warm it so the first test does not pay for the cold import on a loaded machine.
beforeAll(() => warmBoardChunk())

const KEY = 'tasknexus.v3.projectScope.board.default'
const workspace = (id, key, name, extra = {}) => ({ id, key, name, origin: 'v3', archived: false, projects: [], ...extra })
const ONE = { workspaces: [workspace(1, 'Pessoal', 'Pessoal')] }
const TWO = { workspaces: [workspace(1, 'Pessoal', 'Pessoal'), workspace(2, 'podesubir', 'Pode Subir')] }

const reset = () => {
  localStorage.clear()
  resetProjectScopeMemoryForTests()
}
beforeEach(() => {
  reset()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue(COLUMNS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue(CARDS)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  reset()
  window.history.replaceState(null, '', '/')
})

const registryAnswers = (response = TWO) => vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(response)
const loaded = () => screen.findByRole('region', { name: 'Board' }, { timeout: 5000 })
const button = (name) => screen.getByRole('button', { name })
const ready = async () => {
  await loaded()
  await waitFor(() => expect(button('Novo card').getAttribute('aria-disabled')).toBeNull())
}
const scopeBox = () => screen.getByRole('combobox', { name: /^Projeto/ })
const pick = (name) => {
  fireEvent.click(scopeBox())
  fireEvent.click(screen.getByRole('option', { name }))
}
const optionTexts = () => within(screen.getByRole('listbox')).getAllByRole('option').map((option) => option.querySelector('.v3-scope-combobox__text')?.textContent)

// Fills the title, tries to create and says what the dialog did.
async function submitNewCard(dialog) {
  fireEvent.change(within(dialog).getByLabelText('Título'), { target: { value: 'x' } })
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Criar card' }))
  })
}

describe('BoardScreen (QA)', () => {
  it('with no project at all the selector stays, offering only "Todos" and "Novo projeto"', async () => {
    registryAnswers({ workspaces: [] })
    api.fetchCards.mockResolvedValue([])
    render(<BoardScreen />)
    await loaded()
    fireEvent.click(scopeBox())
    expect(optionTexts()).toEqual(['Todos', 'Novo projeto'])
  })

  it.each([['one project', ONE], ['several projects', TWO]])(
    '"Sem projeto" requires choosing the destination with %s',
    async (_label, registry) => {
      writeProjectScope('board.default', '__none')
      registryAnswers(registry)
      api.fetchCards.mockResolvedValue([...CARDS, { ...CARDS[0], id: 999, projeto_id: 'stray' }])
      const create = vi.spyOn(api, 'createCard').mockResolvedValue({})
      render(<BoardScreen />)
      await ready()
      expect(scopeBox().textContent).toContain('Sem projeto')
      fireEvent.click(button('Novo card'))
      const dialog = await screen.findByRole('dialog', { name: 'Novo card' })
      await submitNewCard(dialog)
      expect(within(dialog).getByText('Escolha onde o card fica.')).toBeTruthy()
      expect(create).not.toHaveBeenCalled()
    },
  )

  it('the column button requires the destination too, and sends the card once it is chosen', async () => {
    registryAnswers()
    const create = vi.spyOn(api, 'createCard').mockResolvedValue({ ...CARDS[0], id: 500 })
    render(<BoardScreen />)
    await ready()
    fireEvent.click(button('Adicionar card na coluna A fazer'))
    const dialog = await screen.findByRole('dialog', { name: 'Novo card' })
    await submitNewCard(dialog)
    expect(create).not.toHaveBeenCalled()
    const place = within(dialog).getByRole('combobox', { name: 'Projeto' })
    const option = within(place).getByRole('option', { name: /Pode Subir/ })
    fireEvent.change(place, { target: { value: option.value } })
    expect(within(dialog).queryByText('Escolha onde o card fica.')).toBeNull()
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Criar card' }))
    })
    expect(create).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(create.mock.calls[0])).toContain('podesubir')
  })

  it('with a single project "Todos" prefills it and sends without asking', async () => {
    registryAnswers(ONE)
    const create = vi.spyOn(api, 'createCard').mockResolvedValue({ ...CARDS[0], id: 501 })
    render(<BoardScreen />)
    await ready()
    fireEvent.click(button('Novo card'))
    await submitNewCard(await screen.findByRole('dialog', { name: 'Novo card' }))
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('works when the storage cannot be read: "Todos", no error', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    registryAnswers()
    render(<BoardScreen />)
    await ready()
    expect(scopeBox().textContent).toContain('Todos')
    expect(screen.queryByRole('alert')).toBeNull()
    pick('Pessoal')
    cleanup()
    render(<BoardScreen />)
    await ready()
    expect(scopeBox().textContent).toContain('Pessoal')
  })

  it('a saved archived project shows "Todos" while hidden, keeps the storage and returns with the archived ones', async () => {
    writeProjectScope('board.default', 'old')
    registryAnswers({ workspaces: [...TWO.workspaces, workspace(3, 'old', 'Antigo', { archived: true })] })
    render(<BoardScreen />)
    await ready()
    expect(scopeBox().textContent).toContain('Todos')
    expect(localStorage.getItem(KEY)).toBe('old')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Mostrar arquivados' }))
    await waitFor(() => expect(scopeBox().textContent).toContain('Antigo'))
  })

  it('a project created while the registry cannot be read again does not break the board', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValueOnce(TWO).mockRejectedValue(new Error('down'))
    vi.spyOn(workspacesApi, 'createWorkspace').mockResolvedValue({ workspace: workspace(9, '.w9', 'Estudos') })
    render(<BoardScreen />)
    await ready()
    pick('Novo projeto, abre uma janela')
    fireEvent.change(screen.getByLabelText('Nome do projeto'), { target: { value: 'Estudos' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Criar projeto', hidden: true }))
    })
    expect(screen.getByRole('region', { name: 'Board' })).toBeTruthy()
    expect(scopeBox().textContent).toContain('Carregando projetos')
  })

  it('shows how many sessions wait for the person on each project', async () => {
    registryAnswers()
    const persisted = {
      'Pessoal::claude::1': { needs_attention: true },
      'Pessoal::claude::2': { needs_attention: true },
      'podesubir::claude::1': { needs_attention: false },
    }
    render(
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, ptyPersisted: persisted }}>
        <BoardScreen />
      </ProjectsSessionsContext.Provider>,
    )
    await ready()
    fireEvent.click(scopeBox())
    expect(screen.getByRole('option', { name: 'Pessoal, 2 esperando você' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Pode Subir' })).toBeTruthy()
  })

  it('polls the cards once per mounted board, also after leaving the module and coming back', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    registryAnswers()
    window.history.replaceState(null, '', '/board')
    render(<AppV3 initialTheme="light" />)
    await ready()
    const callsIn = async (ms) => {
      api.fetchCards.mockClear()
      await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      return api.fetchCards.mock.calls.length
    }
    const first = await callsIn(30000)
    expect(first).toBeGreaterThan(0)
    for (let trip = 0; trip < 2; trip += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Tarefas' }))
      expect(await callsIn(30000)).toBe(0)
      fireEvent.click(screen.getByRole('button', { name: 'Board' }))
      await ready()
    }
    expect(await callsIn(30000)).toBeLessThanOrEqual(first + 1)
  })
})

describe('Old Board addresses (QA)', () => {
  it.each(['/browser?x=1', '/browser/'])('replaces %s with /board', async (address) => {
    registryAnswers()
    window.history.replaceState(null, '', address)
    const push = vi.spyOn(window.history, 'pushState')
    render(<AppV3 initialTheme="light" />)
    await waitFor(() => expect(window.location.pathname).toBe('/board'))
    expect(push).not.toHaveBeenCalled()
    await loaded()
  })
})
