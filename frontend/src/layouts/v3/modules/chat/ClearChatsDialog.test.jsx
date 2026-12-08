import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import ClearChatsDialog from './ClearChatsDialog.jsx'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

installDialogElementStub()
afterEach(cleanup)

const open = (props = {}) => render(
  <ClearChatsDialog projectName="Pessoal" count={3} onConfirm={vi.fn()} onClose={vi.fn()} {...props} />,
)

describe('ClearChatsDialog', () => {
  it('names the project and the exact count, and says the search and filters do not narrow it', () => {
    open()
    expect(screen.getByRole('dialog', { name: 'Limpar as conversas de Pessoal?' })).toBeTruthy()
    expect(screen.getByText(/Encerra 3 chats deste projeto, mesmo os que a busca ou os filtros escondem/)).toBeTruthy()
  })

  it('confirms through "Limpar conversas" and refuses a second press while busy', () => {
    const onConfirm = vi.fn()
    open({ onConfirm })
    fireEvent.click(screen.getByRole('button', { name: 'Limpar conversas' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
    cleanup()
    open({ onConfirm, busy: true })
    fireEvent.click(screen.getByRole('button', { name: 'Limpando…' }))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('says how many chats were left behind', () => {
    open({ failedCount: 2 })
    expect(screen.getByRole('alert').textContent).toBe('Não foi possível encerrar 2 chats. Tente de novo.')
  })
})
