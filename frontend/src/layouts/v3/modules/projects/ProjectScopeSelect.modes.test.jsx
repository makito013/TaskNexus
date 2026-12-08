import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { workspacesApi } from '../../../../services/workspacesApi.js'
import { ToastContext } from '../../components/Toast/toastContext.js'
import ProjectScopeSelect from './ProjectScopeSelect.jsx'
import { buildRegistryIndex } from './registryIndex.js'
import { resetProjectScopeMemoryForTests } from './projectScopeStorage.js'

installDialogElementStub()

const ROUTE_KEY = 'tasknexus.v3.projectScope.projects'
const workspace = (id, key, name) => ({ id, key, name, origin: 'v3', archived: false, projects: [] })
const index = buildRegistryIndex({ workspaces: [workspace(1, 'Pessoal', 'Pessoal'), workspace(2, 'Estudos', 'Estudos')] })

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

const pick = (trigger, name) => {
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('option', { name: new RegExp(`^${name}`) }))
}
const optionNames = () => screen.getAllByRole('option').map((option) => option.textContent)

async function createProject(trigger, name) {
  pick(trigger, 'Novo projeto')
  fireEvent.change(screen.getByLabelText('Nome do projeto'), { target: { value: name } })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Criar projeto', hidden: true }))
  })
}

describe('ProjectScopeSelect in route mode', () => {
  const setup = (props = {}) => {
    const onScopeChange = vi.fn()
    const push = vi.fn()
    render(
      <ToastContext.Provider value={{ push, dismiss: () => {} }}>
        <ProjectScopeSelect
          mode="route"
          owner="projects"
          value=""
          onScopeChange={onScopeChange}
          index={index}
          registryStatus="ready"
          refetchRegistry={() => Promise.resolve()}
          {...props}
        />
      </ToastContext.Provider>,
    )
    return { onScopeChange, push, trigger: screen.getByRole('combobox') }
  }

  it('saves the choice before telling the host, and leaves the speaking to the host', () => {
    const announce = vi.fn()
    const { onScopeChange, trigger } = setup({ announce })
    onScopeChange.mockImplementation(() => expect(localStorage.getItem(ROUTE_KEY)).toBe('Estudos'))
    pick(trigger, 'Estudos')
    expect(onScopeChange).toHaveBeenCalledWith('Estudos')
    expect(localStorage.getItem(ROUTE_KEY)).toBe('Estudos')
    expect(announce).not.toHaveBeenCalled()
  })

  it('does nothing when the chosen value is the one in the address', () => {
    const { onScopeChange, trigger } = setup({ value: 'Pessoal' })
    pick(trigger, 'Pessoal')
    expect(onScopeChange).not.toHaveBeenCalled()
    expect(localStorage.getItem(ROUTE_KEY)).toBeNull()
  })

  it('offers "Todos" and a created project is saved, announced by a toast and navigated to', async () => {
    const created = workspace(3, '.w3', 'Novo')
    vi.spyOn(workspacesApi, 'createWorkspace').mockResolvedValue({ workspace: created })
    const { onScopeChange, push, trigger } = setup()
    fireEvent.click(trigger)
    expect(optionNames()[0]).toContain('Todos')
    fireEvent.keyDown(trigger, { key: 'Escape' })
    await createProject(trigger, 'Novo')
    expect(localStorage.getItem(ROUTE_KEY)).toBe('.w3')
    expect(push).toHaveBeenCalledWith({ text: 'Projeto Novo criado. Mostrando Novo.', kind: 'info' })
    expect(onScopeChange).toHaveBeenCalledWith('.w3')
  })

  it('does not speak a fall-back: the address is the truth', () => {
    const announce = vi.fn()
    setup({ value: 'Gone', announce })
    expect(announce).not.toHaveBeenCalled()
  })
})

describe('ProjectScopeSelect in field mode', () => {
  const setup = (props = {}) => {
    const onValueChange = vi.fn()
    render(
      <ProjectScopeSelect
        mode="field"
        value="Pessoal"
        onValueChange={onValueChange}
        index={index}
        registryStatus="ready"
        refetchRegistry={() => Promise.resolve()}
        {...props}
      />,
    )
    return { onValueChange, trigger: screen.getByRole('combobox') }
  }

  it('lists no "Todos" and always offers "Sem projeto"', () => {
    const { trigger } = setup()
    fireEvent.click(trigger)
    const names = optionNames()
    expect(names.some((name) => name.startsWith('Todos'))).toBe(false)
    expect(names.some((name) => name.startsWith('Sem projeto'))).toBe(true)
  })

  it('reports the choice to the form and saves nothing', () => {
    const { onValueChange, trigger } = setup()
    pick(trigger, 'Estudos')
    expect(onValueChange).toHaveBeenCalledWith('Estudos')
    expect(localStorage.length).toBe(0)
  })

  it('does not report a choice equal to the current value', () => {
    const { onValueChange, trigger } = setup()
    pick(trigger, 'Pessoal')
    expect(onValueChange).not.toHaveBeenCalled()
  })

  it('a created project is reported with { created: true } and saves nothing', async () => {
    vi.spyOn(workspacesApi, 'createWorkspace').mockResolvedValue({ workspace: workspace(3, '.w3', 'Novo') })
    const { onValueChange, trigger } = setup()
    await createProject(trigger, 'Novo')
    expect(onValueChange).toHaveBeenCalledWith('.w3', { created: true })
    expect(localStorage.length).toBe(0)
  })
})
