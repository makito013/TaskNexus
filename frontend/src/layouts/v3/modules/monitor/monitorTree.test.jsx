import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import MonitorScreen, { DESKTOP_QUERY, PHONE_QUERY } from './MonitorScreen.jsx'
import { gridListOf, gridOf } from '../../../../test/monitorGridFixtures.js'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'

installDialogElementStub()

// ONE tree at every width (ADR-AUT-41) and the connection gate of the phone (C26.5), proven with the real TerminalPanel
// and LiveGrid: only the terminal itself (xterm + its socket) is a stand-in that counts every mount and every unmount.
// A mount is a connection opened; an unmount is a connection let go.
const frames = { mounts: [], unmounts: [] }
vi.mock('../chat/terminal/TerminalFrame.jsx', async () => {
  const { useEffect } = await import('react')
  return {
    default: function FakeFrame({ connection }) {
      useEffect(() => {
        frames.mounts.push(connection.label)
        return () => frames.unmounts.push(connection.label)
      }, [connection.label])
      return <div data-testid="terminal" />
    },
  }
})
vi.mock('./ChatPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`painel ${title}`} /> }))

let listeners = []
const matchesAt = (query, width) => (query === PHONE_QUERY && width <= 767) || (query === DESKTOP_QUERY && width >= 1280)
function viewport(width) {
  listeners = []
  vi.stubGlobal('matchMedia', (query) => ({
    matches: matchesAt(query, width),
    addEventListener(_type, handler) { listeners.push({ query, handler }) },
    removeEventListener() {},
  }))
}
function resizeTo(width) {
  act(() => {
    for (const { query, handler } of listeners) handler({ matches: matchesAt(query, width) })
  })
}

const ROWS = [
  { kind: 'run', id: 'r1', title: 'Deploy', status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: 'r1', attempt_id: 'a1' }, started_at: 10 },
  { kind: 'run', id: 'r2', title: 'Revisar', status: 'awaiting_permission', origin: 'automation', agent_kind: 'claude', panel: 'chat', refs: { run_id: 'r2', chat_session_key: 'k2' }, started_at: 5 },
]
const PINNED_TERMINAL = [{ kind: 'terminal', ref: { run_id: 'r1' } }]

beforeEach(() => {
  frames.mounts.length = 0
  frames.unmounts.length = 0
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
  vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: ROWS })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function mountAt(width, panels = PINNED_TERMINAL) {
  viewport(width)
  vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf(panels)))
  const view = render(<MonitorScreen source="automations" navigate={vi.fn()} />)
  // Both reads landed: the queue lists its rows and the grid shows its panels (maybe inside the hidden slot).
  await screen.findAllByText('Deploy')
  await waitFor(() => expect(view.container.querySelectorAll('#v3-mon-grid-slot article')).toHaveLength(panels.length))
  return view
}
const gridNode = (container) => container.querySelector('#v3-mon-grid-slot .v3-mon-grid')
const panelNode = (container) => container.querySelector('#v3-mon-grid-slot article')

