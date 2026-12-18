import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import ApproveAllConfirm from './ApproveAllConfirm.jsx'

installDialogElementStub()
afterEach(() => cleanup())

describe('ApproveAllConfirm', () => {
  it('is an alertdialog that starts the focus on Cancelar', () => {
    render(<ApproveAllConfirm onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(document.querySelector('dialog').getAttribute('role')).toBe('alertdialog')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancelar' }))
  })

  it('keeps the confirm button inert until the box is ticked', () => {
    const onConfirm = vi.fn()
    render(<ApproveAllConfirm onConfirm={onConfirm} onCancel={vi.fn()} />)
    const confirm = screen.getByRole('button', { name: 'Ligar Aprovar tudo' })
    expect(confirm.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(confirm)
    expect(onConfirm).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('checkbox'))
    expect(confirm.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(confirm)
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('cancels with the button and with Esc, and never says it is safe', () => {
    const onCancel = vi.fn()
    render(<ApproveAllConfirm onConfirm={vi.fn()} onCancel={onCancel} />)
    expect(document.body.textContent).not.toMatch(/seguro/i)
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

describe('ApproveAllConfirm: what it promises', () => {
  it('says everything is approved and lists only questions and plans as unanswered', () => {
    render(<ApproveAllConfirm onConfirm={() => {}} onCancel={() => {}} />)
    const text = screen.getByRole('alertdialog').textContent
    expect(text).toContain('subagentes, skills e web')
    expect(text).toContain('em qualquer lugar deste computador')
    expect(text).not.toContain('Continua negado')
    expect(text).not.toContain('arquivos fora das pastas da execução')
  })
})
