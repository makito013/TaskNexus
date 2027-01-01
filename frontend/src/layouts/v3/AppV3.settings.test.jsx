import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react'
import { installDialogElementStub } from '../../test/dialogElementStub.js'
import { api } from '../../services/api.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import AppV3 from './AppV3.jsx'

installDialogElementStub()

function startAt(pathname) {
  window.history.replaceState({}, '', pathname)
}

const heading = () => screen.getByRole('heading', { level: 1, name: 'Configurações' })

describe('AppV3 with the settings screen', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
    vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
    vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
    vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchNotificationSettings').mockResolvedValue({})
    vi.spyOn(api, 'fetchBoardSettings').mockResolvedValue({ done_files_retention_days: 0 })
    vi.spyOn(api, 'fetchBoardFilesUsage').mockResolvedValue({
      as_of: 1, done_column: { slug: 'feito', label: 'Feito' }, total: { files: 2, bytes: 20 }, deletable: { files: 1, bytes: 10 },
    })
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    window.localStorage.clear()
    startAt('/')
  })

  it('opens /settings directly', () => {
    startAt('/settings')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/settings')
    expect(heading()).toBeTruthy()
  })

  it('opens from the rail', () => {
    startAt('/tasks')
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Ajustes, configurações' }))
    expect(window.location.pathname).toBe('/settings')
    expect(heading()).toBeTruthy()
  })

  it('sends an unknown path under /settings to the default module', () => {
    startAt('/settings/whatever')
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/tasks')
  })

  describe('the category in the address', () => {
    const address = () => window.location.pathname + window.location.search
    const menu = () => within(screen.getByRole('navigation', { name: 'Categorias de configurações' }))
    const link = (name) => menu().getByRole('link', { name })
    const currentCategory = () => menu().getAllByRole('link').filter((node) => node.getAttribute('aria-current') === 'page').map((node) => node.textContent)
    const openAt = (to) => {
      startAt(to)
      render(<AppV3 initialTheme="light" />)
    }
    // The browser's back/forward: the address moves, then popstate.
    const travelTo = (to) => act(() => {
      startAt(to)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })

    it.each([
      ['/settings', 'Geral', 'Geral'],
      ['/settings?section=general', 'Geral', 'Geral'],
      ['/settings?section=assistant', 'Assistente', 'Menu e assistente'],
      ['/settings?section=notifications', 'Notificações', 'Notificações'],
      ['/settings?section=board', 'Board', 'Board'],
      ['/settings?section=whatever', 'Geral', 'Geral'],
    ])('%s opens %s, with no redirect', (to, category, panel) => {
      openAt(to)
      expect(address()).toBe(to)
      expect(currentCategory()).toEqual([category])
      expect(screen.getByRole('region', { name: panel })).toBeTruthy()
    })

    it('a click changes the panel with a new history entry and keeps the focus on the item', () => {
      openAt('/settings')
      const push = vi.spyOn(window.history, 'pushState')
      act(() => link('Assistente').focus())
      fireEvent.click(link('Assistente'))
      expect(push).toHaveBeenCalledTimes(1)
      expect(address()).toBe('/settings?section=assistant')
      expect(currentCategory()).toEqual(['Assistente'])
      expect(screen.queryByRole('region', { name: 'Geral' })).toBeNull()
      expect(document.activeElement).toBe(link('Assistente'))
    })

    it.each(['/settings', '/settings?section=whatever', '/settings?section=general'])(
      'at %s, a click on the open category does nothing, not even reload the page',
      (to) => {
        openAt(to)
        const push = vi.spyOn(window.history, 'pushState')
        // fireEvent returns false when the default (following the link) was prevented.
        expect(fireEvent.click(link('Geral'))).toBe(false)
        expect(push).not.toHaveBeenCalled()
        expect(address()).toBe(to)
      },
    )

    it('leaves a modified click to the browser', () => {
      openAt('/settings')
      const push = vi.spyOn(window.history, 'pushState')
      // Read after the app, then stopped: jsdom cannot follow a link.
      let prevented
      window.addEventListener('click', (event) => {
        prevented = event.defaultPrevented
        event.preventDefault()
      }, { once: true })
      fireEvent.click(link('Assistente'), { ctrlKey: true })
      expect(prevented).toBe(false)
      expect(push).not.toHaveBeenCalled()
      expect(link('Assistente').getAttribute('href')).toBe('/settings?section=assistant')
    })

    it('back and forward change the category, and the focus lost with the panel goes to the current item', () => {
      openAt('/settings')
      fireEvent.click(link('Assistente'))
      act(() => screen.getByRole('switch', { name: 'Mostrar o assistente' }).focus())
      travelTo('/settings')
      expect(currentCategory()).toEqual(['Geral'])
      expect(document.activeElement).toBe(link('Geral'))
      travelTo('/settings?section=assistant')
      expect(currentCategory()).toEqual(['Assistente'])
      // The focus was not lost this time: it stays where it was.
      expect(document.activeElement).toBe(link('Geral'))
    })

    it('says the name of the category that was opened, and nothing for the one already open', async () => {
      openAt('/settings')
      const region = document.querySelector('.v3-status-announcer')
      fireEvent.click(link('Geral'))
      await act(() => new Promise((resolve) => { setTimeout(resolve, 20) }))
      expect(region.textContent).toBe('')
      fireEvent.click(link('Assistente'))
      await waitFor(() => expect(region.textContent).toBe('Assistente'))
    })

    it('back with the dialog of the Board open cancels it and leaves the focus on the menu', async () => {
      const purge = vi.spyOn(api, 'purgeBoardFiles').mockResolvedValue({})
      openAt('/settings')
      fireEvent.click(link('Board'))
      const erase = screen.getByRole('button', { name: 'Excluir agora' })
      await waitFor(() => expect(erase.getAttribute('aria-disabled')).toBeNull())
      // A real click focuses the button; fireEvent does not.
      act(() => erase.focus())
      fireEvent.click(erase)
      expect(await screen.findByRole('alertdialog')).toBeTruthy()
      travelTo('/settings')
      expect(screen.queryByRole('alertdialog')).toBeNull()
      expect(currentCategory()).toEqual(['Geral'])
      expect(document.activeElement).toBe(link('Geral'))
      expect(purge).not.toHaveBeenCalled()
    })

    it('comes back from the rail on the category it was left on', () => {
      openAt('/settings')
      fireEvent.click(link('Notificações'))
      const rail = within(screen.getByRole('navigation', { name: 'Módulos' }))
      fireEvent.click(rail.getByRole('button', { name: /^Tarefas/ }))
      expect(window.location.pathname).toBe('/tasks')
      fireEvent.click(rail.getByRole('button', { name: 'Ajustes, configurações' }))
      expect(address()).toBe('/settings?section=notifications')
      expect(currentCategory()).toEqual(['Notificações'])
      expect(document.activeElement).toBe(heading())
    })
  })
})
