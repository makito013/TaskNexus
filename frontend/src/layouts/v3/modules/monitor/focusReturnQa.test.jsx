import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { useRef } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup, act, screen, fireEvent } from '@testing-library/react'
import TerminalFrame from '../chat/terminal/TerminalFrame.jsx'
import { rowWarningText } from '../automations/runReasons.js'
import { useFocusRescue, useFocusReturn } from './focusReturn.js'
import MobileMonitor from './MobileMonitor.jsx'
import TerminalPanel, { BUSY_RECHECK_MS } from './TerminalPanel.jsx'

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor(options) {
      this.options = { ...options }
      this.cols = 80
      this.rows = 24
      this.textarea = document.createElement('textarea')
      this.textarea.setAttribute('aria-label', 'xterm input')
    }
    focus() { this.textarea.focus() }
    loadAddon() {}
    open(element) { element.appendChild(this.textarea) }
    onData() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    write() {}
    dispose() { this.textarea.remove() }
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { dispose() {} } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function Box({ waiting }) {
  const ref = useRef(null)
  useFocusReturn(ref, { when: waiting })
  return <div ref={ref} tabIndex={-1} data-testid="box" />
}

describe('a focused node removed before the change that moves the focus', () => {
  // Chrome fires focusout (no relatedTarget) while it removes the node; jsdom does not, so the node blurs first and
  // leaves in the same task. The node is not React's, so it can be removed by hand.
  it('keeps the mark, so a later change still returns the focus', async () => {
    const { rerender } = render(<Box waiting />)
    const box = screen.getByTestId('box')
    const control = box.appendChild(document.createElement('button'))
    await act(async () => {
      control.focus()
      control.blur()
      control.remove()
    })
    rerender(<Box waiting={false} />)
    expect(document.activeElement).toBe(box)
  })
})

describe('TerminalFrame outside the monitor (chat, V2 parity)', () => {
  it('takes the focus when it mounts if autoFocus is not given', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', class { static OPEN = 1; send() {} close() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    render(<TerminalFrame sessionKey="s1" agentName="Claude" />)
    await act(async () => { await vi.advanceTimersByTimeAsync(100) })
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'xterm input' }))
  })
})

describe('parity of the short warning with the server', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const errorsPy = readFileSync(path.resolve(here, '../../../../../../backend/app/automation/errors.py'), 'utf8')
  const promoting = [...errorsPy.match(/PROMOTING_WARNING_CODES = frozenset\(\{([^}]*)\}/)[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1])

  it('has its own text for every code that turns a run into "com avisos"', () => {
    expect(promoting.length).toBeGreaterThan(0)
    for (const code of promoting) expect(rowWarningText(code).short).not.toBe('com avisos')
  })
})

function Controls({ waiting }) {
  const ref = useRef(null)
  useFocusReturn(ref, { when: waiting })
  return (
    <>
      <div ref={ref} tabIndex={-1}>
        {waiting ? <button type="button">Retry</button> : null}
        <button type="button">Stays</button>
      </div>
      <button type="button">Outside</button>
    </>
  )
}

describe('a focus that is not lost, or that already left', () => {
  const button = (name) => screen.getByRole('button', { name })

  it('stays on a control of the container that survives the change', () => {
    const { rerender } = render(<Controls waiting />)
    act(() => button('Stays').focus())
    rerender(<Controls waiting={false} />)
    expect(document.activeElement).toBe(button('Stays'))
  })

  it('is not pulled back after the person left the container and then blurred', async () => {
    const { rerender } = render(<Controls waiting />)
    act(() => button('Retry').focus())
    act(() => button('Outside').focus())
    await act(async () => button('Outside').blur())
    rerender(<Controls waiting={false} />)
    expect(document.activeElement).toBe(document.body)
  })
})

function Queue({ pinned }) {
  const listRef = useRef(null)
  const titleRef = useRef(null)
  useFocusRescue(listRef, titleRef, [pinned])
  return (
    <section ref={listRef}>
      <h2 ref={titleRef} tabIndex={-1}>Queue</h2>
      <div data-focus-unit="">{pinned ? null : <button type="button">Pin</button>}</div>
    </section>
  )
}

describe('a control that leaves a row which stays in the list', () => {
  it('does not send the focus to the queue title', () => {
    const { rerender } = render(<Queue pinned={false} />)
    act(() => screen.getByRole('button', { name: 'Pin' }).focus())
    rerender(<Queue pinned />)
    expect(document.activeElement).toBe(document.body)
  })
})

describe('the focus of a terminal the person opened again', () => {
  const row = { kind: 'run', id: 'w', title: 'Deploy', status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: 'w', attempt_id: 'a1' } }

  // Regression (QA F4.3, bug 1): the automatic recheck of a first "busy" remounts the terminal, and the request of the
  // person has to cross that remount.
  it('survives the automatic recheck of a first "busy" after "Tentar de novo"', async () => {
    vi.useFakeTimers()
    const sockets = []
    vi.stubGlobal('WebSocket', class { static OPEN = 1; constructor() { sockets.push(this) } send() {} close() {} })
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
    render(<TerminalPanel panelId="p" row={row} title="Deploy" caption="" attemptId="a1" />)
    const advance = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    await advance(100)
    await act(async () => { sockets.at(-1).onclose({ code: 1000 }) })
    const reopen = screen.getByRole('button', { name: 'Tentar de novo' })
    act(() => reopen.focus())
    fireEvent.click(reopen)
    await advance(100)
    const before = sockets.length
    await act(async () => { await sockets.at(-1).onmessage({ data: JSON.stringify({ type: 'busy' }) }) })
    await advance(BUSY_RECHECK_MS + 100)
    // The recheck must really have happened, or the focus below would prove nothing.
    expect(sockets.length).toBe(before + 1)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'xterm input' }))
  })
})

describe('the accessible name of a row "com avisos" on the phone', () => {
  it('reads the chip and then the warning (CA24)', () => {
    const row = { kind: 'run', id: 'd', title: 'Rodar d', status: 'succeeded_with_warnings', warning: 'tools_denied', origin: 'automation', agent_kind: 'claude', panel: 'chat', refs: { run_id: 'd' }, started_at: 100, ended_at: 200 }
    render(<MobileMonitor status="ready" rows={[row]} onRetry={vi.fn()} onOpenChat={vi.fn()} onOpenProcess={vi.fn()} onSeeDenied={vi.fn()} />)
    expect(screen.getByRole('button', { name: /^Concluída com avisos\s*,\s*ações negadas/ })).toBeTruthy()
  })
})

describe('the styles of the focus destinations and of the short warning', () => {
  const css = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'Monitor.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((x) => x.trim()), body: m[2] }))

  it.each(['.v3-mon-row', '.v3-mon-panel__title', '#v3-mon-queue-title', '.v3-mon-phone-row'])('%s shows an outline on :focus-visible', (target) => {
    const rule = rules.find((r) => r.selectors.includes(`${target}:focus-visible`) && /outline:\s*2px solid/.test(r.body))
    expect(rule).toBeTruthy()
  })
})
