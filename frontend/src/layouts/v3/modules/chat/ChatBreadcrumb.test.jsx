import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import ChatBreadcrumb from './ChatBreadcrumb.jsx'

afterEach(cleanup)

const READY_WITH_WORKSPACE = { status: 'ready', workspace: { key: '.w5', name: 'QA C4' }, path: '/projects/w/.w5' }
const READY_WITHOUT_WORKSPACE = { status: 'ready', workspace: null, path: '/projects' }
const LOADING = { status: 'loading', workspace: null, path: '/projects' }
const FAILED = { status: 'failed', workspace: null, path: '/projects' }

describe('ChatBreadcrumb', () => {
  it('is a navigation landmark named "Caminho" with real links to Workspaces and to the workspace', () => {
    render(<ChatBreadcrumb place={READY_WITH_WORKSPACE} goTo={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'Caminho' })
    expect(within(nav).getByRole('link', { name: 'Workspaces' }).getAttribute('href')).toBe('/projects')
    expect(within(nav).getByRole('link', { name: 'QA C4' }).getAttribute('href')).toBe('/projects/w/.w5')
    expect(nav.querySelector('h1')).toBeNull()
  })

  it('without a workspace only the Workspaces link is there, and no placeholder', () => {
    render(<ChatBreadcrumb place={READY_WITHOUT_WORKSPACE} goTo={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'Caminho' })
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Workspaces'])
    expect(nav.querySelector('.v3-chat-crumb__placeholder')).toBeNull()
    expect(nav.getAttribute('data-place-status')).toBe('ready')
    expect(nav.hasAttribute('data-has-workspace')).toBe(false)
  })

  it('after a failed read the path is the fallback, with no placeholder', () => {
    render(<ChatBreadcrumb place={FAILED} goTo={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'Caminho' })
    expect(within(nav).getAllByRole('link')).toHaveLength(1)
    expect(nav.querySelector('.v3-chat-crumb__placeholder')).toBeNull()
    expect(nav.getAttribute('data-place-status')).toBe('failed')
  })

  it('while loading with a likely name the slot holds that text (as wide as the name will be), unpainted and hidden', () => {
    render(<ChatBreadcrumb place={{ ...LOADING, pendingName: 'podesubir' }} goTo={() => {}} />)
    const placeholder = screen.getByRole('navigation', { name: 'Caminho' }).querySelector('.v3-chat-crumb__placeholder')
    expect(placeholder.textContent).toBe('podesubir')
    expect(placeholder.getAttribute('data-guess')).toBe('true')
    expect(placeholder.getAttribute('aria-hidden')).toBe('true')
  })

  it('while the registry loads the middle slot is reserved, hidden from assistive technology and not a link', () => {
    render(<ChatBreadcrumb place={LOADING} goTo={() => {}} />)
    const nav = screen.getByRole('navigation', { name: 'Caminho' })
    const placeholder = nav.querySelector('.v3-chat-crumb__placeholder')
    expect(placeholder).toBeTruthy()
    expect(placeholder.getAttribute('aria-hidden')).toBe('true')
    expect(placeholder.closest('a')).toBeNull()
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual(['Workspaces'])
    expect(nav.getAttribute('data-place-status')).toBe('loading')
  })

  it('marks the workspace item as present so the narrow header can keep only the parent', () => {
    render(<ChatBreadcrumb place={READY_WITH_WORKSPACE} goTo={() => {}} />)
    expect(screen.getByRole('navigation', { name: 'Caminho' }).getAttribute('data-has-workspace')).toBe('true')
  })

  it('a plain click goes through goTo with the path, without a page load', () => {
    const goTo = vi.fn()
    render(<ChatBreadcrumb place={READY_WITH_WORKSPACE} goTo={goTo} />)
    const notCancelled = fireEvent.click(screen.getByRole('link', { name: 'QA C4' }))
    expect(goTo).toHaveBeenCalledWith('/projects/w/.w5')
    expect(notCancelled).toBe(false) // the default navigation was prevented
    fireEvent.click(screen.getByRole('link', { name: 'Workspaces' }))
    expect(goTo).toHaveBeenLastCalledWith('/projects')
  })

  it('a click with Ctrl, Cmd or the middle button is left to the browser', () => {
    const goTo = vi.fn()
    render(<ChatBreadcrumb place={READY_WITH_WORKSPACE} goTo={goTo} />)
    const link = screen.getByRole('link', { name: 'QA C4' })
    fireEvent.click(link, { ctrlKey: true })
    fireEvent.click(link, { metaKey: true })
    fireEvent.click(link, { button: 1 })
    expect(goTo).not.toHaveBeenCalled()
  })

  it('shows the current item inside the path only when asked, with aria-current', () => {
    const { rerender } = render(<ChatBreadcrumb place={READY_WITH_WORKSPACE} goTo={() => {}} />)
    expect(document.querySelector('[aria-current="page"]')).toBeNull()
    rerender(<ChatBreadcrumb place={READY_WITH_WORKSPACE} goTo={() => {}} current="Conversa" />)
    const current = screen.getByText('Conversa')
    expect(current.getAttribute('aria-current')).toBe('page')
    expect(current.closest('nav')).toBe(screen.getByRole('navigation', { name: 'Caminho' }))
  })
})
