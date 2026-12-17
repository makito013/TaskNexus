import { describe, it, expect, vi, afterEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, cleanup, act, waitFor, within } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import GridSheet from './GridSheet.jsx'

installDialogElementStub()
afterEach(cleanup)

const LIMITS = { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 }
const grid = (id, name, panels = 0) => ({ id, name, panels: Array.from({ length: panels }, (_, i) => ({ kind: 'chat', ref: { run_id: `${id}-${i}` } })), revision: 1, persisted: true })

// A small stand-in for useMonitorLayout: it keeps the list in state and answers every action like the hook does
// ({ ok, layout, layouts }), so the sheet is proven against the same contract (its own tests prove the hook).
// `vanish`: the id of a grid another device deleted; a write to it answers like the hook does after its re-read (404:
// the list loses that grid, the answer is layout_not_found).
function Harness({ initial = [grid('g1', 'Grade 1', 2), grid('g2', 'Grade 2'), grid('g3', 'Grade 3')], spies, announce, max = LIMITS.max_layouts, vanish = null }) {
  const [layouts, setLayouts] = useState(initial)
  const [activeId, setActiveId] = useState(initial[0].id)
  const [undo, setUndo] = useState(null)
  const [open, setOpen] = useState(false)
  const write = (next, layout) => {
    setLayouts(next)
    return { ok: true, layout, layouts: next }
  }
  const gone = (id) => {
    if (id !== vanish) return null
    setLayouts(layouts.filter((g) => g.id !== id))
    return { ok: false, code: 'layout_not_found' }
  }
  const grids = {
    status: 'ready', layouts, limits: { ...LIMITS, max_layouts: max }, activeId, active: layouts.find((g) => g.id === activeId),
    busy: false, notice: null, undo,
    select: (id) => { spies.select(id); setActiveId(id) },
    create: async () => {
      spies.create()
      const made = grid(`g${layouts.length + 1}`, `Grade ${layouts.length + 1}`)
      setActiveId(made.id)
      return write([...layouts, made], made)
    },
    rename: async (id, name) => {
      spies.rename(id, name)
      const refused = gone(id)
      if (refused) return refused
      const renamed = { ...layouts.find((g) => g.id === id), name }
      return write(layouts.map((g) => (g.id === id ? renamed : g)), renamed)
    },
    move: async (id, direction) => {
      spies.move(id, direction)
      const refused = gone(id)
      if (refused) return refused
      const index = layouts.findIndex((g) => g.id === id)
      const next = [...layouts]
      const to = direction === 'earlier' ? index - 1 : index + 1
      ;[next[index], next[to]] = [next[to], next[index]]
      return write(next, layouts[index])
    },
    remove: async (id) => {
      spies.remove(id)
      const refused = gone(id)
      if (refused) return refused
      const deleted = layouts.find((g) => g.id === id)
      setUndo({ layout: deleted, refusal: null })
      return write(layouts.filter((g) => g.id !== id), deleted)
    },
    undoRemove: async () => {
      const back = undo.layout
      setUndo(null)
      return write([...layouts, back], back)
    },
    dismissUndo: () => setUndo(null),
    dismissNotice: vi.fn(),
    retry: vi.fn(),
  }
  return (
    <>
      <button type="button" data-testid="opener" onClick={() => setOpen(true)}>Grade: atual</button>
      <GridSheet open={open} grids={grids} announce={announce} onClose={() => setOpen(false)} />
    </>
  )
}

function renderSheet(props = {}) {
  const spies = { select: vi.fn(), create: vi.fn(), rename: vi.fn(), move: vi.fn(), remove: vi.fn() }
  const announce = vi.fn()
  render(<Harness spies={spies} announce={announce} {...props} />)
  const opener = screen.getByTestId('opener')
  act(() => opener.focus())
  fireEvent.click(opener)
  return { spies, announce, opener }
}
const sheet = () => screen.getByRole('dialog')
const organize = () => fireEvent.click(within(sheet()).getByRole('button', { name: 'Organizar' }))