describe('one tree at every width (CA17)', () => {
  it('crossing 767/768 keeps the grid node and its connected terminal', async () => {
    const { container } = await mountAt(1000)
    const grid = gridNode(container)
    const panel = panelNode(container)
    expect(frames.mounts).toHaveLength(1)
    resizeTo(390)
    // The grid was on screen: the phone opens on "Grade" with that terminal still connected (C144).
    expect(screen.getByRole('tab', { name: /^Grade/ }).getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('#v3-mon-grid-slot').hidden).toBe(false)
    expect(gridNode(container)).toBe(grid)
    expect(panelNode(container)).toBe(panel)
    resizeTo(1000)
    expect(gridNode(container)).toBe(grid)
    expect(frames.mounts).toHaveLength(1)
    expect(frames.unmounts).toHaveLength(0)
  })

  // Reviewer of F4.5 (C144): a terminal that never connected (queued, no attempt) before the live one in the grid must not
  // take its place when the grid falls to the phone.
  it('crossing 767/768 keeps the terminal that was really connected, even after a queued terminal in the grid', async () => {
    monitorApi.fetchActivity.mockResolvedValue({
      rows: [
        { kind: 'run', id: 'r0', title: 'Esperando', status: 'queued', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: 'r0' }, started_at: 12 },
        ...ROWS,
      ],
    })
    const { container } = await mountAt(1000, [{ kind: 'terminal', ref: { run_id: 'r0' } }, ...PINNED_TERMINAL])
    expect(frames.mounts).toEqual(['Deploy'])
    resizeTo(390)
    expect(screen.getByRole('tab', { name: /^Grade/ }).getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('#v3-mon-grid-slot').hidden).toBe(false)
    expect(frames.unmounts).toEqual([])
    expect(screen.queryAllByRole('button', { name: 'Tocar para conectar' })).toHaveLength(0)
    resizeTo(1000)
    expect(frames.mounts).toEqual(['Deploy'])
    expect(frames.unmounts).toEqual([])
  })

  it('crossing 1279/1280 keeps the grid node and its connected terminal', async () => {
    const { container } = await mountAt(1440)
    const grid = gridNode(container)
    resizeTo(1000)
    resizeTo(1440)
    resizeTo(1279)
    expect(gridNode(container)).toBe(grid)
    expect(frames.mounts).toHaveLength(1)
    expect(frames.unmounts).toHaveLength(0)
  })

  it('switching between "Fila" and "Grade" never remounts the grid', async () => {
    const { container } = await mountAt(390)
    const grid = gridNode(container)
    fireEvent.click(screen.getByRole('tab', { name: /^Grade/ }))
    expect(gridNode(container)).toBe(grid)
    fireEvent.click(screen.getByRole('tab', { name: 'Fila' }))
    fireEvent.click(screen.getByRole('tab', { name: /^Grade/ }))
    expect(gridNode(container)).toBe(grid)
  })
})

describe('the connection gate of the phone (C26.5)', () => {
  it('a hidden grid has no terminal connected; showing it connects nothing until a tap; hiding it lets go', async () => {
    const { container } = await mountAt(390)
    expect(container.querySelector('#v3-mon-grid-slot').hidden).toBe(true)
    expect(frames.mounts).toHaveLength(0)
    fireEvent.click(screen.getByRole('tab', { name: /^Grade/ }))
    expect(frames.mounts).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: 'Tocar para conectar' }))
    expect(frames.mounts).toHaveLength(1)
    fireEvent.click(screen.getByRole('tab', { name: 'Fila' }))
    expect(frames.unmounts).toHaveLength(1)
    expect(screen.getByText('Desconectado para poupar bateria e rede.', { selector: '#v3-mon-grid-slot *' })).toBeTruthy()
  })

  it('the open item of "Fila" connects its terminal, and lets go of it while "Grade" is shown', async () => {
    const { container } = await mountAt(390, [])
    fireEvent.click((await screen.findByText('Deploy')).closest('button'))
    expect(frames.mounts).toHaveLength(1)
    fireEvent.click(screen.getByRole('tab', { name: /^Grade/ }))
    expect(frames.unmounts).toHaveLength(1)
    expect(container.querySelector('#v3-mon-fold-body').hidden).toBe(true)
    // Back on "Fila" the item is still open and connects again (the person is looking at it).
    fireEvent.click(screen.getByRole('tab', { name: 'Fila' }))
    expect(frames.mounts).toHaveLength(2)
  })

  it('never more than one terminal connected on the phone grid', async () => {
    const twoTerminals = [{ kind: 'terminal', ref: { run_id: 'r1' } }, { kind: 'terminal', ref: { run_id: 'r3' } }]
    fetchWithAThirdTerminal()
    await mountAt(390, twoTerminals)
    fireEvent.click(screen.getByRole('tab', { name: /^Grade/ }))
    const [first, second] = screen.getAllByRole('button', { name: 'Tocar para conectar' })
    fireEvent.click(first)
    fireEvent.click(second)
    expect(frames.mounts).toHaveLength(2)
    expect(frames.unmounts).toHaveLength(1)
    expect(screen.getAllByTestId('terminal')).toHaveLength(1)
  })
})

function fetchWithAThirdTerminal() {
  monitorApi.fetchActivity.mockResolvedValue({
    rows: [
      ...ROWS,
      { kind: 'run', id: 'r3', title: 'Build', status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: 'r3', attempt_id: 'a3' }, started_at: 8 },
    ],
  })
}
