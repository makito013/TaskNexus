import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import GridTabs from './GridTabs.jsx'

afterEach(cleanup)

const LIMITS = { max_layouts: 3, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 }
const grid = (id, name, count = 0) => ({ id, name, panels: Array.from({ length: count }, (_, index) => ({ kind: 'chat', ref: { run_id: `${id}-${index}` } })) })
const THREE = [grid('a', 'Grade 1', 3), grid('b', 'Grade 2', 0), grid('c', 'Trabalho', 1)]

function mount(props = {}) {
  const onSelect = vi.fn()
  const onCreate = vi.fn()
  const view = render(<GridTabs status="ready" layouts={props.layouts ?? THREE} activeId={props.activeId ?? 'a'} limits={{ ...LIMITS, ...props.limits }} onSelect={onSelect} onCreate={onCreate} />)
  return { onSelect, onCreate, ...view }
}

describe('GridTabs', () => {
  it('is one tablist of the saved grids, each tab named with its place and its panels', () => {
    mount()
    const list = screen.getByRole('tablist', { name: 'Grades salvas' })
    expect(list).toBeTruthy()
    expect(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual([
      'Grade 1, 1 de 3, 3 painéis', 'Grade 2, 2 de 3, 0 painéis', 'Trabalho, 3 de 3, 1 painel',
    ])
    expect(screen.getByRole('tab', { name: /^Grade 1/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tab', { name: /^Grade 2/ }).getAttribute('aria-selected')).toBe('false')
  })

  it('only the open tab is in the tab order, and every tab points at the one tabpanel', () => {
    mount()
    expect(screen.getAllByRole('tab').map((tab) => tab.tabIndex)).toEqual([0, -1, -1])
    expect(new Set(screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-controls'))).size).toBe(1)
  })

  it('the arrows only move the focus, circular; Home and End go to the ends; nothing opens', () => {
    const { onSelect } = mount()
    const [first, second, third] = screen.getAllByRole('tab')
    first.focus()
    fireEvent.keyDown(first, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'End' })
    expect(document.activeElement).toBe(third)
    fireEvent.keyDown(third, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(third)
    fireEvent.keyDown(third, { key: 'Home' })
    expect(document.activeElement).toBe(first)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('activating a tab (Enter or Space is a click on a button) opens that grid', () => {
    const { onSelect } = mount()
    fireEvent.click(screen.getByRole('tab', { name: /^Trabalho/ }))
    expect(onSelect).toHaveBeenCalledWith('c')
  })

  it('"Nova grade" is outside the tablist and asks to create', () => {
    const { onCreate } = mount()
    const add = screen.getByRole('button', { name: 'Nova grade' })
    expect(screen.getByRole('tablist').contains(add)).toBe(false)
    fireEvent.click(add)
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('at the cap "Nova grade" is aria-disabled, still focusable, and says why', () => {
    mount({ limits: { max_layouts: 3 } })
    const add = screen.getByRole('button', { name: 'Nova grade' })
    expect(add.getAttribute('aria-disabled')).toBe('true')
    expect(add.disabled).toBe(false)
    expect(add.getAttribute('aria-describedby')).toBeTruthy()
    expect(document.getElementById(add.getAttribute('aria-describedby')).textContent).toBe('Limite de 3 grades. Exclua uma para criar outra.')
  })

  it('a name that looks like HTML is text: no element is made from it', () => {
    const { container } = mount({ layouts: [grid('a', '<img src=x onerror=1>', 1)] })
    expect(container.querySelector('img')).toBeNull()
    expect(screen.getByRole('tab').title).toBe('<img src=x onerror=1>')
    expect(screen.getByText('<img src=x onerror=1>')).toBeTruthy()
  })

  it('while loading shows skeletons, no tab and no "Nova grade"', () => {
    const { container } = render(<GridTabs status="loading" layouts={[]} activeId={null} limits={LIMITS} onSelect={() => {}} onCreate={() => {}} />)
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Nova grade' })).toBeNull()
  })
})
