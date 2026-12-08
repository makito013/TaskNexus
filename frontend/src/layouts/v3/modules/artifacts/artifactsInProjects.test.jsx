// The Artefatos tab inside the Projetos screen: what the screen hands it (the registry, the header's workspace,
// "Mostrar arquivados") and the "Sem workspace" option that an artifact alone can create (K12): the screen
// keeps a saved "Sem workspace" while the tab has not answered yet.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { ProjectsViewProvider } from '../../ProjectsViewContext.jsx'
import ProjectsScreen from '../projects/ProjectsScreen.jsx'
import { ARTIFACTS, REGISTRY_RESPONSE, artifact } from './artifactFixtures.js'
import { warmArtifactsChunk, warmBoardChunk } from '../../../../test/warmLazyTabChunks.js'
import { chooseScope, scopeCombobox, scopeValue } from '../../../../test/scopeCombobox.js'

installDialogElementStub()

const json = (body) => ({ ok: true, status: 200, json: async () => body })

function mockData({ artifacts = ARTIFACTS, cards = [] } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY_RESPONSE)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchCards').mockResolvedValue(cards)
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([{ slug: 'a_fazer', label: 'A fazer', position: 1, is_done: false }])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  const requests = []
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    requests.push(String(url))
    return json({ artifacts })
  }))
  return requests
}

// The scope plays the address: it outlives the screen (a trip to the chat and back) and a choice of the selector
// changes it, remounting the screen on it as the shell does.
function Host() {
  const [show, setShow] = useState(true)
  const [workspaceKey, setWorkspaceKey] = useState('')
  return (
    <ProjectsViewProvider>
      <button onClick={() => setShow((value) => !value)}>to the chat and back</button>
      {show && (
        <IslandProvider value={() => {}}>
          <ProjectsScreen key={workspaceKey} workspaceKey={workspaceKey} onScopeSelect={setWorkspaceKey} />
        </IslandProvider>
      )}
    </ProjectsViewProvider>
  )
}

const tab = (name) => screen.getByRole('tab', { name })
// The names of the choices of the Projeto selector (opens the list and closes it again).
const workspaceOptions = () => {
  const trigger = scopeCombobox()
  fireEvent.click(trigger)
  const names = screen.getAllByRole('option').filter((option) => option.hasAttribute('aria-selected'))
    .map((option) => option.querySelector('.v3-scope-combobox__text').textContent)
  fireEvent.keyDown(trigger, { key: 'Escape' })
  return names
}
// Chooses a scope, which remounts the screen, and opens the Artefatos tab on the new one.
async function chooseScopeAndOpenTab(name, heading = name) {
  chooseScope(name)
  await screen.findByRole('heading', { level: 1, name: heading })
  fireEvent.click(await screen.findByRole('tab', { name: 'Artefatos' }))
}
const gallery = () => screen.findByRole('region', { name: 'Galeria de artefatos' })

beforeAll(() => Promise.all([warmBoardChunk(), warmArtifactsChunk()]))

