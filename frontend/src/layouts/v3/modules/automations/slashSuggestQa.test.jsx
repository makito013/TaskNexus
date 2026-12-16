// QA of lot 3.5, F2: what the Dev's tests left open. The keys of the menu in the "Ao finalizar" custom field (Enter, Tab,
// Esc), the real `useReadyCommands` filtering by `handling` BEFORE the chat's normalize (contingency C101: a
// `terminal_only` or `hidden` item must never be offered), and no folder in the query when the folder is the card's.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup, renderHook, waitFor } from '@testing-library/react'
import OnFinishCard from './OnFinishCard.jsx'
import { BOARD_COLUMNS, CAPABILITIES } from './automationsFixtures.js'
import { emptyForm } from './editorModel.js'
import { useReadyCommands } from './useReadyCommands.js'
import { automationsApi } from '../../../../services/automationsApi.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const ITEMS = [
  { name: 'review', description: 'Revisa', argument_hint: '<pr>', source: 'project', handling: 'dispatch' },
  { name: 'refactor', description: '', argument_hint: '', source: 'user', handling: 'dispatch' },
  { name: 'model', description: '', argument_hint: '', source: 'builtin', handling: 'ui' },
  { name: 'login', description: '', argument_hint: '', source: 'builtin', handling: 'terminal_only' },
  { name: 'secret', description: '', argument_hint: '', source: 'builtin', handling: 'hidden' },
]

describe('useReadyCommands (real hook, mocked client)', () => {
  beforeEach(() => {
    vi.spyOn(automationsApi, 'fetchCommands').mockResolvedValue(ITEMS)
  })

  it('offers only dispatch items and keeps every item in `all`', async () => {
    const { result } = renderHook(() => useReadyCommands({ folderRef: 'proj', agentId: 'claude', enabled: true }))
    await waitFor(() => expect(result.current.status).toBe('ready'))

    expect(result.current.dispatch.map((item) => item.name)).toEqual(['review', 'refactor'])
    expect(result.current.all.map((item) => item.name)).toEqual(['review', 'refactor', 'model', 'login', 'secret'])
  })

  it('asks without a folder when the folder is the card (null leaves the query) and stays idle when disabled', async () => {
    const { result } = renderHook(() => useReadyCommands({ folderRef: '', agentId: 'claude', enabled: true }))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    expect(automationsApi.fetchCommands.mock.calls[0][0]).toEqual({ folderRef: null, agentId: 'claude' })

    automationsApi.fetchCommands.mockClear()
    const idle = renderHook(() => useReadyCommands({ folderRef: 'proj', agentId: 'codex', enabled: false }))
    expect(idle.result.current.status).toBe('idle')
    expect(automationsApi.fetchCommands).not.toHaveBeenCalled()
  })

  it('turns a failed request into the error state the menu understands', async () => {
    automationsApi.fetchCommands.mockRejectedValue(new Error('boom'))
    const { result } = renderHook(() => useReadyCommands({ folderRef: 'proj', agentId: 'claude', enabled: true }))

    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.dispatch).toEqual([])
  })
})

describe('the "/" menu of the "Ao finalizar" custom field: the keyboard', () => {
  const slash = {
    enabled: true, mode: 'fixed', caps: CAPABILITIES.capabilities.claude,
    commands: { status: 'ready', dispatch: ITEMS.filter((item) => item.handling === 'dispatch'), all: ITEMS },
  }

  function Harness({ initial = '' }) {
    const base = emptyForm(CAPABILITIES)
    const [form, setForm] = useState({ ...base, onFinish: { ...base.onFinish, customEnabled: true, custom: initial } })
    return (
      <OnFinishCard
        form={form} capabilities={CAPABILITIES} kind="claude" agentCaps={CAPABILITIES.capabilities.claude}
        columns={{ status: 'ready', columns: BOARD_COLUMNS }} problem={() => undefined}
        onChange={(patch) => setForm((current) => ({ ...current, ...patch, onFinish: { ...current.onFinish, ...(patch.onFinish ?? {}) } }))}
        slash={slash}
      />
    )
  }

  const open = (initial = '') => {
    render(<Harness initial={initial} />)
    const field = screen.getByLabelText('Comando personalizado')
    fireEvent.change(field, { target: { value: '/re', selectionStart: 3, selectionEnd: 3 } })
    return field
  }

  it('Enter picks the active option and keeps the menu closed afterwards', () => {
    const field = open()
    expect(screen.getAllByRole('option').length).toBe(2)
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(field.value).toBe('/refactor ') // the list is ordered by origin: the user's first
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('Tab picks the option under the arrow', () => {
    const field = open()
    fireEvent.keyDown(field, { key: 'ArrowDown' })
    fireEvent.keyDown(field, { key: 'Tab' })
    expect(field.value).toBe('/review ')
  })

  it('Esc closes the menu and keeps what was typed', () => {
    const field = open()
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(field.value).toBe('/re')
  })

  it('never offers /model, /login or a hidden command', () => {
    open()
    fireEvent.change(screen.getByLabelText('Comando personalizado'), { target: { value: '/', selectionStart: 1, selectionEnd: 1 } })
    const names = screen.getAllByRole('option').map((option) => option.textContent)
    expect(names.join(' ')).not.toMatch(/\/model|\/login|\/secret/)
  })
})
