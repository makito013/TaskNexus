import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import ChatRowItem from './ChatRowItem.jsx'

const ITEM = { archived: false, state: 'free', agentName: 'Claude' }
const row = (extra = {}) => ({
  key: 'Pessoal/alfa::claude::k1', title: 'Pix pago', agentName: 'Claude', updatedAt: null, item: { ...ITEM }, ...extra,
})
const renderRow = (props = {}) => render(<ul><ChatRowItem row={row()} openChat={vi.fn()} {...props} /></ul>)

afterEach(cleanup)

describe('ChatRowItem (format A)', () => {
  it('is one link whose name carries title, agent, state and time', () => {
    renderRow()
    const link = screen.getByRole('link')
    expect(link.getAttribute('href')).toBe('/projects/chat/Pessoal%2Falfa%3A%3Aclaude%3A%3Ak1')
    expect(link.getAttribute('aria-label')).toMatch(/^Pix pago, Claude, .+, sem horário$/)
  })

  it('has no menu and no second control inside the row', () => {
    renderRow()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('with onEnd, puts a "⋯" menu BESIDE the link (never inside it) whose "Encerrar" hands the row over', () => {
    const onEnd = vi.fn()
    const openChat = vi.fn()
    renderRow({ onEnd, openChat })
    const button = screen.getByRole('button', { name: 'Ações do chat Pix pago' })
    expect(screen.getByRole('link').contains(button)).toBe(false)
    expect(button.closest('li')).toBe(screen.getByRole('link').closest('li'))
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Encerrar' }))
    expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ key: 'Pessoal/alfa::claude::k1' }))
    fireEvent.click(button)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Abrir' }))
    expect(openChat).toHaveBeenCalledWith('Pessoal/alfa::claude::k1')
  })

  it('hides the time from the accessibility tree and writes it in the name instead', () => {
    renderRow({ row: row({ updatedAt: Date.now() - 5 * 60 * 1000 }) })
    expect(document.querySelector('.v3-ws-chat__when').getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('link').getAttribute('aria-label')).not.toMatch(/sem horário/)
  })

  it('shows the archived chip and marks the active row', () => {
    renderRow({ row: row({ item: { ...ITEM, archived: true } }), active: true })
    expect(screen.getByText('arquivado')).toBeTruthy()
    expect(screen.getByRole('link').getAttribute('aria-current')).toBe('true')
  })

  it('puts "arquivado" in the name when the chip shows, and only then', () => {
    renderRow({ row: row({ item: { ...ITEM, archived: true } }) })
    expect(screen.getByRole('link').getAttribute('aria-label')).toMatch(/^Pix pago, arquivado, Claude, /)
    cleanup()
    renderRow()
    expect(screen.getByRole('link').getAttribute('aria-label')).not.toMatch(/arquivado/)
  })

  it('a plain click opens the chat in the app; a modified click is left to the browser', () => {
    const openChat = vi.fn()
    renderRow({ openChat })
    const link = screen.getByRole('link')
    fireEvent.click(link, { ctrlKey: true })
    expect(openChat).not.toHaveBeenCalled()
    fireEvent.click(link)
    expect(openChat).toHaveBeenCalledWith('Pessoal/alfa::claude::k1')
  })

  it('marks a chat an automation opened with the "Automação" badge, which is in the name of the link too (phase F)', () => {
    renderRow({ automation: true })
    const link = screen.getByRole('link')
    expect(link.textContent).toContain('Automação')
    expect(link.getAttribute('aria-label')).toMatch(/^Pix pago, Automação, Claude, /)
  })

  it('a manual chat has no "Automação" badge', () => {
    renderRow()
    expect(screen.getByRole('link').textContent).not.toContain('Automação')
  })
})
