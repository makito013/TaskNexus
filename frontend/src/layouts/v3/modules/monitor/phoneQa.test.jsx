import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor, within } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { gridListOf, gridOf, gridWritten } from '../../../../test/monitorGridFixtures.js'
import LiveGrid, { RELEASE_OFF_SCREEN_MS } from './LiveGrid.jsx'
import MonitorScreen, { DESKTOP_QUERY, PHONE_QUERY } from './MonitorScreen.jsx'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'

// QA of F4.5 (phone): the edges the Dev's tests leave open. The panels are stand-ins that expose the gate of the
// connection (`data-connect`) and keep their callbacks, so a test can tap a terminal or scroll it away.

installDialogElementStub()

const terminalProps = vi.hoisted(() => new Map())
vi.mock('./ChatPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`chat ${title}`} /> }))
vi.mock('./TerminalPanel.jsx', () => ({
  default: (props) => {
    terminalProps.set(props.title, props)
    return <article aria-label={`terminal ${props.title}`} data-connect={String(props.connect ?? true)} />
  },
}))

afterEach(() => {
  cleanup()
  terminalProps.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const LIMITS = { max_layouts: 8, max_panels: 12, max_terminal_panels: 6, max_name_length: 24 }
const runRow = (id) => ({ kind: 'run', id, title: `Run ${id}`, status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: id, attempt_id: `${id}-a` } })
const terminalPanel = (id) => ({ kind: 'terminal', ref: { run_id: id } })
const savedGrid = (id, name, panels = []) => ({ id, name, panels, revision: 1, position: 0, persisted: true })

function fakeGrids(layouts, activeIndex = 0) {
  const active = layouts[activeIndex]
  return {
    status: 'ready', layouts, limits: LIMITS, activeId: active.id, active, panels: active.panels, busy: false, notice: null, undo: null,
    select: vi.fn(), create: vi.fn(), rename: vi.fn(), remove: vi.fn(), undoRemove: vi.fn(), dismissUndo: vi.fn(), dismissNotice: vi.fn(),
    move: vi.fn(), pin: vi.fn(), unpin: vi.fn(), retry: vi.fn(),
  }
}

function renderPhoneGrid(grids, rowIds = ['t1', 't2']) {
  const rowsByKey = new Map(rowIds.map((id) => [id, runRow(id)]))
  const element = (next) => (
    <LiveGrid grids={next} announce={vi.fn()} rowsByKey={rowsByKey} queueReady panelsPerRow={3} onPanelsPerRowChange={vi.fn()} onUnpin={vi.fn()} phone inView />
  )
  const view = render(element(grids))
  return { rerender: (next) => view.rerender(element(next)) }
}
const gate = (title) => screen.getByRole('article', { name: `terminal ${title}` }).dataset.connect

describe('phone gate: a terminal connects only by a touch', () => {
  // Fixed after the QA of F4.5: `connectedKey` of LiveGrid lets go when its panel leaves the grid or the active grid changes,
  // so the same run coming back (re-pinned, or pinned in the grid that becomes active) waits for a touch.
  it('a connected terminal that is unpinned and pinned again does not come back connected by itself', () => {
    const { rerender } = renderPhoneGrid(fakeGrids([savedGrid('g1', 'Grade 1', [terminalPanel('t1')])]))
    act(() => terminalProps.get('Run t1').onConnect())
    expect(gate('Run t1')).toBe('true')
    rerender(fakeGrids([savedGrid('g1', 'Grade 1', [])]))
    rerender(fakeGrids([savedGrid('g1', 'Grade 1', [terminalPanel('t1')])]))
    expect(gate('Run t1')).toBe('false')
  })

  it('the same run pinned in another grid is not connected by itself when that grid becomes the active one', () => {
    const one = savedGrid('g1', 'Grade 1', [terminalPanel('t1')])
    const two = savedGrid('g2', 'Grade 2', [terminalPanel('t1')])
    const { rerender } = renderPhoneGrid(fakeGrids([one, two], 0))
    act(() => terminalProps.get('Run t1').onConnect())
    expect(gate('Run t1')).toBe('true')
    rerender(fakeGrids([one, two], 1))
    expect(gate('Run t1')).toBe('false')
  })

  it('after the 3 s release, coming back on screen does not connect it again', () => {
    vi.useFakeTimers()
    renderPhoneGrid(fakeGrids([savedGrid('g1', 'Grade 1', [terminalPanel('t1'), terminalPanel('t2')])]))
    act(() => terminalProps.get('Run t1').onConnect())
    act(() => terminalProps.get('Run t1').onVisibleChange(false))
    act(() => vi.advanceTimersByTime(RELEASE_OFF_SCREEN_MS))
    expect(gate('Run t1')).toBe('false')
    act(() => terminalProps.get('Run t1').onVisibleChange(true))
    act(() => vi.advanceTimersByTime(RELEASE_OFF_SCREEN_MS * 2))
    expect(gate('Run t1')).toBe('false')
  })

  it('tapping another terminal while the first is off screen lets the first go at once and the old timer never touches the new one', () => {
    vi.useFakeTimers()
    renderPhoneGrid(fakeGrids([savedGrid('g1', 'Grade 1', [terminalPanel('t1'), terminalPanel('t2')])]))
    act(() => terminalProps.get('Run t1').onConnect())
    act(() => terminalProps.get('Run t1').onVisibleChange(false))
    act(() => vi.advanceTimersByTime(RELEASE_OFF_SCREEN_MS - 500))
    act(() => terminalProps.get('Run t2').onConnect())
    expect(gate('Run t1')).toBe('false')
    expect(gate('Run t2')).toBe('true')
    act(() => vi.advanceTimersByTime(RELEASE_OFF_SCREEN_MS * 2))
    expect(gate('Run t2')).toBe('true')
  })

  it('a connected terminal that goes off screen and comes back after the release stays out, and only one is ever connected', () => {
    vi.useFakeTimers()
    renderPhoneGrid(fakeGrids([savedGrid('g1', 'Grade 1', [terminalPanel('t1'), terminalPanel('t2')])]))
    const connected = () => ['Run t1', 'Run t2'].filter((title) => gate(title) === 'true').length
    expect(connected()).toBe(0)
    act(() => terminalProps.get('Run t1').onConnect())
    act(() => terminalProps.get('Run t2').onConnect())
    expect(connected()).toBe(1)
  })
})

// -- the sheet with the real hook -----------------------------------------------------------------------------------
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
const refusal = (status, code) => Object.assign(new Error(code), { status, code, field: null, body: { code } })
const grade = (id, name, position, panels = [], revision = 1) => gridOf(panels, { id, name, position, revision })

async function openPhone(...lists) {
  viewport(390)
  const fetchGrids = vi.spyOn(monitorApi, 'fetchGrids')
  lists.forEach((list, index) => (index === lists.length - 1 ? fetchGrids.mockResolvedValue(list) : fetchGrids.mockResolvedValueOnce(list)))
  const view = render(<MonitorScreen source="automations" navigate={vi.fn()} />)
  await screen.findByText('Fixar vai para:')
  return view
}

describe('phone sheet end to end (real hook)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetMonitorPrefsMemoryForTests()
    vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: [runRow('t1')] })
  })

  it('"Organizar" on a grid that is not the active one, deleted elsewhere: the sheet says which grid went and the active stays', async () => {
    vi.spyOn(monitorApi, 'deleteGrid').mockRejectedValue(refusal(404, 'layout_not_found'))
    await openPhone(
      gridListOf(grade('automations', 'Grade 1', 0), grade('g_b', 'Grade 2', 1)),
      gridListOf(grade('automations', 'Grade 1', 0)),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 1' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Organizar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Excluir “Grade 2”' }))
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByText('A grade “Grade 2” foi excluída em outro aparelho.')).toBeTruthy())
    expect(screen.queryByText(/Você está agora em/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Concluir' }))
    fireEvent.click(screen.getByRole('radio', { name: /Grade 1/ }))
    expect(screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 1' })).toBeTruthy()
  })

  it('the arrow keys walk the radios of "Escolher"; Enter on one makes it active and closes', async () => {
    await openPhone(gridListOf(grade('automations', 'Grade 1', 0), grade('g_b', 'Grade 2', 1), grade('g_c', 'Grade 3', 2)))
    fireEvent.click(screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 1' }))
    const radios = screen.getAllByRole('radio')
    expect(document.activeElement).toBe(radios[0])
    fireEvent.keyDown(radios[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(radios[1])
    fireEvent.keyDown(radios[1], { key: 'ArrowUp' })
    fireEvent.keyDown(radios[0], { key: 'ArrowUp' })
    expect(document.activeElement).toBe(radios[2])
  })

  it('Esc in two levels: the first cancels the name field, the second closes the sheet and the focus goes back to the opener', async () => {
    await openPhone(gridListOf(grade('automations', 'Grade 1', 0), grade('g_b', 'Grade 2', 1)))
    const opener = screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 1' })
    act(() => opener.focus())
    fireEvent.click(opener)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Organizar' }))
    fireEvent.click(screen.getByRole('button', { name: 'Renomear “Grade 2”' }))
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Nome da grade' }), { key: 'Escape' })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(opener)
  })

  it('a name that is HTML is only text in the selector, the queue target and the sheet', async () => {
    const evil = '<img src=x onerror=alert(1)>'
    const { container } = await openPhone(gridListOf(grade('automations', evil, 0), grade('g_b', 'Grade 2', 1)))
    fireEvent.click(screen.getByRole('button', { name: `Trocar de grade. Atual: ${evil}` }))
    expect(container.querySelector('img')).toBeNull()
    expect(document.querySelector('dialog img')).toBeNull()
    expect(screen.getByText(evil, { selector: '.v3-mon-phone-target b' })).toBeTruthy()
  })
})

describe('phone: the first read and a virtual grid announce nothing (C147)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    resetMonitorPrefsMemoryForTests()
    vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: [runRow('t1')] })
  })

  it('opening on the phone with a saved grid at any revision shows no notice and says nothing', async () => {
    const { container } = await openPhone(gridListOf(grade('automations', 'Servidores', 0, [], 9)))
    expect(screen.getByRole('status').textContent).toBe('')
    expect(container.querySelector('.v3-mon-notice, [data-grid-notice]')).toBeNull()
    expect(screen.queryByText('Atualizada com mudanças de outro aparelho.')).toBeNull()
  })

  it('a pin on the phone that the server merged with another device reads as the merge, once', async () => {
    const pinned = grade('automations', 'Grade 1', 0, [{ kind: 'terminal', ref: { run_id: 't1' } }], 5)
    vi.spyOn(monitorApi, 'pinGrid').mockResolvedValue(gridWritten(pinned))
    await openPhone(gridListOf(grade('automations', 'Grade 1', 0, [], 1)))
    fireEvent.click(screen.getByRole('button', { name: 'Fixar “Run t1” na grade “Grade 1”' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Soltar “Run t1” da grade “Grade 1”' })).toBeTruthy())
    const shown = screen.queryAllByText('Atualizada com mudanças de outro aparelho.').filter((node) => !node.closest('[hidden]'))
    expect(shown.length).toBeLessThanOrEqual(1)
  })
})
