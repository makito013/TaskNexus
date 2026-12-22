import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { api } from '../../services/api.js'
import { automationsApi } from '../../services/automationsApi.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import AppV3 from './AppV3.jsx'
import { BOARD_COLUMNS, CAPABILITIES, automation, eventAutomation, run } from './modules/automations/automationsFixtures.js'

installDialogElementStub()

function startAt(pathname) {
  window.history.replaceState({}, '', pathname)
}

describe('AppV3 with Automações', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
    vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
    vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
    vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
    vi.spyOn(automationsApi, 'fetchCapabilities').mockResolvedValue(CAPABILITIES)
    vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([automation()])
    vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [], next_before: null })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
    startAt('/')
  })

  it('lists Automações in the rail with an icon and no pet, between Board and Artefatos', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    const button = screen.getByRole('button', { name: 'Automações' })
    expect(button.querySelector('svg')).toBeTruthy()
    expect(button.querySelector('[class*="v3-pet"]')).toBeNull()
    const labels = [...document.querySelectorAll('.v3-rail__item, nav button')].map((node) => node.getAttribute('aria-label')).filter(Boolean)
    expect(labels.indexOf('Automações')).toBeGreaterThan(labels.findIndex((label) => label?.startsWith('Board')))
    expect(labels.indexOf('Automações')).toBeLessThan(labels.findIndex((label) => label?.startsWith('Artefatos')))
  })

  it('opens the module on its route, speaks with the borrowed pet and walks the tabs and back', async () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Automações' }))
    expect(window.location.pathname).toBe('/automations')
    expect(screen.getByRole('heading', { level: 1, name: 'Automações' })).toBeTruthy()
    expect(document.querySelector('.v3-island .v3-pet--kan, [aria-label="Equipe"] .v3-pet--kan')).toBeTruthy()
    await screen.findByText('Revisar card')

    fireEvent.click(screen.getByRole('tab', { name: 'Execuções' }))
    expect(window.location.pathname).toBe('/automations/runs')
    await screen.findByText('Nenhuma execução ainda.')

    window.history.back()
    await waitFor(() => expect(window.location.pathname).toBe('/automations'))
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Automações' }).getAttribute('aria-selected')).toBe('true'))
  })

  it('the tab of the runs lives in the address, with no new entry in the history', async () => {
    automationsApi.fetchRuns.mockResolvedValue({ runs: [run({ id: 'f', status: 'failed', ended_at: 5 })], next_before: null })
    vi.spyOn(automationsApi, 'fetchRun').mockResolvedValue(run({ id: 'f', status: 'failed', ended_at: 5 }))
    startAt('/automations/runs?run=f')
    render(<AppV3 initialTheme="light" />)
    await waitFor(() => expect(document.querySelector('[data-run-id="f"]')).toBeTruthy())
    expect(window.location.search).toBe('?run=f&view=errors')
    const entries = window.history.length
    fireEvent.click(screen.getByRole('radio', { name: /^Concluídas/ }))
    expect(window.location.search).toBe('?view=done')
    expect(await screen.findByText('Nenhuma execução concluída ainda.')).toBeTruthy()
    expect(window.history.length).toBe(entries)
  })

  it('opens the editor of a new automation from its route', async () => {
    startAt('/automations/new')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
  })

  it('sends an unknown path under /automations to the default module', () => {
    startAt('/automations/whatever')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/tasks')
  })
})

