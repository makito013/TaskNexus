import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import SentenceGaps from './SentenceGaps.jsx'
import { CAPABILITIES, automation, eventAutomation } from './automationsFixtures.js'
import { emptyForm, formFromAutomation, toInput, validateForm } from './editorModel.js'

afterEach(() => cleanup())

const PROJECTS = [
  { key: 'tasknexus', name: 'TaskNexus', label: 'Pessoal / TaskNexus', workspaceName: 'Pessoal' },
  { key: 'site', name: 'Site', label: 'Cliente / Site', workspaceName: 'Cliente' },
]

// SentenceGaps with the form kept in state, as the editor does.
const WORKSPACES = [
  { key: 'Pessoal', name: 'Pessoal', folders: [{ key: 'tasknexus', name: 'TaskNexus' }, { key: 'blog', name: 'Blog' }] },
  { key: 'Cliente', name: 'Cliente', folders: [{ key: 'site', name: 'Site' }] },
]

function Harness({ start, onForm }) {
  const [form, setForm] = useState(start)
  onForm?.(form)
  return (
    <SentenceGaps
      form={form}
      capabilities={CAPABILITIES}
      projects={PROJECTS}
      workspaces={WORKSPACES}
      columns={{ status: 'ready', columns: [] }}
      problems={[]}
      onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
      onAgentPick={vi.fn()}
      onTrigger={vi.fn()}
      onFocusField={vi.fn()}
    />
  )
}

const projectGap = () => screen.getByRole('button', { name: /^Pasta:/ })

function renderGap(start) {
  const seen = { form: start }
  render(<Harness start={start} onForm={(form) => { seen.form = form }} />)
  return seen
}

