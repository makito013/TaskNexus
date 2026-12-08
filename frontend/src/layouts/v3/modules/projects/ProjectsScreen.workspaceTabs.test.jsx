// The Artefatos tab of the Projetos screen: the narrow-window notice, the keyboard focus and the filters of
// the header. The Board cases that lived here are in modules/board/BoardScreen.test.jsx.
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import { IslandProvider } from '../../IslandContext.jsx'
import { NARROW_WINDOW_QUERY } from '../../components/NarrowNotice/NarrowNotice.jsx'
import ProjectsScreenHost from '../../testHelpers/ProjectsScreenHost.jsx'
import { chooseScope, findScopeCombobox, scopeValue } from '../../../../test/scopeCombobox.js'
import { warmArtifactsChunk } from '../../../../test/warmLazyTabChunks.js'

installDialogElementStub()

const folder = (id, path) => ({ id, path, is_primary: true, position: 0, exists: true })
const project = (id, key, name) => ({
  id, key, name, origin: 'seed', archived: false, primary_locked: false, folders: [folder(id, `D:\\projetos\\${key}`)],
})
const REGISTRY = {
  seeded: null,
  workspaces: [
    { id: 1, key: 'Pessoal', name: 'Pessoal', origin: 'seed', archived: false, projects: [project(1, 'Pessoal/tn-sandbox', 'tn-sandbox')] },
    { id: 2, key: 'podesubir', name: 'podesubir', origin: 'seed', archived: false, projects: [project(5, 'podesubir/ymci', 'ymci')] },
  ],
}

function mockData({ persisted = {} } = {}) {
  vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
  vi.spyOn(api, 'fetchAgents').mockResolvedValue([{ id: 'claude', nome: 'Claude', ia: 'claude' }])
  vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
  vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue(persisted)
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ artifacts: [] }) })))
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

async function renderLoaded() {
  const view = render(<IslandProvider value={() => {}}><ProjectsScreenHost /></IslandProvider>)
  await screen.findByRole('button', { name: 'Gerenciar pastas' })
  return view
}

const tab = (name) => screen.getByRole('tab', { name })
const filters = () => screen.getByRole('group', { name: 'Filtros' })
const gallery = () => screen.findByRole('heading', { name: 'Artefatos' })
const notice = () => screen.queryByRole('heading', { name: 'Abra no computador' })

beforeAll(() => warmArtifactsChunk())

beforeEach(() => {
  resetDialogElementStubState()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete window.matchMedia
  localStorage.clear()
})

describe('Artefatos tab: window width', () => {
  it('shows only "Abra no computador" below 1024 px, with no button and no link', async () => {
    installMatchMedia(true)
    mockData()
    await renderLoaded()
    fireEvent.click(tab('Artefatos'))
    const panel = screen.getByRole('tabpanel')
    expect(within(panel).getByRole('heading', { name: 'Abra no computador' })).toBeTruthy()
    expect(within(panel).queryByRole('button')).toBeNull()
    expect(within(panel).queryByRole('link')).toBeNull()
  })

  it('Chats keeps working below 1024 px', async () => {
    installMatchMedia(true)
    mockData({ persisted: { 'Pessoal/tn-sandbox::claude': { display_name: 'Revisar o deploy', needs_attention: false } } })
    await renderLoaded()
    expect(tab('Chats').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('link', { name: /Revisar o deploy/ })).toBeTruthy()
    expect(notice()).toBeNull()
  })

  it('swaps notice and gallery when the window crosses 1024 px, without a reload', async () => {
    const media = installMatchMedia(false)
    mockData()
    await renderLoaded()
    fireEvent.click(tab('Artefatos'))
    await gallery()
    act(() => media.set(true))
    expect(notice()).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Artefatos' })).toBeNull()
    act(() => media.set(false))
    expect(await gallery()).toBeTruthy()
  })

  it('does not swap under an open dialog: it waits for the dialog to close', async () => {
    const media = installMatchMedia(false)
    mockData()
    await renderLoaded()
    fireEvent.click(tab('Artefatos'))
    await gallery()
    chooseScope('Novo projeto', await findScopeCombobox())
    expect(document.querySelector('dialog[open]')).toBeTruthy()
    act(() => media.set(true))
    expect(notice()).toBeNull()
    const dialog = screen.getByRole('dialog', { hidden: true })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(notice()).toBeTruthy()
  })
})

describe('Artefatos tab: filters of the header and focus', () => {
  it('hides "Só quem espera você" on Artefatos and keeps it on Chats', async () => {
    mockData()
    await renderLoaded()
    expect(within(filters()).getByLabelText('Só quem espera você')).toBeTruthy()
    fireEvent.click(tab('Artefatos'))
    expect(within(filters()).queryByLabelText('Só quem espera você')).toBeNull()
    expect(within(filters()).getByLabelText('Mostrar arquivados')).toBeTruthy()
    fireEvent.click(tab('Chats'))
    expect(within(filters()).getByLabelText('Só quem espera você')).toBeTruthy()
  })

  it('opening the tab keeps the project and leaves the focus on the tab, also the second time', async () => {
    mockData()
    await renderLoaded()
    chooseScope('Pessoal', await findScopeCombobox())
    await screen.findByRole('heading', { level: 1, name: 'Pessoal' })
    tab('Artefatos').focus()
    fireEvent.click(tab('Artefatos'))
    await gallery()
    expect(document.activeElement).toBe(tab('Artefatos'))
    expect(scopeValue()).toBe('Pessoal')
    fireEvent.click(tab('Chats'))
    tab('Artefatos').focus()
    fireEvent.click(tab('Artefatos'))
    await gallery()
    expect(document.activeElement).toBe(tab('Artefatos'))
  })
})
