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
function Harness({ start, onForm }) {
  const [form, setForm] = useState(start)
  onForm?.(form)
  return (
    <SentenceGaps
      form={form}
      capabilities={CAPABILITIES}
      projects={PROJECTS}
      columns={{ status: 'ready', columns: [] }}
      problems={[]}
      onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
      onAgentPick={vi.fn()}
      onTrigger={vi.fn()}
      onFocusField={vi.fn()}
    />
  )
}

const projectGap = () => screen.getByRole('button', { name: /^Projeto:/ })

function renderGap(start) {
  const seen = { form: start }
  render(<Harness start={start} onForm={(form) => { seen.form = form }} />)
  return seen
}

describe('the gap "Projeto" (lot 3.5, card folder)', () => {
  it('says "na pasta do card" for a new automation and asks for no project', () => {
    const form = emptyForm(CAPABILITIES)
    renderGap(form)

    expect(projectGap().textContent).toMatch(/^na pasta do card/)
    expect(projectGap().className).not.toMatch(/missing/)
    expect(validateForm({ ...form, name: 'x', command: 'y', allowedTools: ['Read'] }, CAPABILITIES).map((p) => p.field)).not.toContain('folder_ref')
  })

  it('names the legacy filter of an event automation by its workspace', () => {
    renderGap(formFromAutomation(eventAutomation(), CAPABILITIES))

    expect(projectGap().textContent).toMatch(/na pasta do card, só cards do projeto Pessoal/)
    fireEvent.click(projectGap())
    expect(screen.getByText('Só cards do projeto Pessoal')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remover filtro' })).toBeTruthy()
  })

  it('says "no projeto X" with a fixed project, and "escolher o projeto…" when it is missing', () => {
    renderGap({ ...formFromAutomation(automation({ use_card_folder: false }), CAPABILITIES) })
    expect(projectGap().textContent).toMatch(/no projeto TaskNexus/)
    cleanup()
    renderGap({ ...emptyForm(CAPABILITIES), useCardFolder: false })
    expect(projectGap().textContent).toMatch(/escolher o projeto…/)
    expect(projectGap().className).toMatch(/v3-auto-gap--missing/)
  })

  it('removes the filter with a warning and puts the focus on "Desfazer", which brings it back', async () => {
    const seen = renderGap(formFromAutomation(eventAutomation(), CAPABILITIES))
    fireEvent.click(projectGap())
    fireEvent.click(screen.getByRole('button', { name: 'Remover filtro' }))

    const undo = screen.getByRole('button', { name: 'Desfazer' })
    await waitFor(() => expect(document.activeElement).toBe(undo))
    expect(undo.getAttribute('aria-describedby')).toBe('v3-auto-legacy-removed')
    expect(document.getElementById('v3-auto-legacy-removed').textContent).toMatch(/todos os projetos/)
    expect(toInput(seen.form, CAPABILITIES).folder_ref).toBeNull()

    fireEvent.click(undo)
    expect(seen.form.folderRef).toBe('tasknexus')
    expect(screen.getByRole('button', { name: 'Remover filtro' })).toBeTruthy()
  })

  it('calls the saved project of a manual automation the fallback, and its removal makes "Rodar agora" ask for a card', () => {
    renderGap(formFromAutomation(automation({ command: 'Responda só OK.' }), CAPABILITIES))
    fireEvent.click(projectGap())
    expect(screen.getByText('Sem card, roda no projeto TaskNexus')).toBeTruthy()
    expect(screen.getByText('O “Rodar agora” não pede card e roda no projeto TaskNexus.')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Remover projeto reserva' }))

    expect(screen.getByText('Depois de salvar, “Rodar agora” passa a pedir um card.')).toBeTruthy()
  })

  it('says "Rodar agora" asks for a card when the command uses a card variable (F1 review)', () => {
    renderGap(formFromAutomation(automation(), CAPABILITIES)) // command: '/review {{card.id}}'
    fireEvent.click(projectGap())

    expect(screen.getByText('Projeto reserva: TaskNexus')).toBeTruthy()
    expect(screen.getByText('O comando usa dados do card: o “Rodar agora” pede um card e roda na pasta dele.')).toBeTruthy()
    expect(screen.queryByText(/Sem card, roda no projeto/)).toBeNull()
    expect(screen.queryByText(/não pede card/)).toBeNull()
  })

  it('never gives a new automation a filter when it goes back to the card folder', () => {
    const seen = renderGap(emptyForm(CAPABILITIES))
    fireEvent.click(projectGap())
    fireEvent.click(screen.getByRole('radio', { name: /Sempre o projeto escolhido/ }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Projeto' }), { target: { value: 'site' } })
    fireEvent.click(screen.getByRole('radio', { name: /Na pasta do card/ }))

    expect(seen.form.folderRef).toBe('')
    expect(screen.queryByRole('button', { name: 'Remover projeto reserva' })).toBeNull()
  })

  it('tells a new manual automation in the card folder that "Rodar agora" will ask for a card', () => {
    renderGap(emptyForm(CAPABILITIES))

    expect(screen.getByText(/“Rodar agora” vai pedir um card: a execução abre na pasta dele\./)).toBeTruthy()
  })

  it('explains the card folder mode and drops the "Projeto base" of phase 3', () => {
    renderGap(emptyForm(CAPABILITIES))
    fireEvent.click(projectGap())

    expect(screen.getByText('Cada execução abre na pasta do projeto do card, como um chat novo aberto nele.')).toBeTruthy()
    expect(screen.queryByText('Projeto base')).toBeNull()
    expect(screen.queryByText(/Dentro do mesmo workspace/)).toBeNull()
  })
})
