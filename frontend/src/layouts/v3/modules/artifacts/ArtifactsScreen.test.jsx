// The Artefatos module: its header (h1, Projeto, "Mostrar arquivados"), the scope it reads, the notice below 1024 px,
// the empty state with the Arti and the failure of its lazy chunk. These cases come from the Artefatos tab of Projetos
// (artifactsInProjects, ProjectsScreen.workspaceTabs, ProjectsScreen.chunkFail), which left with the tab.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { chooseScope, findScopeCombobox, scopeCombobox, scopeValue } from '../../../../test/scopeCombobox.js'
import { warmArtifactsChunk } from '../../../../test/warmLazyTabChunks.js'
import { ArtifactsViewProvider } from '../../ArtifactsViewContext.jsx'
import { IslandProvider } from '../../IslandContext.jsx'
import { NARROW_WINDOW_QUERY } from '../../components/NarrowNotice/NarrowNotice.jsx'
import { resetProjectScopeMemoryForTests, writeProjectScope } from '../projects/projectScopeStorage.js'
import { ARTIFACTS, REGISTRY_RESPONSE, artifact } from './artifactFixtures.js'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import ArtifactsScreen from './ArtifactsScreen.jsx'

installDialogElementStub()

const json = (body) => ({ ok: true, status: 200, json: async () => body })

function mockData({ artifacts = ARTIFACTS, registry = REGISTRY_RESPONSE } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(registry)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  const requests = []
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    requests.push(String(url))
    return json({ artifacts })
  }))
  return requests
}

// A fetch that answers like the backend: `cliente_id` narrows the list. `hold` keeps the answer of a client pending
// ('pending'), or fails it ('fail').
function mockPerClient({ hold = {} } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY_RESPONSE)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  const requests = []
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    requests.push(String(url))
    const client = new URL(String(url), 'http://x').searchParams.get('cliente_id')
    if (hold[client] === 'pending') return new Promise(() => {})
    if (hold[client] === 'fail') return { ok: false, status: 500, json: async () => ({ success: false, error: 'boom' }) }
    const rows = client ? ARTIFACTS.filter((entry) => entry.project_id === client || entry.project_id.startsWith(`${client}/`)) : ARTIFACTS
    return json({ artifacts: rows })
  }))
  return requests
}

function installMatchMedia(narrow) {
  const state = { narrow, listeners: new Set() }
  window.matchMedia = (query) => ({
    media: query,
    get matches() { return query === NARROW_WINDOW_QUERY ? state.narrow : false },
    addEventListener: (_type, listener) => state.listeners.add(listener),
    removeEventListener: (_type, listener) => state.listeners.delete(listener),
  })
  return {
    set(value) {
      state.narrow = value
      for (const listener of [...state.listeners]) listener({ matches: value })
    },
  }
}

// The screen inside the providers of the shell, with a button that takes it away and back (a trip to a chat).
function Host({ report = () => {} }) {
  const [show, setShow] = useState(true)
  return (
    <ArtifactsViewProvider>
      <button type="button" onClick={() => setShow((value) => !value)}>to the chat and back</button>
      {show && <IslandProvider value={report}><ArtifactsScreen /></IslandProvider>}
    </ArtifactsViewProvider>
  )
}

// The names of the choices of the Projeto selector (opens the list and closes it again).
const scopeOptions = () => {
  const trigger = scopeCombobox()
  fireEvent.click(trigger)
  const names = screen.getAllByRole('option').filter((option) => option.hasAttribute('aria-selected'))
    .map((option) => option.querySelector('.v3-scope-combobox__text').textContent)
  fireEvent.keyDown(trigger, { key: 'Escape' })
  return names
}
const gallery = () => screen.findByRole('region', { name: 'Galeria de artefatos' })
const noticeHeading = () => screen.queryByRole('heading', { name: 'Abra no computador' })

async function renderLoaded() {
  render(<Host />)
  await findScopeCombobox()
  return gallery()
}

beforeAll(() => warmArtifactsChunk())

beforeEach(() => {
  resetDialogElementStubState()
  localStorage.clear()
  resetProjectScopeMemoryForTests()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete window.matchMedia
  localStorage.clear()
  resetProjectScopeMemoryForTests()
})

