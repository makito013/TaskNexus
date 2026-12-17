import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import GridManageBar from './GridManageBar.jsx'

afterEach(cleanup)

const grid = (id, name) => ({ id, name, panels: [] })
const THREE = [grid('a', 'Grade 1'), grid('b', 'Grade 2'), grid('c', 'Grade 3')]

function mount({ activeIndex = 1, layouts = THREE, busy = false } = {}) {
  const handlers = { onRename: vi.fn(), onMove: vi.fn(), onDelete: vi.fn() }
  render(<GridManageBar active={layouts[activeIndex]} layouts={layouts} busy={busy} {...handlers} />)
  return handlers
}
const button = (name) => screen.getByRole('button', { name })

describe('GridManageBar', () => {
  it('names the grid in each button and acts on click', () => {
    const { onRename, onMove, onDelete } = mount()
    fireEvent.click(button('Renomear a grade “Grade 2”'))
    fireEvent.click(button('Mover “Grade 2” para a esquerda'))
    fireEvent.click(button('Mover “Grade 2” para a direita'))
    fireEvent.click(button('Excluir a grade “Grade 2”'))
    expect(onRename).toHaveBeenCalledTimes(1)
    expect(onMove.mock.calls).toEqual([['earlier'], ['later']])
    expect(onDelete).toHaveBeenCalledTimes(1)
  })

  it('moving at the ends is aria-disabled, does nothing, and the focus stays on the button', () => {
    const first = mount({ activeIndex: 0 })
    const left = button('Mover “Grade 1” para a esquerda')
    left.focus()
    expect(left.getAttribute('aria-disabled')).toBe('true')
    expect(left.disabled).toBe(false)
    fireEvent.click(left)
    expect(first.onMove).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(left)
    cleanup()
    const last = mount({ activeIndex: 2 })
    const right = button('Mover “Grade 3” para a direita')
    expect(right.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(right)
    expect(last.onMove).not.toHaveBeenCalled()
  })

  it('"Excluir" is aria-disabled on the last grade left and points at the reason', () => {
    const { onDelete } = mount({ layouts: [grid('a', 'Grade 1')], activeIndex: 0 })
    const remove = button('Excluir a grade “Grade 1”')
    expect(remove.getAttribute('aria-disabled')).toBe('true')
    expect(remove.getAttribute('aria-describedby')).toBe('v3-mon-glast')
    fireEvent.click(remove)
    expect(onDelete).not.toHaveBeenCalled()
  })

  it('with a write in flight, move and delete are aria-disabled; renaming stays available', () => {
    const { onRename, onMove, onDelete } = mount({ busy: true })
    for (const name of ['Mover “Grade 2” para a esquerda', 'Mover “Grade 2” para a direita', 'Excluir a grade “Grade 2”']) {
      expect(button(name).getAttribute('aria-disabled')).toBe('true')
      fireEvent.click(button(name))
    }
    expect(onMove).not.toHaveBeenCalled()
    expect(onDelete).not.toHaveBeenCalled()
    expect(button('Renomear a grade “Grade 2”').getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(button('Renomear a grade “Grade 2”'))
    expect(onRename).toHaveBeenCalledTimes(1)
  })
})
