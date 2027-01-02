import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import SlashCommandInput from './SlashCommandInput.jsx'
import { CAPABILITIES } from './automationsFixtures.js'

afterEach(() => cleanup())

const claude = CAPABILITIES.capabilities.claude
const ITEMS = [
  { name: 'review', description: 'Reviews a pull request', argument_hint: '<pr>', source: 'project', handling: 'dispatch' },
  { name: 'refactor', description: 'Refactors', argument_hint: '', source: 'user', handling: 'dispatch' },
  { name: 'model', description: 'Picks the model', argument_hint: '', source: 'builtin', handling: 'ui' },
  { name: 'login', description: '', argument_hint: '', source: 'builtin', handling: 'terminal_only' },
]
const ready = (items = ITEMS) => ({ status: 'ready', dispatch: items.filter((item) => item.handling === 'dispatch'), all: items })

function Field({ initial = '', slash, onValue = () => {} }) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <label htmlFor="cmd">Comando</label>
      <SlashCommandInput
        id="cmd" idPrefix="v3-auto-slash-cmd" value={value}
        onChange={(next) => { setValue(next); onValue(next) }}
        slash={slash}
      />
      <button type="button">fora</button>
    </>
  )
}

function setup({ initial = '', mode = 'fixed', commands = ready(), enabled = true, caps = claude } = {}) {
  const onValue = vi.fn()
  render(<Field initial={initial} slash={{ enabled, commands, mode, caps }} onValue={onValue} />)
  return { field: screen.getByLabelText('Comando'), onValue }
}

const type = (field, value) => fireEvent.change(field, { target: { value } })

