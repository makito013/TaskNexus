import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import GridNotice from './GridNotice.jsx'
import { GRID_NOTICE, gridText } from './useMonitorLayout.js'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const noticeOf = (kind, arg) => ({ id: 1, kind, text: GRID_NOTICE[kind].text(arg), speech: GRID_NOTICE[kind].speech })
const deleted = { layout: { id: 'g', name: 'Trabalho', position: 1, panels: [] }, refusal: null }

function mount(props = {}) {
  const handlers = { onDismissNotice: vi.fn(), onRetry: vi.fn(), onUndo: vi.fn(), onDismissUndo: vi.fn() }
  const view = render(<GridNotice notice={null} undo={null} {...handlers} {...props} />)
  return { ...handlers, ...view }
}

describe('GridNotice', () => {
  it('renders nothing when there is nothing to say', () => {
    const { container } = mount()
    expect(container.firstChild).toBeNull()
  })

  it('the undo strip names the grid, offers "Desfazer" and "Dispensar", and never expires', () => {
    vi.useFakeTimers()
    const { onUndo, onDismissUndo } = mount({ undo: deleted })
    expect(screen.getByText('Grade “Trabalho” excluída.')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(10 * 60 * 1000) })
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Desfazer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dispensar' }))
    expect(onUndo).toHaveBeenCalledTimes(1)
    expect(onDismissUndo).toHaveBeenCalledTimes(1)
  })

  it('a refused undo keeps the strip and says why inside it', () => {
    mount({ undo: { ...deleted, refusal: { code: 'too_many_layouts', text: gridText.undoRefused(8), speech: gridText.undoRefused(8) } } })
    expect(screen.getByRole('button', { name: 'Desfazer' })).toBeTruthy()
    expect(screen.getByText('Não deu para restaurar: já há 8 grades. Exclua uma e toque em Desfazer de novo.')).toBeTruthy()
  })

  it.each([
    ['merged', undefined, 'Atualizada com mudanças de outro aparelho.', false],
    ['deleted_elsewhere', 'Grade 1', 'Esta grade foi excluída em outro aparelho. Você está agora em “Grade 1”.', true],
    ['other_deleted_elsewhere', 'Grade 2', 'A grade “Grade 2” foi excluída em outro aparelho.', true],
    ['other_deleted_elsewhere', '', 'Uma grade foi excluída em outro aparelho.', true],
    ['delete_conflict', undefined, 'Esta grade mudou em outro aparelho. Confira antes de excluir.', true],
    ['last_layout', undefined, 'A última grade não pode ser excluída.', false],
  ])('%s is a role="note" with its text, dismissable, never a live region', (kind, arg, text, warns) => {
    const { onDismissNotice, container } = mount({ notice: noticeOf(kind, arg) })
    const note = screen.getByRole('note')
    expect(note.textContent).toContain(text)
    expect(Boolean(note.querySelector('svg'))).toBe(warns)
    expect(note.className.includes('--warn')).toBe(warns)
    expect(container.querySelector('[role="status"], [role="alert"], [aria-live]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Dispensar' }))
    expect(onDismissNotice).toHaveBeenCalledTimes(1)
  })

  it('a failed write is the one role="alert" and "Tentar de novo" only asks to read again', () => {
    const { onRetry } = mount({ notice: noticeOf('write_failed') })
    expect(screen.getByRole('alert').textContent).toContain('Não consegui salvar a grade. Tente de novo.')
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('shows the notice above the undo strip when both exist', () => {
    const { container } = mount({ notice: noticeOf('merged'), undo: deleted })
    const blocks = [...container.querySelector('.v3-mon-gnotices').children]
    expect(blocks[0].getAttribute('role')).toBe('note')
    expect(blocks[1].getAttribute('role')).toBe('group')
  })
})