describe('ArtifactsScreen: header and gallery', () => {
  it('has one h1 "Artefatos" in every state, no second heading with that name, and sets the document title', async () => {
    mockData()
    render(<Host />)
    expect(screen.getByRole('heading', { level: 1, name: 'Artefatos' })).toBeTruthy()
    await gallery()
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1)
    expect(screen.queryByRole('heading', { level: 2, name: 'Artefatos' })).toBeNull()
    expect(document.title).toBe('Artefatos · TaskNexus')
  })

  it('opens with no filter applied: "Todos", every artifact of today, grouped with the registry names', async () => {
    const requests = mockData()
    const region = await renderLoaded()
    expect(scopeValue()).toBe('Todos')
    expect(await within(region).findByText('Relatório Q3')).toBeTruthy()
    expect(within(region).getByRole('heading', { name: /^Estudos \/ Lab/ })).toBeTruthy()
    expect(requests).toContain('/api/artifacts')
  })

  it('the Projeto chosen scopes the gallery and the request, and says so in the status region', async () => {
    const requests = mockData()
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    chooseScope('Estudos')
    await within(region).findByText('Lab notes')
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
    expect(requests).toContain('/api/artifacts?cliente_id=.w12')
    expect(screen.getByText('Mostrando artefatos de Estudos.', { selector: '[role="status"]' })).toBeTruthy()
  })

  it('"Mostrar arquivados" shows the archived artifacts', async () => {
    mockData()
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    expect(within(region).queryByText('Old thing')).toBeNull()
    fireEvent.click(screen.getByLabelText('Mostrar arquivados'))
    expect(await within(region).findByText('Old thing')).toBeTruthy()
  })

  it('has no "Só quem espera você" filter: it is about agents', async () => {
    mockData()
    await renderLoaded()
    expect(screen.queryByLabelText('Só quem espera você')).toBeNull()
  })

  it('with no artifact at all shows the Arti and the honest line, not the promise of the product card', async () => {
    mockData({ artifacts: [] })
    const region = await renderLoaded()
    expect(await within(region).findByRole('heading', { name: 'Nada guardado ainda' })).toBeTruthy()
    expect(within(region).getByText('Os arquivos que seus agentes gerarem aparecem aqui.')).toBeTruthy()
    expect(within(region).getByRole('img', { name: 'Arti, o robô dos Artefatos' })).toBeTruthy()
    expect(region.textContent).not.toContain('mesmo depois que o chat fechar')
  })

  it('with zero projects still offers "Todos" and "Novo projeto"', async () => {
    mockData({ artifacts: [], registry: { seeded: null, workspaces: [] } })
    await renderLoaded()
    fireEvent.click(scopeCombobox())
    expect(screen.getByRole('option', { name: /^Todos/ })).toBeTruthy()
    expect(screen.getByRole('option', { name: /^Novo projeto/ })).toBeTruthy()
  })
})

describe('ArtifactsScreen: the Projeto of this screen', () => {
  it('is saved in a key of its own: the one of Projetos and of the Board do not reach it', async () => {
    writeProjectScope('projects', 'Pessoal')
    writeProjectScope('board.default', '.w12')
    mockData()
    await renderLoaded()
    expect(scopeValue()).toBe('Todos')
    chooseScope('Estudos')
    expect(localStorage.getItem('tasknexus.v3.projectScope.artifacts')).toBe('.w12')
    expect(localStorage.getItem('tasknexus.v3.projectScope.projects')).toBe('Pessoal')
  })

  it('comes back as it was saved on this device', async () => {
    writeProjectScope('artifacts', 'Pessoal')
    mockData()
    await renderLoaded()
    await waitFor(() => expect(scopeValue()).toBe('Pessoal'))
  })

  it('a saved project that does not exist any more falls back to "Todos", says so aloud and does not rewrite the storage', async () => {
    writeProjectScope('artifacts', 'Gone')
    mockData()
    await renderLoaded()
    expect(scopeValue()).toBe('Todos')
    expect(await screen.findByText('O projeto que estava selecionado não existe mais. Mostrando todos.')).toBeTruthy()
    expect(localStorage.getItem('tasknexus.v3.projectScope.artifacts')).toBe('Gone')
  })
})

