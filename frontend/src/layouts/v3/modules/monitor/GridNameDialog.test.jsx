import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import GridNameDialog from './GridNameDialog.jsx'

installDialogElementStub()

beforeEach(() => resetDialogElementStubState())
afterEach(cleanup)

const grid = { id: 'g1', name: 'Grade 2', panels: [] }

function mount({ onSubmit = vi.fn().mockResolvedValue({ ok: true }), ...props } = {}) {
  const onClose = vi.fn()
  const view = render(<GridNameDialog open grid={grid} maxLength={24} onSubmit={onSubmit} onClose={onClose} {...props} />)
  return { onSubmit, onClose, ...view }
}
const field = () => screen.getByLabelText('Nome da grade')
const type = (value) => fireEvent.change(field(), { target: { value } })
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

describe('GridNameDialog', () => {
  it('opens at the top, on the field, with the current name and the count', () => {
    const { container } = mount()
    expect(container.querySelector('dialog').className).toContain('v3-dialog--top')
    expect(screen.getByRole('heading', { name: 'Renomear grade' })).toBeTruthy()
    expect(document.activeElement).toBe(field())
    expect(field().value).toBe('Grade 2')
    expect(screen.getByText('7/24')).toBeTruthy()
  })

  it('renders nothing while closed', () => {
    const { container } = render(<GridNameDialog open={false} grid={grid} onSubmit={vi.fn()} onClose={vi.fn()} />)
    expect(container.querySelector('dialog')).toBeNull()
  })

  it.each([['empty', ''], ['only spaces', '    ']])('%s: says so, marks the field, keeps the focus there and writes nothing', (_label, value) => {
    const { onSubmit } = mount()
    type(value)
    save()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Digite um nome para a grade.')).toBeTruthy()
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(field().getAttribute('aria-describedby')).textContent).toBe('Digite um nome para a grade.')
    expect(document.activeElement).toBe(field())
  })

  it('25 characters is refused with its length; 24 goes through trimmed; the count turns danger above 24', async () => {
    const { onSubmit } = mount()
    type('a'.repeat(25))
    expect(screen.getByText('25/24').className).toContain('--over')
    save()
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByText('Use até 24 caracteres. Este tem 25.')).toBeTruthy()
    type(`  ${'a'.repeat(24)}  `)
    expect(screen.queryByText('Use até 24 caracteres. Este tem 25.')).toBeNull()
    save()
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('a'.repeat(24)))
  })

  it('counts code points, not UTF-16 units (an emoji is one)', () => {
    mount()
    type('😀'.repeat(24))
    expect(screen.getByText('24/24').className).not.toContain('--over')
    type('😀'.repeat(25))
    expect(screen.getByText('25/24').className).toContain('--over')
  })

  it('saves the trimmed name with Enter, shows "Salvando…" meanwhile and closes on success', async () => {
    let finish
    const onSubmit = vi.fn(() => new Promise((resolve) => { finish = resolve }))
    const { onClose } = mount({ onSubmit })
    type('  <img src=x onerror=1>  ')
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('<img src=x onerror=1>')
    expect(screen.getByRole('button', { name: 'Salvando…' }).disabled).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    finish({ ok: true })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('Escape and "Cancelar" close without writing', () => {
    const { onSubmit, onClose } = mount()
    fireEvent.keyDown(field(), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('a name the server refuses stays open with the server text on the field', async () => {
    const { onClose } = mount({ onSubmit: vi.fn().mockResolvedValue({ ok: false, code: 'layout_name_invalid' }) })
    save()
    expect(await screen.findByText('Use um nome de 1 a 24 caracteres, sem caracteres invisíveis.')).toBeTruthy()
    expect(field().getAttribute('aria-invalid')).toBe('true')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('a failed write stays open with its own alert and can be tried again', async () => {
    const onSubmit = vi.fn().mockResolvedValueOnce({ ok: false, code: 'request_failed' }).mockResolvedValue({ ok: true })
    const { onClose } = mount({ onSubmit })
    save()
    expect((await screen.findByRole('alert')).textContent).toBe('Não consegui renomear agora. Tente de novo.')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Salvar' }).disabled).toBe(false)
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('a grade deleted elsewhere closes the dialog (the screen tells it)', async () => {
    const { onClose } = mount({ onSubmit: vi.fn().mockResolvedValue({ ok: false, code: 'layout_not_found' }) })
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('hands the focus back to "Renomear" when it closes', () => {
    const trigger = document.createElement('button')
    document.body.appendChild(trigger)
    const view = render(<GridNameDialog open grid={grid} onSubmit={vi.fn()} onClose={vi.fn()} returnFocusTo={() => trigger} />)
    view.rerender(<GridNameDialog open={false} grid={grid} onSubmit={vi.fn()} onClose={vi.fn()} returnFocusTo={() => trigger} />)
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })
})
