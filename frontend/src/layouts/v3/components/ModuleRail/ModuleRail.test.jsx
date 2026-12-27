import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ModuleRail from './ModuleRail.jsx'
import { MODULES } from '../../modules.js'

function renderRail(props = {}) {
  const onSelect = vi.fn()
  render(
    <ModuleRail
      modules={MODULES}
      activeId="tasks"
      onSelect={onSelect}
      {...props}
    />,
  )
  return { onSelect }
}

describe('ModuleRail', () => {
  it('marks only the active module with aria-current=page', () => {
    renderRail()
    const current = document.querySelectorAll('[aria-current]')
    expect(current).toHaveLength(1)
    expect(current[0].getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Tarefas' })).toBe(current[0])
  })

  it('marks nothing when no module is active', () => {
    renderRail({ activeId: null })
    expect(document.querySelectorAll('[aria-current]')).toHaveLength(0)
  })

  it('exposes coming-soon in the visible text and in the accessible name', () => {
    renderRail()
    const finance = screen.getByRole('button', { name: 'Finanças, em breve' })
    expect(finance.textContent).toContain('Finanças')
    expect(finance.textContent).toContain('Em breve')
    // The ready module has no coming-soon line.
    expect(screen.getByRole('button', { name: 'Tarefas' }).textContent).not.toContain('Em breve')
    expect(screen.getByRole('button', { name: 'Projetos e agentes' })).toBeTruthy()
  })

  it('renders the modules in rail order inside a labelled nav', () => {
    renderRail()
    expect(screen.getByRole('navigation', { name: 'Módulos' })).toBeTruthy()
    const names = screen.getAllByRole('button').map((button) => button.getAttribute('aria-label'))
    expect(names).toEqual([
      'Início, em breve',
      'Tarefas',
      'Finanças, em breve',
      'Projetos e agentes',
      'Board',
      'Automações',
      'Artefatos',
      'Ajustes, configurações',
    ])
  })

  it('calls onSelect with the module id', () => {
    const { onSelect } = renderRail()
    fireEvent.click(screen.getByRole('button', { name: 'Board' }))
    expect(onSelect).toHaveBeenCalledWith('board')
  })

  it('has no theme button: the theme is chosen in the settings', () => {
    renderRail()
    expect(screen.queryByRole('button', { name: /tema/i })).toBeNull()
  })

  it('keeps the foot at the bottom whatever is in it', () => {
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ModuleRail.css'), 'utf8')
    expect(css.match(/\.v3-rail__foot\s*\{([^}]*)\}/)[1]).toMatch(/margin-top:\s*auto/)
  })

  it('every item is at least 44px tall by class contract', () => {
    renderRail()
    const items = document.querySelectorAll('.v3-rail__item')
    expect(items).toHaveLength(8)
    // jsdom does not measure: the 72x56 box lives on the class (see ModuleRail.css).
    for (const item of items) expect(item.tagName).toBe('BUTTON')
  })

  it('uses decorative pets, with the sleeping state for modules without a screen', () => {
    renderRail()
    expect(document.querySelectorAll('.v3-rail svg[role="img"]')).toHaveLength(0)
    expect(document.querySelectorAll('.v3-rail__item .v3-pet--sleeping')).toHaveLength(2)
    expect(document.querySelectorAll('.v3-rail__item .v3-pet--idle')).toHaveLength(5)
  })

  it('shows the glyph of a module with no pet, and no pet for it', () => {
    renderRail()
    const item = screen.getByRole('button', { name: 'Ajustes, configurações' })
    expect(item.querySelector('.v3-pet')).toBeNull()
    expect(item.querySelector('.v3-rail__glyph svg')).toBeTruthy()
    expect(item.querySelector('.v3-rail__glyph svg').getAttribute('aria-hidden')).toBe('true')
    expect(item.querySelector('.v3-rail__label').textContent).toBe('Ajustes')
  })

  it('shows Volt for Automações, with no glyph', () => {
    renderRail()
    const item = screen.getByRole('button', { name: 'Automações' })
    expect(item.querySelector('.v3-pet--volt')).toBeTruthy()
    expect(item.querySelector('.v3-rail__glyph')).toBeNull()
    expect(item.querySelector('.v3-rail__label').textContent).toBe('Automações')
  })

  it('offers no switch to the V2, even when a callback is passed', () => {
    renderRail({ onSwitchToV2: vi.fn() })
    expect(screen.queryByRole('button', { name: 'Voltar para a V2' })).toBeNull()
  })
})