beforeEach(() => {
  resetDialogElementStubState()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

async function renderLoaded() {
  render(<Host />)
  await screen.findByRole('button', { name: 'Gerenciar pastas' })
}

describe('the Artefatos tab of the Projetos screen', () => {
  it('opens the gallery in the tab panel, with the registry names', async () => {
    mockData()
    await renderLoaded()
    fireEvent.click(tab('Artefatos'))
    const region = await gallery()
    expect(await within(region).findByText('Relatório Q3')).toBeTruthy()
    expect(within(region).getByRole('heading', { name: /^Estudos \/ Lab/ })).toBeTruthy()
    expect(screen.getByRole('tabpanel').contains(region)).toBe(true)
    expect(screen.getByRole('heading', { name: 'Artefatos', level: 2 })).toBeTruthy()
  })

  it('the workspace chosen in the header scopes the gallery and the request', async () => {
    const requests = mockData()
    await renderLoaded()
    await chooseScopeAndOpenTab('Estudos')
    const region = await gallery()
    await within(region).findByText('Lab notes')
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
    expect(requests).toContain('/api/artifacts?cliente_id=.w12')
  })

  it('"Mostrar arquivados" is the one of the header', async () => {
    mockData()
    await renderLoaded()
    fireEvent.click(tab('Artefatos'))
    const region = await gallery()
    await within(region).findByText('Relatório Q3')
    expect(within(region).queryByText('Old thing')).toBeNull()
    fireEvent.click(screen.getByLabelText('Mostrar arquivados'))
    expect(await within(region).findByText('Old thing')).toBeTruthy()
  })
})

describe('"Sem workspace" that only an artifact creates (K12)', () => {
  it('is offered once the tab reports a stray artifact, selecting it shows the strays, and it survives a trip to the chat', async () => {
    mockData()
    await renderLoaded()
    expect(workspaceOptions()).not.toContain('Sem projeto')
    fireEvent.click(tab('Artefatos'))
    await within(await gallery()).findByText('Relatório Q3')
    await waitFor(() => expect(workspaceOptions()).toContain('Sem projeto'))
    await chooseScopeAndOpenTab('Sem projeto')
    const region = await gallery()
    await within(region).findByText('Stray')
    expect(within(region).queryByText('Relatório Q3')).toBeNull()

    // away and back: the screen mounts again while the tab has not answered yet
    fireEvent.click(screen.getByText('to the chat and back'))
    expect(screen.queryByRole('tablist')).toBeNull()
    fireEvent.click(screen.getByText('to the chat and back'))
    await gallery()
    expect(tab('Artefatos').getAttribute('aria-selected')).toBe('true')
    expect(scopeValue()).toBe('Sem projeto')
    expect(workspaceOptions()).toContain('Sem projeto')
    await within(await gallery()).findByText('Stray')
  })

  it('is not offered when every artifact has a place', async () => {
    mockData({ artifacts: ARTIFACTS.filter((entry) => !['a6', 'a7'].includes(entry.artifact_id)) })
    await renderLoaded()
    fireEvent.click(tab('Artefatos'))
    await within(await gallery()).findByText('Relatório Q3')
    await waitFor(() => expect(screen.queryByRole('status', { name: /Carregando/ })).toBeNull())
    expect(workspaceOptions()).not.toContain('Sem projeto')
  })

  it('a card alone no longer creates it: Projetos does not read the cards (the Board has its own option)', async () => {
    mockData({
      artifacts: [artifact(1, 'Pessoal/tn-sandbox', { title: 'Relatório Q3' })],
      cards: [{ id: 1, titulo: 'Stray card', projeto_id: 'NewCo/x', parent_id: null, status: 'a_fazer', questions: [], subcards: [], imagens: [] }],
    })
    await renderLoaded()
    fireEvent.click(tab('Artefatos'))
    await within(await gallery()).findByText('Relatório Q3')
    await waitFor(() => expect(screen.queryByRole('status', { name: /Carregando/ })).toBeNull())
    expect(workspaceOptions()).not.toContain('Sem projeto')
    expect(api.fetchCards).not.toHaveBeenCalled()
  })
})

// A fetch that answers like the backend: `cliente_id` narrows the list. `hold` keeps the answer of a client
// pending ('pending'), or fails it ('fail').
function mockPerClient({ hold = {} } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY_RESPONSE)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchCards').mockResolvedValue([])
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([{ slug: 'a_fazer', label: 'A fazer', position: 1, is_done: false }])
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

async function openArtifactsTab() {
  await renderLoaded()
  fireEvent.click(tab('Artefatos'))
  await within(await gallery()).findByText('Relatório Q3')
  await waitFor(() => expect(workspaceOptions()).toContain('Sem projeto'))
}

// The scope is the address: choosing another one remounts the screen (on the Chats tab), so the list of the tab can
// never be the one read for the scope it left.
describe('changing the project and opening the Artefatos tab (the list belongs to the project it was read for)', () => {
  it('Pessoal -> Todos -> "Sem projeto" keeps "Sem projeto" and shows the stray artifact', async () => {
    const requests = mockPerClient()
    await openArtifactsTab()
    await chooseScopeAndOpenTab('Pessoal')
    await waitFor(() => expect(requests).toContain('/api/artifacts?cliente_id=Pessoal'))
    await within(await gallery()).findByText('Relatório Q3')
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Galeria de artefatos' })).queryByText('Stray')).toBeNull())
    // the stray artifact is only known from "Todos" (a project's own read leaves it out)
    await chooseScopeAndOpenTab('Todos', 'Projetos e agentes')
    await within(await gallery()).findByText('Stray')
    await waitFor(() => expect(workspaceOptions()).toContain('Sem projeto'))
    await chooseScopeAndOpenTab('Sem projeto')
    // the unfiltered read comes back: the strays are shown and the choice was never thrown away
    const region = await gallery()
    await within(region).findByText('Stray')
    expect(scopeValue()).toBe('Sem projeto')
    expect(workspaceOptions()).toContain('Sem projeto')
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
  })

  it('Pessoal -> Estudos with the new read pending shows the skeleton, not an empty gallery nor the old list', async () => {
    mockPerClient({ hold: { '.w12': 'pending' } })
    await openArtifactsTab()
    await chooseScopeAndOpenTab('Pessoal')
    await within(await gallery()).findByText('Relatório Q3')
    await chooseScopeAndOpenTab('Estudos')
    const region = await gallery()
    await waitFor(() => expect(region.getAttribute('aria-busy')).toBe('true'))
    expect(within(region).getByRole('status').textContent).toMatch(/Carregando os artefatos/)
    expect(within(region).queryByText('Nenhum artefato ainda')).toBeNull()
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
  })

  it('Pessoal -> Estudos with the new read failing shows the error with "Tentar de novo", not an empty gallery', async () => {
    const requests = mockPerClient({ hold: { '.w12': 'fail' } })
    await openArtifactsTab()
    await chooseScopeAndOpenTab('Pessoal')
    await within(await gallery()).findByText('Relatório Q3')
    await chooseScopeAndOpenTab('Estudos')
    const region = await gallery()
    await waitFor(() => expect(requests).toContain('/api/artifacts?cliente_id=.w12'))
    expect(await within(region).findByText('Não consegui carregar os artefatos.')).toBeTruthy()
    expect(within(region).getByRole('button', { name: 'Tentar de novo' })).toBeTruthy()
    expect(within(region).queryByText('Nenhum artefato ainda')).toBeNull()
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
  })
})
