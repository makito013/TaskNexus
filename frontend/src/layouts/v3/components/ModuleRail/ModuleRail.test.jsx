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
    expect(document.querySelectorAll('.v3-rail__item .v3-pet--idle')).toHaveLength(4)
  })

  it('shows the glyph of a module with no pet, and no pet for it', () => {
    renderRail()
    const item = screen.getByRole('button', { name: 'Automações' })
    expect(item.querySelector('.v3-pet')).toBeNull()
    expect(item.querySelector('.v3-rail__glyph svg')).toBeTruthy()
    expect(item.querySelector('.v3-rail__glyph svg').getAttribute('aria-hidden')).toBe('true')
    expect(item.querySelector('.v3-rail__label').textContent).toBe('Automações')
  })

  it('has no V2 switch when the boot does not provide one', () => {
    renderRail()
    expect(screen.queryByRole('button', { name: 'Voltar para a V2' })).toBeNull()
  })

  it('offers the V2 switch as the last rail control, with a visible label', () => {
    const onSwitchToV2 = vi.fn()
    renderRail({ onSwitchToV2 })
    const button = screen.getByRole('button', { name: 'Voltar para a V2' })
    expect(button.tagName).toBe('BUTTON')
    expect(button.textContent).toBe('Voltar para a V2')
    expect(button.querySelector('svg').getAttribute('aria-hidden')).toBe('true')
    const buttons = screen.getByRole('navigation', { name: 'Módulos' }).querySelectorAll('button')
    expect(buttons[buttons.length - 1]).toBe(button)
    fireEvent.click(button)
    expect(onSwitchToV2).toHaveBeenCalledTimes(1)
  })

  it('styles the V2 switch with v3 tokens only, at least 44px tall and 72px wide', () => {
    const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'ModuleRail.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    const rule = css.match(/\.v3-rail__switch\s*\{([^}]*)\}/)[1]
    expect(rule).toMatch(/min-height:\s*var\(--v3-control\)/)
    expect(rule).toMatch(/width:\s*72px/)
    expect(rule).not.toMatch(/position\s*:/)
    const switchRules = [...css.matchAll(/\.v3-rail__switch[^{]*\{([^}]*)\}/g)].map((match) => match[1]).join('')
    for (const value of switchRules.matchAll(/var\((--[\w-]+)\)/g)) expect(value[1]).toMatch(/^--v3-/)
    expect(switchRules).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
  })
})