describe('the gap "Pasta" (lot 3.5, card folder)', () => {
  it('says "na pasta do card" for a new automation and asks for no folder', () => {
    const form = emptyForm(CAPABILITIES)
    renderGap(form)

    expect(projectGap().textContent).toMatch(/^na pasta do card/)
    expect(projectGap().className).not.toMatch(/missing/)
    expect(validateForm({ ...form, name: 'x', command: 'y', allowedTools: ['Read'] }, CAPABILITIES).map((p) => p.field)).not.toContain('folder_ref')
  })

  it('says "na pasta X" with a fixed folder, and "escolher a pasta…" when it is missing', () => {
    renderGap({ ...formFromAutomation(automation({ use_card_folder: false }), CAPABILITIES) })
    expect(projectGap().textContent).toMatch(/na pasta TaskNexus/)
    cleanup()
    renderGap({ ...emptyForm(CAPABILITIES), useCardFolder: false })
    expect(projectGap().textContent).toMatch(/escolher a pasta…/)
    expect(projectGap().className).toMatch(/v3-auto-gap--missing/)
  })

  it('calls the saved project of a manual automation the fallback, and its removal makes "Rodar agora" ask for a card', () => {
    renderGap(formFromAutomation(automation({ command: 'Responda só OK.' }), CAPABILITIES))
    fireEvent.click(projectGap())
    expect(screen.getByText('Sem card, roda na pasta TaskNexus')).toBeTruthy()
    expect(screen.getByText('O “Rodar agora” não pede card.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remover pasta reserva' }))

    expect(screen.getByText('Depois de salvar, “Rodar agora” passa a pedir um card.')).toBeTruthy()
  })

  it('says "Rodar agora" asks for a card when the command uses a card variable (F1 review)', () => {
    renderGap(formFromAutomation(automation(), CAPABILITIES)) // command: '/review {{card.id}}'
    fireEvent.click(projectGap())

    expect(screen.getByText('Pasta reserva: TaskNexus')).toBeTruthy()
    expect(screen.getByText('O comando usa dados do card: o “Rodar agora” pede um card e roda na pasta dele.')).toBeTruthy()
    expect(screen.queryByText(/Sem card, roda na pasta/)).toBeNull()
    expect(screen.queryByText(/não pede card/)).toBeNull()
  })

  it('never gives a new automation a filter when it goes back to the card folder', () => {
    const seen = renderGap(emptyForm(CAPABILITIES))
    fireEvent.click(projectGap())
    fireEvent.click(screen.getByRole('radio', { name: /Sempre a pasta escolhida/ }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Pasta' }), { target: { value: 'site' } })
    fireEvent.click(screen.getByRole('radio', { name: /Na pasta do card/ }))

    expect(seen.form.folderRef).toBe('')
    expect(screen.queryByRole('button', { name: 'Remover pasta reserva' })).toBeNull()
  })

  it('tells a new manual automation in the card folder that "Rodar agora" will ask for a card', () => {
    renderGap(emptyForm(CAPABILITIES))

    expect(screen.getByText(/“Rodar agora” vai pedir um card: a execução abre na pasta dele\./)).toBeTruthy()
  })

  it('explains the card folder mode and drops the "Projeto base" of phase 3', () => {
    renderGap(emptyForm(CAPABILITIES))
    fireEvent.click(projectGap())

    expect(screen.getByText('Cada execução abre na pasta do card, como um chat novo aberto nela.')).toBeTruthy()
    expect(screen.queryByText('Projeto base')).toBeNull()
    expect(screen.queryByText(/Dentro do mesmo workspace/)).toBeNull()
  })
})

describe('the card filter of the gap "Pasta"', () => {
  const legacy = () => formFromAutomation(eventAutomation({ folder_ref: 'tasknexus', folder_filter_workspace: 'Pessoal' }), CAPABILITIES)
  const radio = (name) => screen.getByRole('radio', { name })
  const box = (name) => screen.getByRole('checkbox', { name })

  it('opens a saved folder filter as its workspace, and saves it as a filter with no folder', () => {
    const seen = renderGap(legacy())
    expect(projectGap().textContent).toMatch(/na pasta do card, só cards do workspace Pessoal/)
    fireEvent.click(projectGap())

    expect(radio(/Só cards dos workspaces/).checked).toBe(true)
    expect(box('Pessoal').checked).toBe(true)
    expect(toInput(seen.form, CAPABILITIES)).toMatchObject({ folder_ref: null, card_filter: { kind: 'workspaces', keys: ['Pessoal'] } })
  })

  it('takes several workspaces, and asks for at least one', () => {
    const seen = renderGap(legacy())
    fireEvent.click(projectGap())
    fireEvent.click(box('Cliente'))

    expect(projectGap().textContent).toMatch(/só cards dos workspaces Pessoal e Cliente/)
    fireEvent.click(box('Cliente'))
    fireEvent.click(box('Pessoal'))
    expect(projectGap().textContent).toMatch(/escolher os workspaces…/)
    expect(validateForm(seen.form, CAPABILITIES).map((problem) => problem.field)).toContain('card_filter')
  })

  it('takes several folders, and keeps each list while the person switches', () => {
    const seen = renderGap(legacy())
    fireEvent.click(projectGap())
    fireEvent.click(radio(/Só cards das pastas/))
    fireEvent.click(box('Blog'))
    fireEvent.click(box('Site'))

    expect(toInput(seen.form, CAPABILITIES).card_filter).toEqual({ kind: 'folders', keys: ['blog', 'site'] })
    fireEvent.click(radio(/Só cards dos workspaces/))
    expect(box('Pessoal').checked).toBe(true)
  })

  it('"Na pasta do card" fires for every card', () => {
    const seen = renderGap(legacy())
    fireEvent.click(projectGap())
    fireEvent.click(radio(/Na pasta do card/))

    expect(toInput(seen.form, CAPABILITIES)).toMatchObject({ folder_ref: null, card_filter: null })
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('offers no filter to a manual automation', () => {
    renderGap(emptyForm(CAPABILITIES))
    fireEvent.click(projectGap())

    expect(screen.queryByRole('radio', { name: /Só cards/ })).toBeNull()
  })
})