describe('the "/" menu of the automation editor', () => {
  it('opens when "/" is typed at the start, filters as you type and lists only dispatch commands', () => {
    const { field } = setup()
    expect(screen.queryByRole('listbox')).toBeNull()
    type(field, '/')
    const list = screen.getByRole('listbox', { name: 'Comandos' })
    expect(list.id).toBe('v3-auto-slash-cmd-list')
    expect(list.textContent).toContain('/review')
    expect(list.textContent).toContain('/refactor')
    expect(list.textContent).not.toContain('/model')
    expect(list.textContent).not.toContain('/login')
    type(field, '/rev')
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('/review')])
  })

  it('does not open by focusing a saved command, nor for a text that does not start with "/"', () => {
    const { field } = setup({ initial: '/review 12' })
    fireEvent.focus(field)
    expect(screen.queryByRole('listbox')).toBeNull()
    type(field, 'revise /review')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('does not pick with the Enter of an input method', () => {
    const { field } = setup()
    type(field, '/re')
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Enter', keyCode: 229 })
    expect(field.value).toBe('/re')
  })

  it('closes with a space and with Esc, which keeps the text', () => {
    const { field } = setup()
    type(field, '/re')
    expect(screen.getByRole('listbox')).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(field.value).toBe('/re')
    type(field, '/re ')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('walks with the arrows (aria-activedescendant) and picks with Enter, inserting "/name " and keeping the rest', () => {
    const { field } = setup({ initial: '/x keep this' })
    type(field, '/re keep this')
    field.setSelectionRange(3, 3)
    fireEvent.select(field)
    expect(field.getAttribute('role')).toBe('combobox')
    expect(field.getAttribute('aria-expanded')).toBe('true')
    expect(field.getAttribute('aria-controls')).toBe('v3-auto-slash-cmd-list')
    expect(field.getAttribute('aria-activedescendant')).toBe('v3-auto-slash-cmd-opt-0')
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    expect(field.getAttribute('aria-activedescendant')).toBe('v3-auto-slash-cmd-opt-1')
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    expect(field.getAttribute('aria-activedescendant')).toBe('v3-auto-slash-cmd-opt-0')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(field.value).toBe('/refactor keep this')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('picks with Tab and with a click, and shows the argument hint below the field', () => {
    const { field } = setup()
    type(field, '/rev')
    fireEvent.keyDown(field, { key: 'Tab' })
    expect(field.value).toBe('/review ')
    expect(screen.getByText('<pr>')).toBeTruthy()
    type(field, '/ref')
    fireEvent.click(screen.getByRole('option', { name: /refactor/ }))
    expect(field.value).toBe('/refactor ')
  })

  it('shows the loading, error and empty states, and Enter keeps its normal role in them', () => {
    const { field, onValue } = setup({ commands: { status: 'loading', dispatch: [], all: [] } })
    type(field, '/re')
    expect(screen.getByText('Carregando comandos…')).toBeTruthy()
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(onValue).toHaveBeenLastCalledWith('/re')
    cleanup()
    const failed = setup({ commands: { status: 'error', dispatch: [], all: [] } })
    type(failed.field, '/re')
    expect(screen.getByText('Não consegui carregar os comandos. Você pode escrever o nome e salvar.')).toBeTruthy()
    cleanup()
    const empty = setup()
    type(empty.field, '/zzz')
    expect(screen.getByText('Nenhum comando encontrado para “/zzz”.')).toBeTruthy()
  })

  it('says per mode what the list holds', () => {
    const card = setup({ mode: 'card' })
    type(card.field, '/')
    expect(screen.getByText(/Comandos da pasta do card não aparecem aqui/)).toBeTruthy()
    cleanup()
    const unpicked = setup({ mode: 'unpicked' })
    type(unpicked.field, '/')
    expect(screen.getByText('Escolha a pasta para ver também os comandos dela.')).toBeTruthy()
    cleanup()
    const fixed = setup({ mode: 'fixed' })
    type(fixed.field, '/')
    expect(screen.queryByText(/Comandos da pasta do card/)).toBeNull()
    expect(screen.queryByText(/Escolha a pasta para ver/)).toBeNull()
  })

  it('warns of an unknown name only once the name is finished, never while it is typed', () => {
    const { field } = setup()
    type(field, '/nao-existe')
    expect(screen.queryByText(/Não encontrei este comando/)).toBeNull()
    type(field, '/nao-existe faça algo')
    const notice = screen.getByText('Não encontrei este comando; o agente recebe o texto como está.')
    expect(notice.closest('p').className).toContain('v3-msg--warn')
    expect(field.getAttribute('aria-describedby')).toContain('v3-auto-slash-cmd-notice')
    expect(field.getAttribute('aria-invalid')).toBeNull()
  })

  it('warns when the field is left with an unknown name', () => {
    const { field } = setup()
    type(field, '/nao-existe')
    fireEvent.blur(field)
    expect(screen.getByText(/Não encontrei este comando/)).toBeTruthy()
  })

  it('warns at once about a saved name that is only "/name" when the automation is reopened, without a blur', () => {
    setup({ initial: '/nao-existe' })
    expect(screen.getByText('Não encontrei este comando; o agente recebe o texto como está.')).toBeTruthy()
  })

  it('goes back to waiting for the end of the name as soon as the saved text is edited', () => {
    const { field } = setup({ initial: '/nao-existe' })
    type(field, '/nao-exist')
    expect(screen.queryByText(/Não encontrei este comando/)).toBeNull()
    type(field, '/nao-existe ')
    expect(screen.getByText(/Não encontrei este comando/)).toBeTruthy()
  })

  it('says nothing at reopening about a saved known name or text without a command', () => {
    setup({ initial: '/review' })
    expect(screen.queryByText(/Não encontrei/)).toBeNull()
    cleanup()
    setup({ initial: 'faça algo' })
    expect(screen.queryByText(/Não encontrei/)).toBeNull()
  })

  it('uses the soft tone in the card folder, and no notice for a known name or without a chosen project', () => {
    const card = setup({ mode: 'card' })
    type(card.field, '/nao-existe ')
    const note = screen.getByText('/nao-existe não está entre os comandos globais; será conferido na pasta do card ao rodar.')
    expect(note.className).toContain('v3-type-caption')
    expect(note.className).not.toContain('v3-msg--warn')
    cleanup()
    const known = setup()
    type(known.field, '/Review 12')
    expect(screen.queryByText(/Não encontrei/)).toBeNull()
    cleanup()
    const unpicked = setup({ mode: 'unpicked' })
    type(unpicked.field, '/nao-existe ')
    expect(screen.queryByText(/Não encontrei|não está entre/)).toBeNull()
    cleanup()
    const loading = setup({ commands: { status: 'loading', dispatch: [], all: [] } })
    type(loading.field, '/nao-existe ')
    expect(screen.queryByText(/Não encontrei/)).toBeNull()
  })

  it('is a plain textarea for an agent without slash commands (codex, terminal): no menu, no notice', () => {
    const { field } = setup({ enabled: false, caps: CAPABILITIES.capabilities.codex })
    type(field, '/rev')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(field.getAttribute('role')).toBeNull()
    type(field, '/nao-existe ')
    expect(screen.queryByText(/Não encontrei/)).toBeNull()
  })
})
