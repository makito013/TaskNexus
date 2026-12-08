// QA edge cases of the Artefatos module: a saved Projeto read on a cold start, storage that throws, the focus after
// the "Novo projeto" dialog and the reads the screen sends.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { chooseScope, findScopeCombobox, scopeCombobox, scopeValue } from '../../../../test/scopeCombobox.js'
import { warmArtifactsChunk } from '../../../../test/warmLazyTabChunks.js'
import { ArtifactsViewProvider } from '../../ArtifactsViewContext.jsx'
import { IslandProvider } from '../../IslandContext.jsx'
import { resetProjectScopeMemoryForTests, writeProjectScope } from '../projects/projectScopeStorage.js'
import { ARTIFACTS, REGISTRY_RESPONSE } from './artifactFixtures.js'
import ArtifactsScreen from './ArtifactsScreen.jsx'

installDialogElementStub()

const KEY = 'tasknexus.v3.projectScope.artifacts'
const FELL_BACK = 'O projeto que estava selecionado não existe mais. Mostrando todos.'
const HOMELESS = ['a6', 'a7']

function mockData({ artifacts = ARTIFACTS } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY_RESPONSE)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
  const calls = []
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    calls.push({ url: String(url), method: options?.method ?? 'GET' })
    return { ok: true, status: 200, json: async () => ({ artifacts }) }
  }))
  return calls
}

const gallery = () => screen.findByRole('region', { name: 'Galeria de artefatos' })

async function renderLoaded() {
  render(
    <ArtifactsViewProvider>
      <IslandProvider value={() => {}}><ArtifactsScreen /></IslandProvider>
    </ArtifactsViewProvider>,
  )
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
  localStorage.clear()
  resetProjectScopeMemoryForTests()
})

describe('ArtifactsScreen QA: the saved Projeto on a cold start', () => {
  it('a saved "Sem projeto" is confirmed by the first read and shows only the strays', async () => {
    writeProjectScope('artifacts', '__none')
    const calls = mockData()
    const region = await renderLoaded()
    expect(await within(region).findByText('Stray')).toBeTruthy()
    expect(within(region).queryByText('Relatório Q3')).toBeNull()
    expect(scopeValue()).toBe('Sem projeto')
    expect(calls.map((call) => call.url)).toContain('/api/artifacts')
    expect(screen.queryByText(FELL_BACK)).toBeNull()
  })

  it('a saved "Sem projeto" with nothing outside any project falls back to "Todos" and keeps the storage', async () => {
    writeProjectScope('artifacts', '__none')
    mockData({ artifacts: ARTIFACTS.filter((entry) => !HOMELESS.includes(entry.artifact_id)) })
    const region = await renderLoaded()
    expect(await within(region).findByText('Relatório Q3')).toBeTruthy()
    await waitFor(() => expect(scopeValue()).toBe('Todos'))
    expect(localStorage.getItem(KEY)).toBe('__none')
  })

  it('a saved archived project falls back while archived are hidden and comes back with "Mostrar arquivados"', async () => {
    const archived = REGISTRY_RESPONSE.workspaces.find((workspace) => workspace.archived)
    expect(archived).toBeTruthy()
    writeProjectScope('artifacts', archived.key)
    mockData()
    await renderLoaded()
    expect(scopeValue()).toBe('Todos')
    expect(await screen.findByText(FELL_BACK)).toBeTruthy()
    expect(localStorage.getItem(KEY)).toBe(archived.key)
    fireEvent.click(screen.getByLabelText('Mostrar arquivados'))
    await waitFor(() => expect(scopeValue()).toContain(archived.name))
  })

  it('storage that throws on read and write opens on "Todos" and still lets the person choose', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    mockData()
    const region = await renderLoaded()
    expect(scopeValue()).toBe('Todos')
    chooseScope('Estudos')
    expect(scopeValue()).toBe('Estudos')
    expect(await within(region).findByText('Lab notes')).toBeTruthy()
  })
})

describe('ArtifactsScreen QA: "Novo projeto" and the reads of the module', () => {
  it('cancelling "Novo projeto" gives the focus back to the Projeto selector and keeps the choice', async () => {
    mockData()
    await renderLoaded()
    chooseScope('Novo projeto')
    const dialog = screen.getByRole('dialog', { hidden: true })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(document.activeElement).toBe(scopeCombobox()))
    expect(scopeValue()).toBe('Todos')
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  it('only sends GET requests through mount, scope changes and "Mostrar arquivados"', async () => {
    const calls = mockData()
    const region = await renderLoaded()
    await within(region).findByText('Relatório Q3')
    chooseScope('Estudos')
    fireEvent.click(screen.getByLabelText('Mostrar arquivados'))
    chooseScope('Todos')
    await within(region).findByText('Relatório Q3')
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.filter((call) => call.method !== 'GET')).toEqual([])
  })
})
