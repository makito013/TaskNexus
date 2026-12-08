import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import ScopeCombobox from './ScopeCombobox.jsx'

installDialogElementStub()

const media = vi.hoisted(() => ({ sheet: false }))
vi.mock('../../../../hooks/useMediaQuery.js', () => ({ useMediaQuery: () => media.sheet }))

afterEach(() => {
  cleanup()
  media.sheet = false
})

const GROUPS = [
  {
    id: 'projects',
    label: 'Projetos',
    kind: 'choice',
    options: [
      { value: '', text: 'Todos' },
      { value: 'p', text: 'Pessoal', badge: '2 esperando você', accessibleName: 'Pessoal, 2 esperando você' },
      { value: 'z', text: 'Zeta' },
    ],
  },
  { id: 'actions', label: 'Ações', kind: 'action', options: [{ value: '__new', text: 'Novo projeto' }] },
]

function setup(props = {}) {
  const onChange = vi.fn()
  const onAction = vi.fn()
  render(<ScopeCombobox label="Projeto" value="" groups={GROUPS} onChange={onChange} onAction={onAction} {...props} />)
  const trigger = screen.getByRole('combobox')
  const press = (key) => fireEvent.keyDown(trigger, { key })
  const activeText = () => document.getElementById(trigger.getAttribute('aria-activedescendant'))?.textContent
  return { trigger, press, activeText, onChange, onAction }
}

describe('ScopeCombobox', () => {
  it('carries the accent of its module as a class (arti for Artefatos)', () => {
    setup({ accent: 'arti' })
    expect(document.querySelector('.v3-scope-combobox').className).toContain('v3-scope-combobox--accent-arti')
  })

  it('is named by its label and value, closed', () => {
    const { trigger } = setup()
    expect(screen.getByRole('combobox', { name: 'Projeto Todos' })).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('opens with the groups and the selected option active', () => {
    const { trigger, press, activeText } = setup({ value: 'p' })
    press('ArrowDown')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id)
    expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-label'))).toEqual(['Projetos', 'Ações'])
    expect(activeText()).toContain('Pessoal')
    expect(screen.getByRole('option', { name: 'Pessoal, 2 esperando você' }).getAttribute('aria-selected')).toBe('true')
  })

  it('arrows, Home, End and typing move without choosing', () => {
    const { press, activeText, onChange, onAction } = setup()
    press('Enter')
    press('ArrowDown')
    expect(activeText()).toContain('Pessoal')
    press('End')
    expect(activeText()).toContain('Novo projeto')
    press('Home')
    expect(activeText()).toContain('Todos')
    press('z')
    expect(activeText()).toContain('Zeta')
    expect(onChange).not.toHaveBeenCalled()
    expect(onAction).not.toHaveBeenCalled()
  })

  it('typing the same letter again cycles through the options that start with it', () => {
    const groups = [{
      id: 'projects',
      label: 'Projetos',
      kind: 'choice',
      options: [{ value: '', text: 'Todos' }, { value: 'a', text: 'Pessoal' }, { value: 'b', text: 'podesubir' }, { value: 'c', text: 'Zeta' }],
    }]
    const { press, activeText } = setup({ groups })
    press('Enter')
    press('p')
    expect(activeText()).toBe('Pessoal')
    press('p')
    expect(activeText()).toBe('podesubir')
    press('p')
    expect(activeText()).toBe('Pessoal')
  })

  it('different letters still build a prefix', () => {
    const groups = [{
      id: 'projects',
      label: 'Projetos',
      kind: 'choice',
      options: [{ value: '', text: 'Todos' }, { value: 'a', text: 'Pessoal' }, { value: 'b', text: 'podesubir' }],
    }]
    const { press, activeText } = setup({ groups })
    press('Enter')
    press('p')
    press('o')
    expect(activeText()).toBe('podesubir')
  })

  it.each(['Enter', ' '])('confirms the active option with %j', (key) => {
    const { press, onChange } = setup()
    press('ArrowDown')
    press('ArrowDown')
    press(key)
    expect(onChange).toHaveBeenCalledWith('p')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('confirms with a click', () => {
    const { trigger, onChange } = setup()
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: 'Zeta' }))
    expect(onChange).toHaveBeenCalledWith('z')
  })

  it.each(['Escape', 'Tab'])('%s closes without choosing, even over the action', (key) => {
    const { press, onChange, onAction } = setup()
    press('ArrowDown')
    press('End')
    press(key)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
    expect(onAction).not.toHaveBeenCalled()
  })

  it('closes on blur without running the action', () => {
    const { trigger, press, onAction } = setup()
    press('ArrowDown')
    press('End')
    fireEvent.blur(trigger)
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(onAction).not.toHaveBeenCalled()
  })

  it('an action is never selected and runs only when confirmed', () => {
    const { press, onChange, onAction } = setup()
    press('End')
    expect(screen.getByRole('option', { name: 'Novo projeto' }).hasAttribute('aria-selected')).toBe(false)
    press('Enter')
    expect(onAction).toHaveBeenCalledWith('__new')
    expect(onChange).not.toHaveBeenCalled()
  })

  it.each([
    ['loading', 'Carregando projetos'],
    ['unavailable', 'Projetos indisponíveis'],
  ])('%s keeps a focusable, disabled trigger that does not open', (status, statusText) => {
    const { trigger, press } = setup({ status, statusText })
    expect(trigger.getAttribute('aria-disabled')).toBe('true')
    expect(trigger.getAttribute('tabindex')).toBe('0')
    expect(trigger.textContent).toContain(statusText)
    press('ArrowDown')
    fireEvent.click(trigger)
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('below 768 px is a sheet with a roving tabindex and a "Fechar" button', () => {
    media.sheet = true
    const { trigger, onChange } = setup({ value: 'p' })
    fireEvent.click(trigger)
    const dialog = screen.getByRole('dialog', { hidden: true })
    const options = within(dialog).getAllByRole('option', { hidden: true })
    expect(options.map((option) => option.getAttribute('tabindex'))).toEqual(['-1', '0', '-1', '-1'])
    expect(document.activeElement).toBe(options[1])
    expect(within(dialog).getByRole('button', { name: 'Fechar', hidden: true })).toBeTruthy()
    fireEvent.keyDown(options[1], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(options[2])
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(options[2], { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('z')
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})
