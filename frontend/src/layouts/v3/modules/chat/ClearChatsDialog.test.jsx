import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import ClearChatsDialog from './ClearChatsDialog.jsx'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'

installDialogElementStub()
afterEach(cleanup)

const open = (props = {}) => render(
  <ClearChatsDialog folderName="alfa" count={3} onConfirm={vi.fn()} onClose={vi.fn()} {...props} />,
)

describe('ClearChatsDialog', () => {
  it('names the folder and the exact count, and says the search and filters do not narrow it', () => {
    open()
    expect(screen.getByRole('dialog', { name: 'Limpar as conversas de alfa?' })).toBeTruthy()
    expect(screen.getByText(/Encerra 3 chats desta pasta, mesmo os que a busca ou os filtros escondem/)).toBeTruthy()
  })

  it('names the project too when the list mixes projects (two folders may share a name)', () => {
    open({ projectName: 'Pessoal' })
    expect(screen.getByRole('dialog', { name: 'Limpar as conversas de alfa (Pessoal)?' })).toBeTruthy()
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