describe('AppV3: leaving the automation editor (card 412)', () => {
  const draftOf = (id) => JSON.parse(window.localStorage.getItem(`tasknexus.v3.automations.draft.${id}`) ?? 'null')
  const dialog = () => document.querySelector('dialog')
  const editName = (value) => fireEvent.change(screen.getByLabelText('Nome da automação'), { target: { value } })

  beforeEach(() => {
    window.localStorage.clear()
    vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
    vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
    vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
    vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
    vi.spyOn(automationsApi, 'fetchCapabilities').mockResolvedValue(CAPABILITIES)
    vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([automation()])
    vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [], next_before: null })
    vi.spyOn(automationsApi, 'fetchCommands').mockResolvedValue([])
    vi.spyOn(automationsApi, 'previewCommand').mockResolvedValue({ mode: 'inline_data', text: 'x', env: null, problems: [] })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
    startAt('/')
  })

  async function openEditorFromList(props = {}) {
    startAt('/automations')
    render(<AppV3 initialTheme="light" {...props} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Editar Revisar card' }))
    await screen.findByLabelText('Nome da automação')
    expect(window.location.pathname).toBe('/automations/7')
  }

  it('without changes the rail just goes, with no question', async () => {
    await openEditorFromList()
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(window.location.pathname).toBe('/board')
    expect(dialog()).toBeNull()
  })

  it('with changes the rail asks once, "Continuar editando" stays, and leaving goes to the rail destination with the draft', async () => {
    await openEditorFromList()
    editName('Changed')
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(window.location.pathname).toBe('/automations/7')
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(document.querySelectorAll('dialog')).toHaveLength(1)
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Continuar editando' }))
    expect(window.location.pathname).toBe('/automations/7')
    expect(screen.getByLabelText('Nome da automação').value).toBe('Changed')

    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Sair e guardar rascunho' }))
    expect(window.location.pathname).toBe('/board')
    expect(draftOf(7).form.name).toBe('Changed')
  })

  it('a colleague of the island asks too, and leaving opens that module', async () => {
    await openEditorFromList()
    editName('Changed')
    fireEvent.click(screen.getByRole('button', { name: /^Abrir Board/ }))
    expect(window.location.pathname).toBe('/automations/7')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Sair e guardar rascunho' }))
    expect(window.location.pathname).toBe('/board')
    expect(draftOf(7).form.name).toBe('Changed')
  })

  it('the rail button of Automações itself does not ask (it stays on the editor)', async () => {
    await openEditorFromList()
    editName('Changed')
    fireEvent.click(screen.getByRole('button', { name: 'Automações' }))
    expect(dialog()).toBeNull()
    expect(window.location.pathname).toBe('/automations/7')
  })

  it('the browser back asks, keeps the editor address, and "Descartar" really goes back', async () => {
    await openEditorFromList()
    editName('Changed')
    window.history.back()
    await waitFor(() => expect(dialog()).toBeTruthy())
    expect(window.location.pathname).toBe('/automations/7')
    expect(screen.getByLabelText('Nome da automação').value).toBe('Changed')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Descartar' }))
    await waitFor(() => expect(window.location.pathname).toBe('/automations'))
    await screen.findByRole('button', { name: 'Editar Revisar card' })
    expect(draftOf(7)).toBeNull()
  })

  it('the switch to the V2 asks first and only switches after the person leaves', async () => {
    const onSwitchToV2 = vi.fn()
    await openEditorFromList({ onSwitchToV2 })
    editName('Changed')
    // Before any choice, closing or reloading the tab asks (CA05).
    const before = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(before)
    expect(before.defaultPrevented).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Voltar para a V2/ }))
    expect(onSwitchToV2).not.toHaveBeenCalled()
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Continuar editando' }))
    expect(onSwitchToV2).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Voltar para a V2/ }))
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Sair e guardar rascunho' }))
    expect(onSwitchToV2).toHaveBeenCalledTimes(1)
    expect(draftOf(7).form.name).toBe('Changed')
    // The page reloads next: the browser's own "leave the page?" must not ask again.
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it('without changes the switch to the V2 goes at once', async () => {
    const onSwitchToV2 = vi.fn()
    await openEditorFromList({ onSwitchToV2 })
    fireEvent.click(screen.getByRole('button', { name: /Voltar para a V2/ }))
    expect(onSwitchToV2).toHaveBeenCalledTimes(1)
  })

  it('saving goes back to the list with the saved row focused, and asks nothing on the way', async () => {
    vi.spyOn(automationsApi, 'updateAutomation').mockResolvedValue(automation({ name: 'Renamed' }))
    await openEditorFromList()
    editName('Renamed')
    automationsApi.fetchAutomations.mockResolvedValue([automation({ name: 'Renamed' })])
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(window.location.pathname).toBe('/automations'))
    expect(dialog()).toBeNull()
    const open = await screen.findByRole('button', { name: 'Editar Renamed' })
    await waitFor(() => expect(document.activeElement).toBe(open))
    expect(draftOf(7)).toBeNull()
  })
})

