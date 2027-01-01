import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { installDialogElementStub, resetDialogElementStubState } from '../../../../test/dialogElementStub.js'
import PermissionModeControl from './PermissionModeControl.jsx'
import { PERMISSION_MODES } from './chatLabels.js'

installDialogElementStub()

afterEach(() => {
  cleanup()
  resetDialogElementStubState()
  vi.useRealTimers()
})

function setup(props = {}) {
  const onSelect = vi.fn()
  const view = render(<PermissionModeControl mode="default" onSelect={onSelect} {...props} />)
  const rerender = (next) => view.rerender(<PermissionModeControl mode="default" onSelect={onSelect} {...props} {...next} />)
  return { ...view, onSelect, rerender }
}

const button = () => screen.getByRole('button', { name: /^Modo de permissão:/ })

describe('PermissionModeControl button', () => {
  it('names the mode and the action, and the name contains the visible label', () => {
    setup({ mode: 'acceptEdits' })
    expect(button().getAttribute('aria-label')).toBe('Modo de permissão: Aceita edições. Alterar')
    expect(button().textContent).toContain('Aceita edições')
    expect(button().getAttribute('aria-haspopup')).toBe('menu')
    expect(button().getAttribute('aria-expanded')).toBe('false')
  })

  it.each([
    ['default', 'Pergunta antes de editar arquivos e de rodar comandos.'],
    ['acceptEdits', 'Edições de arquivo passam sem perguntar. Comandos de shell continuam pedindo.'],
    ['plan', 'Só planeja. Nada é editado nem executado até você aprovar o plano.'],
    ['fullAccess', 'Comandos, edições em qualquer pasta e ferramentas rodam direto, inclusive em .claude e .git. Com mais de um navegador, a escolha ainda pede aprovação.'],
  ])('carries the supporting sentence of %s as its title', (mode, text) => {
    setup({ mode })
    expect(button().getAttribute('title')).toBe(text)
  })

  it('falls back to the default label for a mode it does not know', () => {
    setup({ mode: 'something-else' })
    expect(button().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
  })
})

describe('PermissionModeControl menu', () => {
  it('opens with a click and lists the four modes as menuitemradio, the current one checked', () => {
    setup({ mode: 'plan' })
    fireEvent.click(button())

    const menu = screen.getByRole('menu', { name: 'Modo de permissão' })
    const items = within(menu).getAllByRole('menuitemradio')
    expect(items.map((item) => item.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true', 'false'])
    expect(items.map((item) => within(item).getByText(/Pede aprovação|Aceita edições|Modo plano|Liberar tudo/).textContent)).toEqual([
      'Pede aprovação', 'Aceita edições', 'Modo plano', 'Liberar tudo',
    ])
    expect(within(items[2]).getByText('Atual')).toBeTruthy()
    expect(button().getAttribute('aria-expanded')).toBe('true')
  })

  it('opens with ArrowDown and puts the focus on the checked item', () => {
    setup({ mode: 'acceptEdits' })
    button().focus()
    fireEvent.keyDown(button(), { key: 'ArrowDown' })

    expect(document.activeElement).toBe(screen.getByRole('menuitemradio', { name: /Aceita edições/ }))
  })

  it('walks with the arrows around the ends, and Home and End jump', () => {
    setup()
    fireEvent.click(button())
    const [first, second, , last] = screen.getAllByRole('menuitemradio')
    expect(document.activeElement).toBe(first)

    fireEvent.keyDown(first, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(second)
    fireEvent.keyDown(second, { key: 'End' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(first, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(last, { key: 'Home' })
    expect(document.activeElement).toBe(first)
  })

  it('Esc closes the menu, gives the focus back to the button and never reaches the "Esc interrupts" of the panel', () => {
    const panelKey = vi.fn()
    render(
      <div onKeyDown={panelKey}>
        <PermissionModeControl mode="default" onSelect={() => {}} />
      </div>,
    )
    fireEvent.click(button())
    fireEvent.keyDown(screen.getAllByRole('menuitemradio')[0], { key: 'Escape' })

    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(button())
    expect(panelKey).not.toHaveBeenCalled()
  })

  it('Tab closes it', () => {
    setup()
    fireEvent.click(button())
    fireEvent.keyDown(screen.getAllByRole('menuitemradio')[0], { key: 'Tab' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('a press outside closes it', () => {
    setup()
    fireEvent.click(button())
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('choosing another mode closes the menu and asks for it, and never shows it before the server says so', () => {
    const { onSelect } = setup()
    fireEvent.click(button())
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Aceita edições/ }))

    expect(onSelect).toHaveBeenCalledWith('acceptEdits')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(button().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
  })

  it('choosing the current mode asks nothing and keeps the focus on the button', () => {
    const { onSelect } = setup({ mode: 'plan' })
    fireEvent.click(button())
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Modo plano/ }))

    expect(onSelect).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(button())
  })

  it('has no "Aceita edições" item when the list does not offer it', () => {
    setup({ modes: PERMISSION_MODES.filter((item) => item.value !== 'acceptEdits') })
    fireEvent.click(button())

    expect(screen.queryByRole('menuitemradio', { name: /Aceita edições/ })).toBeNull()
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(3)
  })

  it('still shows the label of a mode the list does not offer when the server is in it', () => {
    setup({ mode: 'acceptEdits', modes: PERMISSION_MODES.filter((item) => item.value !== 'acceptEdits') })
    fireEvent.click(button())

    expect(button().getAttribute('aria-label')).toBe('Modo de permissão: Aceita edições. Alterar')
    expect(screen.getAllByRole('menuitemradio').every((item) => item.getAttribute('aria-checked') === 'false')).toBe(true)
  })

  it('says in the menu when the shell, .claude, .git and .mcp.json ask, what still asks in "Liberar tudo", and that a pending request is not decided', () => {
    setup({ pendingCount: 1 })
    fireEvent.click(button())
    const menu = screen.getByRole('menu')

    expect(within(menu).getByText('No modo Aceita edições, todo comando de shell (Bash e PowerShell) pede aprovação. No modo padrão vale a regra do seu perfil.')).toBeTruthy()
    expect(within(menu).getByText('Alterações em .claude, .git e .mcp.json também pedem aprovação, em todo modo menos Liberar tudo.')).toBeTruthy()
    expect(within(menu).getByText('Em Liberar tudo, comandos, edições e essas pastas não pedem aprovação. Com mais de um navegador, a escolha ainda pede.')).toBeTruthy()
    expect(within(menu).getByText('Há um pedido aguardando. Trocar o modo não decide o pedido.')).toBeTruthy()
  })

  it('does not mention a pending request when none is waiting', () => {
    setup({ pendingCount: 0 })
    fireEvent.click(button())
    expect(screen.queryByText(/Há um pedido aguardando/)).toBeNull()
  })
})

describe('PermissionModeControl states', () => {
  it('while a change is in flight it keeps the old label, is busy, announces it and does not open', () => {
    setup({ mode: 'default', busy: true })

    expect(button().getAttribute('aria-busy')).toBe('true')
    expect(button().getAttribute('aria-disabled')).toBe('true')
    expect(button().getAttribute('aria-label')).toBe('Modo de permissão: Pede aprovação. Alterar')
    expect(screen.getByRole('status').textContent).toBe('Trocando o modo de permissão…')
    fireEvent.click(button())
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.keyDown(button(), { key: 'ArrowDown' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('announces the confirmed mode when the server moves it', () => {
    const { rerender } = setup({ mode: 'default' })
    expect(screen.getByRole('status').textContent).toBe('')

    rerender({ mode: 'acceptEdits' })

    expect(screen.getByRole('status').textContent).toBe('Modo: Aceita edições.')
    expect(button().getAttribute('aria-label')).toBe('Modo de permissão: Aceita edições. Alterar')
  })

  it('marks the change for a moment (the sweep) and then lets go of the mark', () => {
    vi.useFakeTimers()
    const { rerender } = setup({ mode: 'default' })

    rerender({ mode: 'plan' })
    expect(button().className).toContain('v3-chat-mode--changed')
    act(() => { vi.advanceTimersByTime(500) })
    expect(button().className).not.toContain('v3-chat-mode--changed')
  })

  it('a disabled chat does not open the menu', () => {
    setup({ disabled: true })
    fireEvent.click(button())

    expect(screen.queryByRole('menu')).toBeNull()
    expect(button().getAttribute('aria-disabled')).toBe('true')
  })

  it('forwards its ref to the button, so the screen can return the focus after a refusal', () => {
    const ref = { current: null }
    render(<PermissionModeControl ref={ref} mode="default" onSelect={() => {}} />)
    expect(ref.current).toBe(button())
  })
})

describe('PermissionModeControl on a phone', () => {
  it('opens the choice as a sheet of radios instead of a popover', () => {
    const { onSelect } = setup({ phone: true })
    expect(button().getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(button())

    expect(screen.queryByRole('menu')).toBeNull()
    const group = screen.getByRole('radiogroup')
    expect(within(group).getAllByRole('radio')).toHaveLength(4)
    fireEvent.click(within(group).getByRole('radio', { name: /Modo plano/ }))
    expect(onSelect).toHaveBeenCalledWith('plan')
  })
})

describe('PermissionModeControl: "Liberar tudo"', () => {
  it('is offered last, with its risk said in the menu, and choosing it asks for fullAccess', () => {
    const { onSelect } = setup({ mode: 'acceptEdits' })
    fireEvent.click(button())
    const item = screen.getByRole('menuitemradio', { name: /Liberar tudo/ })

    expect(within(item).getByText('Roda comandos, edições e ferramentas sem pedir — inclusive em .claude e .git.')).toBeTruthy()
    fireEvent.click(item)
    expect(onSelect).toHaveBeenCalledWith('fullAccess')
  })

  it('the button says it by its label, its own class (the alert tone) and an icon of its own', () => {
    setup({ mode: 'fullAccess' })
    const icons = (mode) => {
      cleanup()
      setup({ mode })
      return button().querySelector('.v3-chat-mode__face svg, .v3-chat-mode__face .v3-chat-mode__disc').outerHTML
    }

    expect(button().getAttribute('aria-label')).toBe('Modo de permissão: Liberar tudo. Alterar')
    expect(button().className).toContain('v3-chat-mode--fullAccess')
    expect(button().querySelector('.v3-chat-mode__label').textContent).toBe('Liberar tudo')
    const fullAccessIcon = icons('fullAccess')
    expect(['default', 'acceptEdits', 'plan'].map(icons)).not.toContain(fullAccessIcon)
  })
})
