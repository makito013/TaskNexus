// The transitional "Ir para a V3" switch of the V2: the button itself and where it
// is mounted (sidebar footer, expanded and collapsed, and the mobile menu footer).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SwitchToV3Button } from './SwitchToV3Button.jsx';
import { SidebarV2 } from './SidebarV2.jsx';
import { MobileMenuScreen } from './MobileMenuScreen.jsx';

afterEach(() => cleanup());

const NAV_ITEMS = [{ id: 'chat', label: 'Chat', icon: '💬' }];
const APPEARANCE = { layout_version: 'v2', theme_mode: 'light' };

function sidebarProps(overrides = {}) {
  return {
    collapsed: false,
    onToggleCollapsed: vi.fn(),
    clientes: [],
    navItems: NAV_ITEMS,
    activeScreen: 'chat',
    onSelectScreen: vi.fn(),
    onSelectCliente: vi.fn(),
    initialAppearance: APPEARANCE,
    ...overrides,
  };
}

describe('SwitchToV3Button', () => {
  it('is a native button named "Ir para a V3" that calls onSwitch', () => {
    const onSwitch = vi.fn();
    render(<SwitchToV3Button onSwitch={onSwitch} />);
    const button = screen.getByRole('button', { name: 'Ir para a V3' });
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.textContent).toContain('Ir para a V3');
    fireEvent.click(button);
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });

  it('keeps the same accessible name in the compact variant', () => {
    render(<SwitchToV3Button onSwitch={vi.fn()} compact />);
    const button = screen.getByRole('button', { name: 'Ir para a V3' });
    expect(button.textContent).toBe('V3');
  });

  it('uses only V2 tokens and never positions itself', () => {
    const source = readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), 'SwitchToV3Button.jsx'),
      'utf8',
    );
    expect(source).not.toMatch(/position\s*:/);
    expect(source).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|oklch\(/i);
    expect(source).not.toMatch(/sessionStorage|localStorage/);
  });
});

describe('SidebarV2 footer', () => {
  it('shows the full switch under the appearance controls when expanded', () => {
    const onSwitchToV3 = vi.fn();
    render(<SidebarV2 {...sidebarProps({ onSwitchToV3 })} />);
    const button = screen.getByRole('button', { name: 'Ir para a V3' });
    expect(button.textContent).toContain('Ir para a V3');
    expect(screen.getByText('Aparência')).toBeTruthy();
    fireEvent.click(button);
    expect(onSwitchToV3).toHaveBeenCalledTimes(1);
  });

  it('keeps a compact switch when collapsed, without the appearance controls', () => {
    render(<SidebarV2 {...sidebarProps({ collapsed: true, onSwitchToV3: vi.fn() })} />);
    expect(screen.getByRole('button', { name: 'Ir para a V3' }).textContent).toBe('V3');
    expect(screen.queryByText('Aparência')).toBeNull();
  });

  it('renders no switch when the boot provides none', () => {
    render(<SidebarV2 {...sidebarProps()} />);
    expect(screen.queryByRole('button', { name: 'Ir para a V3' })).toBeNull();
    cleanup();
    render(<SidebarV2 {...sidebarProps({ collapsed: true })} />);
    expect(screen.queryByRole('button', { name: 'Ir para a V3' })).toBeNull();
  });
});

describe('MobileMenuScreen footer', () => {
  it('shows the switch next to the appearance controls', () => {
    const onSwitchToV3 = vi.fn();
    render(
      <MobileMenuScreen
        navItems={NAV_ITEMS}
        activeScreen="chat"
        onSelectScreen={vi.fn()}
        clientes={[]}
        onSelectCliente={vi.fn()}
        initialAppearance={APPEARANCE}
        onSwitchToV3={onSwitchToV3}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ir para a V3' }));
    expect(onSwitchToV3).toHaveBeenCalledTimes(1);
  });

  it('renders no switch when the boot provides none', () => {
    render(
      <MobileMenuScreen
        navItems={NAV_ITEMS}
        activeScreen="chat"
        onSelectScreen={vi.fn()}
        clientes={[]}
        onSelectCliente={vi.fn()}
        initialAppearance={APPEARANCE}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Ir para a V3' })).toBeNull();
  });
});
