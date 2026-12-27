// QA coverage for the v3 shell (phase 4): spec copy, CSS contracts and real
// browser-history navigation that the unit tests of each piece do not pin down.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { api } from '../../services/api.js'
import { workspacesApi } from '../../services/workspacesApi.js'
import AppV3 from './AppV3.jsx'

const here = path.dirname(fileURLToPath(import.meta.url))
const readCss = (relative) => fs.readFileSync(path.join(here, relative), 'utf8')

const SPEC_COPY = {
  '/home': {
    panel: 'Ainda estou me arrumando. Quando eu acordar, resumo o seu dia e chamo o colega certo.',
    pet: 'bit',
  },
  '/finance': {
    panel: 'Ainda não cheguei. Quando eu acordar, falo de dinheiro com calma e peço sua aprovação antes de mexer em algo.',
    pet: 'fin',
  },
}

describe('v3 shell QA', () => {
  beforeEach(() => {
    window.localStorage.clear()
    // The Tarefas screen fetches on mount; keep every test off the network.
    vi.spyOn(api, 'fetchGlobalTasks').mockResolvedValue([])
    vi.spyOn(api, 'fetchCards').mockResolvedValue([])
    vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue([])
    vi.spyOn(api, 'fetchProjects').mockResolvedValue([])
    // The Projetos e agentes screen reads the registry, the agents and both session lists.
    vi.spyOn(api, 'fetchAgents').mockResolvedValue([])
    vi.spyOn(api, 'fetchActiveSessions').mockResolvedValue({})
    vi.spyOn(api, 'fetchPersistedSessions').mockResolvedValue({})
    vi.spyOn(workspacesApi, 'fetchWorkspaces').mockResolvedValue({ seeded: null, workspaces: [] })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    window.history.replaceState({}, '', '/')
  })

  it.each(Object.entries(SPEC_COPY))('shows the spec copy in the voice of the pet for %s', (route, spec) => {
    window.history.replaceState({}, '', route)
    render(<AppV3 initialTheme="light" />)
    expect(screen.getByRole('main').querySelector(`.v3-pet--${spec.pet}.v3-pet--sleeping`)).toBeTruthy()
    expect(screen.getByRole('main').textContent).toContain(spec.panel)
  })

  it('has no bar at the top: the screen is the only child of the content column, on every module', () => {
    for (const route of ['/tasks', '/home', '/finance', '/projects', '/board', '/automations', '/artifacts', '/settings']) {
      window.history.replaceState({}, '', route)
      const { unmount } = render(<AppV3 initialTheme="light" />)
      expect([...document.querySelector('.v3-shell__column').children], route).toEqual([screen.getByRole('main')])
      expect(screen.queryByRole('region', { name: 'Equipe' }), route).toBeNull()
      expect(screen.getByRole('navigation', { name: 'Módulos' }), route).toBeTruthy()
      unmount()
    }
  })

  it('the two modules without a screen say "Em breve" as text in the rail', () => {
    window.history.replaceState({}, '', '/tasks')
    render(<AppV3 initialTheme="light" />)
    const rail = screen.getByRole('navigation', { name: 'Módulos' })
    const soon = rail.querySelectorAll('.v3-rail__soon')
    expect(soon).toHaveLength(2)
    soon.forEach((node) => expect(node.textContent).toBe('Em breve'))
    expect(screen.getByRole('button', { name: 'Tarefas' }).querySelector('.v3-rail__soon')).toBeNull()
  })

  it('rail controls are native buttons in DOM (tab) order, with no positive tabindex', () => {
    window.history.replaceState({}, '', '/tasks')
    render(<AppV3 initialTheme="light" />)
    const rail = screen.getByRole('navigation', { name: 'Módulos' })
    const focusables = [...rail.querySelectorAll('button, a[href], [tabindex]')]
    expect(focusables.map((el) => el.tagName)).toEqual(Array(9).fill('BUTTON'))
    expect(focusables.every((el) => !(el.tabIndex > 0))).toBe(true)
    expect(focusables.map((el) => el.getAttribute('aria-label'))).toEqual([
      'Início, em breve',
      'Tarefas',
      'Finanças, em breve',
      'Projetos e agentes',
      'Board',
      'Automações',
      'Artefatos',
      'Ajustes, configurações',
      'Mudar para tema escuro',
    ])
    // the rail comes before the screen in DOM order
    expect(rail.compareDocumentPosition(screen.getByRole('main')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('browser back and forward walk through the modules through the real history', async () => {
    window.history.replaceState({}, '', '/tasks')
    const lengthBefore = window.history.length
    render(<AppV3 initialTheme="light" />)
    fireEvent.click(screen.getByRole('button', { name: 'Finanças, em breve' }))
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(window.history.length).toBe(lengthBefore + 2)

    window.history.back()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Finanças' })).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Finanças, em breve' }).getAttribute('aria-current')).toBe('page')
    window.history.back()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Tarefas' })).toBeTruthy())
    window.history.forward()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Finanças' })).toBeTruthy())
  })

  it('redirecting / does not add a history entry', () => {
    window.history.replaceState({}, '', '/')
    const lengthBefore = window.history.length
    render(<AppV3 initialTheme="light" />)
    expect(window.location.pathname).toBe('/tasks')
    expect(window.history.length).toBe(lengthBefore)
  })

  it('does not expose the gallery in the rail', () => {
    window.history.replaceState({}, '', '/tasks')
    render(<AppV3 initialTheme="light" />)
    expect(document.querySelector('a[href*="gallery"]')).toBeNull()
    expect(screen.queryByText(/galeria/i)).toBeNull()
  })
})

describe('v3 shell CSS contracts', () => {
  it('rail token is 84px and items are 72px wide with a 56px minimum height', () => {
    expect(readCss('./theme/tokens.css')).toMatch(/--v3-rail:\s*84px/)
    const rail = readCss('./components/ModuleRail/ModuleRail.css')
    expect(rail).toMatch(/\.v3-rail__item\s*\{[^}]*width:\s*72px/)
    expect(rail).toMatch(/\.v3-rail__item\s*\{[^}]*min-height:\s*56px/)
    expect(rail).toMatch(/\.v3-rail__theme\s*\{[^}]*width:\s*48px[^}]*height:\s*48px/s)
  })

  it('screen headings shrink to the text so the focus ring hugs it, and the ring is not removed', () => {
    expect(readCss('./AppV3.css')).toMatch(/\.v3-screen__title\s*\{[^}]*align-self:\s*flex-start/)
    expect(readCss('./components/ComingSoon/ComingSoon.css')).toMatch(
      /\.v3-coming-soon__title\s*\{[^}]*align-self:\s*flex-start/,
    )
    const base = readCss('./theme/base.css')
    expect(base).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px/)
    expect(base).not.toMatch(/outline:\s*none/)
  })

  it('the island button variant uses label size at weight 600', () => {
    expect(readCss('./components/Button/Button.css')).toMatch(
      /\.v3-button--island\s*\{[^}]*font-size:\s*var\(--v3-type-label-size\)[^}]*font-weight:\s*600/s,
    )
  })

  it('the screen starts at the padding of the shell, never under the safe area, with no gap left for a bar', () => {
    const css = readCss('./AppV3.css')
    expect(css).toMatch(
      /\n\.v3-shell__screen\s*\{\s*padding:\s*max\(var\(--v3-space-7\), env\(safe-area-inset-top, 0px\)\) var\(--v3-space-7\) var\(--v3-space-7\);/,
    )
    for (const [, body] of css.matchAll(/\.v3-shell__column\s*\{([^}]*)\}/g)) expect(body).not.toMatch(/gap/)
  })

  it('the assistant floats over the page and under the drawer, the menus and the toasts, and takes the touch for itself', () => {
    const css = readCss('./components/Assistant/Assistant.css')
    expect(css).toMatch(/\.v3-assistant__robot,\s*\.v3-assistant__window\s*\{\s*position:\s*fixed;\s*z-index:\s*40;/)
    expect(css).toMatch(/\.v3-assistant__robot\s*\{[^}]*touch-action:\s*none/)
    expect(css).toMatch(/\.v3-assistant__robot > \*\s*\{\s*pointer-events:\s*none/)
    const layer = (file, selector) => Number(readCss(file).match(new RegExp(`\\n\\.${selector}\\s*\\{[^}]*z-index:\\s*(\\d+)`))[1])
    expect(layer('./modules/viewer/Viewer.css', 'v3-viewer-drawer')).toBe(50)
    expect(layer('./modules/artifacts/ArtifactMenu.css', 'v3-artifact-menu__scrim')).toBeGreaterThan(50)
    expect(layer('./components/Toast/Toast.css', 'v3-toast-region')).toBe(100)
  })

  it('the shell stylesheets never use position: fixed', () => {
    const files = [
      './AppV3.css',
      './components/StatusAnnouncer/StatusAnnouncer.css',
      './components/ModuleRail/ModuleRail.css',
      './components/ComingSoon/ComingSoon.css',
    ]
    for (const file of files) {
      const withoutComments = readCss(file).replace(/\/\*[\s\S]*?\*\//g, '')
      expect(withoutComments, file).not.toMatch(/position:\s*fixed/)
    }
  })
})

describe('ModuleRail short-window CSS contract', () => {
  const rail = () => readCss('./components/ModuleRail/ModuleRail.css').replace(/\/\*[\s\S]*?\*\//g, '')

  it('rail children never shrink, so a short window scrolls the rail instead of squashing it', () => {
    expect(rail()).toMatch(/\.v3-rail\s*>\s*\*\s*\{[^}]*flex-shrink:\s*0/)
    expect(rail()).toMatch(/\.v3-rail\s*\{[^}]*overflow-y:\s*auto/)
  })

  it('active bar sits at left:-3px so it stays visible with and without the scrollbar', () => {
    // Rail is 84px with a 1px right border = 83px content box; the global 4px scrollbar
    // (index.css) can take 4 more = 79px. The 72px item is centered at 5.5px / 3.5px from
    // the edge, so a 3px bar at -3px is visible in both; the old -6px clipped it.
    const bar = rail().match(/\.v3-rail__item--active::before\s*\{([^}]*)\}/)[1]
    expect(bar).toMatch(/left:\s*-3px/)
    expect(bar).toMatch(/width:\s*3px/)
  })
})
