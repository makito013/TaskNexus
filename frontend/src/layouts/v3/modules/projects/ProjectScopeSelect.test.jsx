import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import ProjectScopeSelect, { useProjectScopeFilter } from './ProjectScopeSelect.jsx'
import { resetProjectScopeMemoryForTests, writeProjectScope } from './projectScopeStorage.js'
import { useWorkspaceRegistry } from './useWorkspaceRegistry.js'

installDialogElementStub()

const KEY = 'tasknexus.v3.projectScope.board.default'
const workspace = (id, key, name) => ({ id, key, name, origin: 'v3', archived: false, projects: [] })
const REGISTRY = { workspaces: [workspace(1, 'Pessoal', 'Pessoal')] }

const reset = () => {
  localStorage.clear()
  resetProjectScopeMemoryForTests()
}
beforeEach(reset)
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  reset()
})

const announce = vi.fn()
function Host() {
  const registry = useWorkspaceRegistry()
  const scope = useProjectScopeFilter({ owner: 'board.default', index: registry.index })
  return (
    <>
      <output data-testid="scope">{scope.value}</output>
      <ProjectScopeSelect
        scope={scope}
        index={registry.index}
        registryStatus={registry.status}
        refetchRegistry={registry.refetch}
        noun="cards"
        accent="navi"
        announce={announce}
      />
    </>
  )
}

async function setup() {
  announce.mockClear()
  render(<Host />)
  await act(async () => {})
  return screen.getByRole('combobox')
}
const pick = (trigger, name) => {
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('option', { name }))
}
const scopeShown = () => screen.getByTestId('scope').textContent

async function createProject(trigger, name) {
  pick(trigger, 'Novo projeto, abre uma janela')
  fireEvent.change(screen.getByLabelText('Nome do projeto'), { target: { value: name } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Criar projeto', hidden: true }))
  })
}

describe('ProjectScopeSelect', () => {
  it('saves the choice, speaks it and applies it again on a remount', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    pick(await setup(), 'Pessoal')
    expect(localStorage.getItem(KEY)).toBe('Pessoal')
    expect(announce).toHaveBeenLastCalledWith('Mostrando cards de Pessoal.')
    cleanup()
    await setup()
    expect(scopeShown()).toBe('Pessoal')
  })

  it('falls back to "Todos" for a project that is gone, says it once and keeps the storage', async () => {
    writeProjectScope('board.default', 'Gone')
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    const trigger = await setup()
    expect(trigger.textContent).toContain('Todos')
    expect(announce.mock.calls).toEqual([['O projeto que estava selecionado não existe mais. Mostrando todos.']])
    expect(localStorage.getItem(KEY)).toBe('Gone')
  })

  it('says each new fall on the same mount once', async () => {
    writeProjectScope('board.one', 'Gone')
    writeProjectScope('board.two', 'Pessoal')
    writeProjectScope('board.three', 'Gone')
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    const FELL = 'O projeto que estava selecionado não existe mais. Mostrando todos.'
    const falls = () => announce.mock.calls.filter(([text]) => text === FELL).length
    function SwitchingHost() {
      const [owner, setOwner] = useState('board.one')
      const registry = useWorkspaceRegistry()
      const scope = useProjectScopeFilter({ owner, index: registry.index })
      return (
        <>
          <button type="button" onClick={() => setOwner((current) => (current === 'board.one' ? 'board.two' : 'board.three'))}>next</button>
          <ProjectScopeSelect
            scope={scope}
            index={registry.index}
            registryStatus={registry.status}
            refetchRegistry={registry.refetch}
            noun="cards"
            announce={announce}
          />
        </>
      )
    }
    announce.mockClear()
    render(<SwitchingHost />)
    await act(async () => {})
    expect(falls()).toBe(1)
    fireEvent.click(screen.getByText('next'))
    await act(async () => {})
    expect(screen.getByRole('combobox').textContent).toContain('Pessoal')
    expect(falls()).toBe(1)
    fireEvent.click(screen.getByText('next'))
    await act(async () => {})
    expect(falls()).toBe(2)
  })

  it('"Novo projeto" creates, reads the registry again and selects the new one', async () => {
    const created = workspace(2, '.w2', 'Estudos')
    vi.spyOn(workspacesApi, 'fetchWorkspaces')
      .mockResolvedValueOnce(REGISTRY)
      .mockResolvedValue({ workspaces: [...REGISTRY.workspaces, created] })
    vi.spyOn(workspacesApi, 'createWorkspace').mockResolvedValue({ workspace: created })
    const trigger = await setup()
    await createProject(trigger, 'Estudos')
    expect(trigger.textContent).toContain('Estudos')
    expect(localStorage.getItem(KEY)).toBe('.w2')
    expect(announce).toHaveBeenLastCalledWith('Projeto Estudos criado. Mostrando Estudos.')
    expect(document.activeElement).toBe(trigger)
  })

  it('a created project the registry cannot read yet is "loading", never "gone", and no error shows', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValueOnce(REGISTRY).mockRejectedValue(new Error('down'))
    vi.spyOn(workspacesApi, 'createWorkspace').mockResolvedValue({ workspace: workspace(2, '.w2', 'Estudos') })
    const trigger = await setup()
    await createProject(trigger, 'Estudos')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByLabelText('Nome do projeto')).toBeNull()
    expect(trigger.textContent).toContain('Carregando projetos')
    expect(announce.mock.calls.flat().join(' ')).not.toContain('não existe mais')
  })

  it('cancelling gives the focus back and keeps the value', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue(REGISTRY)
    const trigger = await setup()
    pick(trigger, 'Pessoal')
    trigger.focus()
    pick(trigger, 'Novo projeto, abre uma janela')
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar', hidden: true }))
    expect(document.activeElement).toBe(trigger)
    expect(scopeShown()).toBe('Pessoal')
  })

  it('shows the registry failure on the trigger', async () => {
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockRejectedValue(new Error('down'))
    const trigger = await setup()
    expect(trigger.textContent).toContain('Projetos indisponíveis')
    expect(trigger.getAttribute('aria-disabled')).toBe('true')
  })
})