describe('AppV3: the copy of an automation (card 410)', () => {
  const nameField = () => screen.getByLabelText('Nome da automação')

  beforeEach(() => {
    window.localStorage.clear()
    vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
    vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
    vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
    vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
    vi.spyOn(automationsApi, 'fetchCapabilities').mockResolvedValue(CAPABILITIES)
    vi.spyOn(automationsApi, 'fetchAutomations').mockResolvedValue([automation()])
    vi.spyOn(automationsApi, 'fetchRuns').mockResolvedValue({ runs: [], next_before: null })
    vi.spyOn(automationsApi, 'fetchCommands').mockResolvedValue([])
    vi.spyOn(automationsApi, 'previewCommand').mockResolvedValue({ mode: 'inline_data', text: 'x', env: null, problems: [] })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
    startAt('/')
  })

  it('opens filled in from its address', async () => {
    startAt('/automations/7/clone')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    await waitFor(() => expect(nameField().value).toBe('Cópia de Revisar card'))
  })

  it('lands on the list when the id of the source is malformed', async () => {
    startAt('/automations/0/clone')
    render(<AppV3 initialTheme="light" />)
    await waitFor(() => expect(window.location.pathname).toBe('/automations'))
    await screen.findByRole('button', { name: 'Editar Revisar card' })
  })

  it('saves the copy and lists it beside the source as never run nor fired', async () => {
    const source = eventAutomation({ fire_count: 3, last_run: { id: 'r', status: 'succeeded', ended_at: 1765300100 } })
    const copy = eventAutomation({ id: 12, name: 'Cópia de Revisar ao entrar em Review' })
    api.fetchBoardColumns.mockResolvedValue(BOARD_COLUMNS)
    automationsApi.fetchAutomations.mockResolvedValue([source])
    const create = vi.spyOn(automationsApi, 'createAutomation').mockImplementation(() => {
      automationsApi.fetchAutomations.mockResolvedValue([source, copy])
      return Promise.resolve(copy)
    })
    startAt('/automations/9/clone')
    render(<AppV3 initialTheme="light" />)
    await waitFor(() => expect(nameField().value).toBe(copy.name))
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(window.location.pathname).toBe('/automations'))
    expect(create).toHaveBeenCalledTimes(1)
    const rowOf = async (name) => (await screen.findByRole('button', { name: `Editar ${name}` })).closest('li')
    const row = await rowOf(copy.name)
    expect(row.textContent).toContain('Nunca rodou')
    expect(row.textContent).toContain('Nunca disparou.')
    expect((await rowOf(source.name)).textContent).toContain('Disparou 3 vezes')
  })

  it('asks before the browser leaves a changed copy for "Nova automação", which opens blank', async () => {
    startAt('/automations/new')
    window.history.pushState({}, '', '/automations/7/clone')
    render(<AppV3 initialTheme="light" />)
    await screen.findByRole('heading', { level: 1, name: 'Nova automação' })
    fireEvent.change(await screen.findByLabelText('Nome da automação'), { target: { value: 'My copy' } })
    window.history.back()
    await waitFor(() => expect(document.querySelector('dialog')).toBeTruthy())
    expect(window.location.pathname).toBe('/automations/7/clone')
    fireEvent.click(within(document.querySelector('dialog')).getByRole('button', { name: 'Sair e guardar rascunho' }))
    await waitFor(() => expect(window.location.pathname).toBe('/automations/new'))
    await waitFor(() => expect(nameField().value).toBe(''))
    expect(window.localStorage.getItem('tasknexus.v3.automations.draft.new')).toBeNull()
  })
})