describe('GridSheet: choose', () => {
  it('opens on the active grid, a radio of the grids with the panel count', () => {
    renderSheet()
    expect(screen.getByRole('heading', { name: 'Grades' })).toBeTruthy()
    const radios = within(screen.getByRole('radiogroup', { name: 'Grade ativa' })).getAllByRole('radio')
    expect(radios.map((radio) => radio.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(document.activeElement).toBe(radios[0])
    expect(radios[0].textContent).toContain('2 painéis')
    expect(radios[0].textContent).toContain('✓ Ativa')
    fireEvent.keyDown(radios[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(radios[1])
  })

  it('choosing makes that grid active, says it and closes, the focus back on what opened it', () => {
    const { spies, announce, opener } = renderSheet()
    fireEvent.click(screen.getByRole('radio', { name: /Grade 2/ }))
    expect(spies.select).toHaveBeenCalledWith('g2')
    expect(announce).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('"Nova grade" creates one and closes; at the cap it is aria-disabled and says why', async () => {
    const { spies } = renderSheet()
    fireEvent.click(screen.getByRole('button', { name: 'Nova grade' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(spies.create).toHaveBeenCalledTimes(1)
    cleanup()
    const capped = renderSheet({ max: 3 })
    const create = screen.getByRole('button', { name: 'Nova grade' })
    expect(create.getAttribute('aria-disabled')).toBe('true')
    expect(document.getElementById(create.getAttribute('aria-describedby')).textContent).toContain('3')
    fireEvent.click(create)
    expect(capped.spies.create).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

describe('GridSheet: organize', () => {
  it('"Subir" of the first and "Descer" of the last are aria-disabled; moving keeps the focus on the same button', async () => {
    const { spies } = renderSheet()
    organize()
    expect(screen.getByRole('heading', { name: 'Organizar grades' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Concluir' })))
    expect(screen.getByRole('button', { name: 'Subir “Grade 1”' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('button', { name: 'Descer “Grade 3”' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Subir “Grade 1”' }))
    expect(spies.move).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Descer “Grade 1”' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Descer “Grade 1”' })))
    expect(spies.move).toHaveBeenCalledWith('g1', 'later')
    const names = within(screen.getByRole('list', { name: 'Grades salvas' })).getAllByRole('listitem').map((line) => line.dataset.sheetLine)
    expect(names).toEqual(['g2', 'g1', 'g3'])
    fireEvent.click(screen.getByRole('button', { name: 'Concluir' }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Organizar' })))
  })

  it('renames in place: Enter saves and the focus goes back to "Renomear"', async () => {
    const { spies } = renderSheet()
    organize()
    fireEvent.click(screen.getByRole('button', { name: 'Renomear “Grade 2”' }))
    const input = screen.getByRole('textbox', { name: 'Nome da grade' })
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: 'Servidores' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Renomear “Servidores”' })))
    expect(spies.rename).toHaveBeenCalledWith('g2', 'Servidores')
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('Esc in the name field cancels only the field: the sheet stays open and nothing is written', async () => {
    const { spies } = renderSheet()
    organize()
    fireEvent.click(screen.getByRole('button', { name: 'Renomear “Grade 2”' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Nome da grade' }), { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Organizar grades' })).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Renomear “Grade 2”' })))
    expect(spies.rename).not.toHaveBeenCalled()
  })

  it('an empty name is refused in place, without writing', () => {
    const { spies } = renderSheet()
    organize()
    fireEvent.click(screen.getByRole('button', { name: 'Renomear “Grade 2”' }))
    const input = screen.getByRole('textbox', { name: 'Nome da grade' })
    fireEvent.change(input, { target: { value: '   ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(spies.rename).not.toHaveBeenCalled()
  })

  it('deleting puts the focus on the neighbour line and shows "Desfazer", which brings the grid back', async () => {
    const { spies, announce } = renderSheet()
    organize()
    fireEvent.click(screen.getByRole('button', { name: 'Excluir “Grade 2”' }))
    await waitFor(() => expect(document.activeElement?.dataset.sheetLine).toBe('g3'))
    expect(spies.remove).toHaveBeenCalledWith('g2')
    expect(announce).toHaveBeenCalled()
    const strip = screen.getByRole('group', { name: 'Grade excluída' })
    fireEvent.click(within(strip).getByRole('button', { name: 'Desfazer' }))
    await waitFor(() => expect(document.activeElement?.dataset.sheetLine).toBe('g2'))
    expect(screen.queryByRole('group', { name: 'Grade excluída' })).toBeNull()
  })

  it('the last grid cannot be deleted, and says so', () => {
    const { spies } = renderSheet({ initial: [grid('g1', 'Grade 1')] })
    organize()
    const remove = screen.getByRole('button', { name: 'Excluir “Grade 1”' })
    expect(remove.getAttribute('aria-disabled')).toBe('true')
    expect(document.getElementById(remove.getAttribute('aria-describedby')).textContent).toBe('A última grade não pode ser excluída.')
    fireEvent.click(remove)
    expect(spies.remove).not.toHaveBeenCalled()
  })

  it('a name that looks like HTML is shown as text', () => {
    renderSheet({ initial: [grid('g1', '<img src=x onerror=alert(1)>')] })
    expect(screen.getByRole('radio').textContent).toContain('<img src=x onerror=alert(1)>')
    expect(sheet().querySelector('img')).toBeNull()
  })
})

describe('GridSheet: a grid deleted on another device while organizing', () => {
  const focusedLine = () => document.activeElement?.dataset.sheetLine

  it('"Descer" on it: the focus goes to the line that took its place, never to <body>', async () => {
    const { spies } = renderSheet({ vanish: 'g2' })
    organize()
    const button = screen.getByRole('button', { name: 'Descer “Grade 2”' })
    act(() => button.focus())
    fireEvent.click(button)
    await waitFor(() => expect(focusedLine()).toBe('g3'))
    expect(spies.move).toHaveBeenCalledWith('g2', 'later')
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('"Subir" on the last line: the focus goes to the line before it', async () => {
    renderSheet({ vanish: 'g3' })
    organize()
    const button = screen.getByRole('button', { name: 'Subir “Grade 3”' })
    act(() => button.focus())
    fireEvent.click(button)
    await waitFor(() => expect(focusedLine()).toBe('g2'))
  })

  it('"Excluir" on it: the focus goes to the line that took its place', async () => {
    renderSheet({ vanish: 'g2' })
    organize()
    const button = screen.getByRole('button', { name: 'Excluir “Grade 2”' })
    act(() => button.focus())
    fireEvent.click(button)
    await waitFor(() => expect(focusedLine()).toBe('g3'))
  })

  it('saving its new name: the field goes and the focus goes to the line that took its place', async () => {
    renderSheet({ vanish: 'g2' })
    organize()
    fireEvent.click(screen.getByRole('button', { name: 'Renomear “Grade 2”' }))
    const input = screen.getByRole('textbox', { name: 'Nome da grade' })
    fireEvent.change(input, { target: { value: 'Outro nome' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(focusedLine()).toBe('g3'))
    expect(screen.queryByRole('textbox')).toBeNull()
  })
})