describe('ArtifactsScreen: "Sem projeto" that only an artifact creates (K12)', () => {
  it('is offered once the gallery reports a stray artifact, shows the strays, and survives a trip to the chat', async () => {
    mockData()
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    await waitFor(() => expect(scopeOptions()).toContain('Sem projeto'))
    chooseScope('Sem projeto')
    await within(region).findByText('Stray')
    expect(within(region).queryByText('Relatório Q3')).toBeNull()

    // away and back: the screen mounts again while the gallery has not answered yet
    fireEvent.click(screen.getByText('to the chat and back'))
    expect(screen.queryByRole('combobox')).toBeNull()
    fireEvent.click(screen.getByText('to the chat and back'))
    await gallery()
    expect(scopeValue()).toBe('Sem projeto')
    expect(scopeOptions()).toContain('Sem projeto')
    await within(await gallery()).findByText('Stray')
  })

  it('is not offered when every artifact has a place', async () => {
    mockData({ artifacts: ARTIFACTS.filter((entry) => !['a6', 'a7'].includes(entry.artifact_id)) })
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    // the whole list is on screen (not the skeleton), so the screen already knows there is no stray one
    expect(region.getAttribute('aria-busy')).toBeNull()
    expect(within(region).queryByText('Sem projeto')).toBeNull()
    expect(scopeOptions()).not.toContain('Sem projeto')
  })

  it('a card alone does not create it (the Board has its own option): the screen never reads the cards', async () => {
    mockData({ artifacts: [artifact(1, 'Pessoal/tn-sandbox', { title: 'Relatório Q3' })] })
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    expect(scopeOptions()).not.toContain('Sem projeto')
    expect(api.fetchCards).not.toHaveBeenCalled()
  })
})

// The list belongs to the project it was read for: changing the scope never shows the list of the one it left.
describe('ArtifactsScreen: changing the Projeto (the list belongs to the project it was read for)', () => {
  it('Pessoal -> Todos -> "Sem projeto" keeps "Sem projeto" and shows the stray artifact', async () => {
    const requests = mockPerClient()
    const region = await renderLoaded()
    await within(region).findByText('Stray')
    await waitFor(() => expect(scopeOptions()).toContain('Sem projeto'))
    chooseScope('Pessoal')
    await waitFor(() => expect(requests).toContain('/api/artifacts?cliente_id=Pessoal'))
    await within(region).findByText('Relatório Q3')
    await waitFor(() => expect(within(region).queryByText('Stray')).toBeNull())
    // the stray artifact is only known from "Todos" (a project's own read leaves it out)
    chooseScope('Todos')
    await within(region).findByText('Stray')
    await waitFor(() => expect(scopeOptions()).toContain('Sem projeto'))
    chooseScope('Sem projeto')
    await within(region).findByText('Stray')
    expect(scopeValue()).toBe('Sem projeto')
    expect(scopeOptions()).toContain('Sem projeto')
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
  })

  it('Pessoal -> Estudos with the new read pending shows the skeleton, not an empty gallery nor the old list', async () => {
    mockPerClient({ hold: { '.w12': 'pending' } })
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    chooseScope('Pessoal')
    await within(region).findByText('Relatório Q3')
    chooseScope('Estudos')
    await waitFor(() => expect(region.getAttribute('aria-busy')).toBe('true'))
    expect(within(region).getByRole('status').textContent).toMatch(/Carregando os artefatos/)
    expect(within(region).queryByText('Nada guardado ainda')).toBeNull()
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
  })

  it('Pessoal -> Estudos with the new read failing shows the error with "Tentar de novo", not an empty gallery', async () => {
    const requests = mockPerClient({ hold: { '.w12': 'fail' } })
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    chooseScope('Pessoal')
    await within(region).findByText('Relatório Q3')
    chooseScope('Estudos')
    await waitFor(() => expect(requests).toContain('/api/artifacts?cliente_id=.w12'))
    expect(await within(region).findByText('Não consegui carregar os artefatos.')).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    expect(within(region).queryByText('Nada guardado ainda')).toBeNull()
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
  })
})

describe('ArtifactsScreen: the filters of the gallery outlive the screen', () => {
  it('the search and "Mostrar arquivados" come back after a trip to the chat', async () => {
    mockData()
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    fireEvent.click(screen.getByLabelText('Mostrar arquivados'))
    await within(region).findByText('Old thing')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Old' } })
    expect(within(region).queryByText('Relatório Q3')).toBeNull()

    fireEvent.click(screen.getByText('to the chat and back'))
    fireEvent.click(screen.getByText('to the chat and back'))
    const again = await gallery()
    expect(screen.getByLabelText('Mostrar arquivados').checked).toBe(true)
    expect(screen.getByRole('searchbox').value).toBe('Old')
    expect(await within(again).findByText('Old thing')).toBeTruthy()
    expect(within(again).queryByText('Relatório Q3')).toBeNull()
  })
})

describe('ArtifactsScreen: window width', () => {
  it('below 1024 px shows only the title and "Abra no computador", with no select, no checkbox, no button and no link', async () => {
    installMatchMedia(true)
    mockData()
    render(<Host />)
    expect(await screen.findByRole('heading', { name: 'Abra no computador' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1, name: 'Artefatos' })).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Galeria de artefatos' })).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
    expect(screen.queryAllByRole('button').filter((node) => node.textContent !== 'to the chat and back')).toHaveLength(0)
  })

  it('swaps notice and gallery when the window crosses 1024 px, without a reload', async () => {
    const media = installMatchMedia(false)
    mockData()
    await renderLoaded()
    act(() => media.set(true))
    expect(noticeHeading()).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Galeria de artefatos' })).toBeNull()
    act(() => media.set(false))
    expect(await gallery()).toBeTruthy()
  })

  it('does not swap under an open dialog: it waits for the dialog to close', async () => {
    const media = installMatchMedia(false)
    mockData()
    await renderLoaded()
    chooseScope('Novo projeto')
    expect(document.querySelector('dialog[open]')).toBeTruthy()
    act(() => media.set(true))
    expect(noticeHeading()).toBeNull()
    const dialog = screen.getByRole('dialog', { hidden: true })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(noticeHeading()).toBeTruthy()
  })
})

describe('ArtifactsScreen: the registry', () => {
  it('a registry that fails shows the failure, with "Tentar de novo", and the h1 stays', async () => {
    mockData()
    workspacesApi.fetchWorkspaces.mockRejectedValueOnce(new Error('down'))
    render(<Host />)
    expect((await screen.findByRole('alert')).textContent).toContain('Não foi possível carregar o cadastro de projetos')
    expect(screen.getByRole('heading', { level: 1, name: 'Artefatos' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await gallery()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a registry that fails is told to the island as an alert, whose "Tentar de novo" reads it again', async () => {
    mockData()
    workspacesApi.fetchWorkspaces.mockRejectedValueOnce(new Error('down'))
    const report = vi.fn()
    const island = () => report.mock.lastCall[0]
    render(<Host report={report} />)
    await screen.findByRole('alert')
    expect(island()).toMatchObject({ moduleId: 'artifacts', state: 'alert', message: 'Não consegui carregar o cadastro de projetos.' })
    expect(island().actions.map((action) => action.label)).toEqual(['Tentar de novo'])
    expect(island().bubble).toBe('sticky')
    expect(island()).not.toHaveProperty('announce')

    act(() => { island().actions[0].onClick() })
    expect(island()).toMatchObject({ state: 'idle', loading: true })
    await gallery()
    expect(workspacesApi.fetchWorkspaces).toHaveBeenCalledTimes(2)
    expect(island()).toMatchObject({ state: 'idle', message: 'Pronto pra cuidar dos seus artefatos.', actions: [] })
    expect(island()).not.toHaveProperty('loading')
  })

  it('in a narrow window, where only the notice shows, the failure is announced', async () => {
    installMatchMedia(true)
    mockData()
    workspacesApi.fetchWorkspaces.mockRejectedValueOnce(new Error('down'))
    const report = vi.fn()
    render(<Host report={report} />)
    await waitFor(() => expect(report.mock.lastCall[0]).toMatchObject({ state: 'alert', bubble: 'sticky', failed: true, announce: true }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a chunk that does not load keeps the title and says "Não carregou."', async () => {
    vi.resetModules()
    vi.doMock('./ArtifactsTab.jsx', () => { throw new Error('Failed to fetch dynamically imported module') })
    const { default: Broken } = await import('./ArtifactsScreen.jsx')
    const { workspacesApi: fresh } = await import('../../../../services/workspacesApi.js')
    vi.spyOn(fresh, 'fetchWorkspaces').mockResolvedValue(REGISTRY_RESPONSE)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    render(<Broken />)
    expect((await screen.findByRole('alert')).textContent).toContain('Não carregou.')
    expect(screen.getByRole('heading', { level: 1, name: 'Artefatos' })).toBeTruthy()
    vi.doUnmock('./ArtifactsTab.jsx')
  })
})

describe('ArtifactsScreen: who waits for you (card 413)', () => {
  const KEY = 'Pessoal::claude::auto1'
  const waitingNames = async (hiddenKeys) => {
    mockData()
    render(
      <ProjectsSessionsContext.Provider value={{ ...INERT_SESSIONS, ptyPersisted: { [KEY]: { needs_attention: true } }, hiddenKeys }}>
        <Host />
      </ProjectsSessionsContext.Provider>,
    )
    await findScopeCombobox()
    await gallery()
    fireEvent.click(scopeCombobox())
    return screen.getAllByRole('option').map((option) => option.textContent).join('|')
  }

  it('counts a waiting session, but not one of an automation chat', async () => {
    expect(await waitingNames(new Set())).toMatch(/espera/)
    cleanup()
    expect(await waitingNames(new Set([KEY]))).not.toMatch(/espera/)
  })
})
