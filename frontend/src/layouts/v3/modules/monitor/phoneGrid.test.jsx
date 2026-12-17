import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { render, screen, fireEvent, cleanup, act, waitFor, within } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { gridListOf, gridOf, gridWritten } from '../../../../test/monitorGridFixtures.js'
import MonitorScreen, { DESKTOP_QUERY, PHONE_QUERY } from './MonitorScreen.jsx'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'

// The phone of F4.5: the two views "Fila" / "Grade" over one tree, the grid in one column with its selector and sheet,
// "Fixar na grade" from the queue, and the other-device notice on the phone. The real hook and components, monitorApi
// spied (never a real fetch); the panels are stand-ins (their gate is proven in monitorTree.test.jsx).

installDialogElementStub()

vi.mock('./ChatPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`painel ${title}`} /> }))
vi.mock('./TerminalPanel.jsx', () => ({ default: ({ title }) => <article aria-label={`painel ${title}`} /> }))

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

const chatRow = (id, title) => ({ kind: 'run', id, title, status: 'running', origin: 'automation', agent_kind: 'claude', panel: 'chat', refs: { run_id: id, chat_session_key: `k${id}` }, started_at: 5 })
const termRow = (id, title) => ({ kind: 'run', id, title, status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: id, attempt_id: `a${id}` }, started_at: 10 })
const ROWS = [termRow('r1', 'Deploy'), chatRow('r2', 'Revisar')]
const refusal = (status, code) => Object.assign(new Error(code), { status, code, field: null, body: { code } })
const grade = (id, name, position, panels = [], revision = 1) => gridOf(panels, { id, name, position, revision })

beforeEach(() => {
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
  vi.spyOn(monitorApi, 'fetchActivity').mockResolvedValue({ rows: ROWS })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function openPhone(...lists) {
  viewport(390)
  const fetchGrids = vi.spyOn(monitorApi, 'fetchGrids')
  const all = lists.length ? lists : [gridListOf(grade('automations', 'Grade 1', 0))]
  all.forEach((list, index) => (index === all.length - 1 ? fetchGrids.mockResolvedValue(list) : fetchGrids.mockResolvedValueOnce(list)))
  const view = render(<MonitorScreen source="automations" navigate={vi.fn()} />)
  await screen.findByText('Fixar vai para:')
  return view
}
const viewTab = (name) => within(screen.getByRole('tablist', { name: 'Visão do monitor' })).getByRole('tab', { name })
const gridSlot = (container) => container.querySelector('#v3-mon-grid-slot')
const queueSlot = (container) => container.querySelector('#v3-mon-fold-body')

describe('phone: the "Fila" / "Grade" switch', () => {
  it('starts on "Fila"; the arrows switch the view at once (automatic activation)', async () => {
    const { container } = await openPhone()
    const queueTab = viewTab('Fila')
    expect(queueTab.getAttribute('aria-selected')).toBe('true')
    expect(queueTab.getAttribute('aria-controls')).toBe('v3-mon-fold-body')
    expect(gridSlot(container).hidden).toBe(true)
    act(() => queueTab.focus())
    fireEvent.keyDown(queueTab, { key: 'ArrowRight' })
    const gridTab = viewTab('Grade, 0 painéis')
    expect(gridTab.getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement).toBe(gridTab)
    expect(gridSlot(container).hidden).toBe(false)
    expect(queueSlot(container).hidden).toBe(true)
    fireEvent.keyDown(gridTab, { key: 'Home' })
    expect(viewTab('Fila').getAttribute('aria-selected')).toBe('true')
  })

  it('"Grade": one column, no "Painéis por linha", and a selector that opens the sheet', async () => {
    await openPhone(gridListOf(grade('automations', 'Grade 1', 0, [{ kind: 'chat', ref: { run_id: 'r2' } }])))
    fireEvent.click(viewTab(/^Grade/))
    expect(document.querySelector('#v3-mon-grid-slot [data-columns]').dataset.columns).toBe('1')
    expect(screen.queryByRole('radiogroup', { name: /Painéis por linha/ })).toBeNull()
    const selector = screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 1, 1 painel' })
    expect(selector.classList.contains('v3-mon-gselect')).toBe(true)
    expect(selector.getAttribute('aria-haspopup')).toBe('dialog')
    act(() => selector.focus())
    fireEvent.click(selector)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Grades' })).toBeTruthy()
    fireEvent.click(screen.getByRole('radio', { name: /Grade 1/ }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(selector)
  })

  it('an empty grid sends to the queue, with the focus on the queue title', async () => {
    await openPhone()
    fireEvent.click(viewTab(/^Grade/))
    expect(screen.getByText('Nenhum painel nesta grade.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ir para a fila' }))
    expect(viewTab('Fila').getAttribute('aria-selected')).toBe('true')
    expect(document.activeElement?.id).toBe('v3-mon-queue-title')
  })

  it('the "Grade" view survives a turn of the phone across 767/768', async () => {
    const { container } = await openPhone()
    fireEvent.click(viewTab(/^Grade/))
    resizeTo(800)
    expect(screen.queryByRole('tablist', { name: 'Visão do monitor' })).toBeNull()
    expect(gridSlot(container).hidden).toBe(false)
    resizeTo(390)
    expect(viewTab(/^Grade/).getAttribute('aria-selected')).toBe('true')
    expect(gridSlot(container).hidden).toBe(false)
  })
})

describe('phone: the sheet of grids', () => {
  it('"Trocar" in the queue opens it; choosing another grid makes it the one "Fixar" goes to', async () => {
    const pin = vi.spyOn(monitorApi, 'pinGrid')
    await openPhone(gridListOf(grade('automations', 'Grade 1', 0), grade('g_b', 'Grade 2', 1)))
    const change = screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 1' })
    expect(change.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(change)
    fireEvent.click(screen.getByRole('radio', { name: /Grade 2/ }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 2' })).toBeTruthy()
    expect(pin).not.toHaveBeenCalled()
  })

  it('closes when the device stops being a phone, the focus on the tab of the active grid (C145)', async () => {
    await openPhone(gridListOf(grade('automations', 'Grade 1', 0), grade('g_b', 'Grade 2', 1)))
    fireEvent.click(screen.getByRole('button', { name: 'Trocar de grade. Atual: Grade 1' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    resizeTo(1000)
    expect(screen.queryByRole('dialog')).toBeNull()
    const active = within(screen.getByRole('tablist', { name: 'Grades salvas' })).getByRole('tab', { selected: true })
    expect(document.activeElement).toBe(active)
  })
})

describe('phone: "Fixar na grade" from the queue', () => {
  it('Fixar ⇄ Soltar is the same button: its words change and the focus stays on it', async () => {
    const pinned = grade('automations', 'Grade 1', 0, [{ kind: 'chat', ref: { run_id: 'r2' } }], 2)
    vi.spyOn(monitorApi, 'pinGrid').mockResolvedValue(gridWritten(pinned))
    vi.spyOn(monitorApi, 'unpinGrid').mockResolvedValue(gridWritten(grade('automations', 'Grade 1', 0, [], 3)))
    await openPhone()
    const button = screen.getByRole('button', { name: 'Fixar “Revisar” na grade “Grade 1”' })
    act(() => button.focus())
    fireEvent.click(button)
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe('Soltar “Revisar” da grade “Grade 1”'))
    expect(button.textContent).toBe('Soltar')
    expect(document.activeElement).toBe(button)
    expect(viewTab('Grade, 1 painel')).toBeTruthy()
    fireEvent.click(button)
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe('Fixar “Revisar” na grade “Grade 1”'))
    expect(document.activeElement).toBe(button)
  })

  it('a 7th terminal is refused in an alert; "Abrir a grade" shows the grid with the focus on its title', async () => {
    const six = Array.from({ length: 6 }, (_, i) => ({ kind: 'terminal', ref: { run_id: `t${i}` } }))
    const pin = vi.spyOn(monitorApi, 'pinGrid')
    const { container } = await openPhone(gridListOf(grade('automations', 'Grade 1', 0, six)))
    fireEvent.click(screen.getByRole('button', { name: 'Fixar “Deploy” na grade “Grade 1”' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('A grade “Grade 1” já tem 6 terminais. Solte algum antes de fixar outro.')
    expect(pin).not.toHaveBeenCalled()
    fireEvent.click(within(alert).getByRole('button', { name: 'Abrir a grade' }))
    expect(gridSlot(container).hidden).toBe(false)
    expect(document.activeElement?.id).toBe('v3-mon-grid-title')
  })

  it('the other-device notice shows in the phone queue too', async () => {
    vi.spyOn(monitorApi, 'pinGrid').mockRejectedValue(refusal(404, 'layout_not_found'))
    await openPhone(
      gridListOf(grade('automations', 'Grade 1', 0), grade('g_b', 'Grade 2', 1)),
      gridListOf(grade('g_b', 'Grade 2', 0)),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Fixar “Revisar” na grade “Grade 1”' }))
    const notice = await screen.findByText('Esta grade foi excluída em outro aparelho. Você está agora em “Grade 2”.', { selector: '#v3-mon-fold-body *' })
    expect(notice.closest('[hidden]')).toBeNull()
    expect(screen.getByText('Grade 2', { selector: '.v3-mon-phone-target b' })).toBeTruthy()
  })
})

describe('phone: a change made on another device (C147)', () => {
  it('a focus re-read with a newer revision shows the notice in the queue and in the "Grade" view, once', async () => {
    let now = 5_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const { container } = await openPhone(
      gridListOf(grade('automations', 'Grade 1', 0, [], 2)),
      gridListOf(grade('automations', 'Servidores', 0, [], 3)),
    )
    now += 2100
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    const inQueue = await screen.findByText('Atualizada com mudanças de outro aparelho.', { selector: '#v3-mon-fold-body *' })
    expect(inQueue.closest('[hidden]')).toBeNull()
    expect(screen.getByRole('status').textContent.replace(/\u200b/g, '')).toBe('Grade atualizada com mudanças de outro aparelho.')
    fireEvent.click(viewTab(/^Grade/))
    const inGrid = screen.getByText('Atualizada com mudanças de outro aparelho.', { selector: '#v3-mon-grid-slot *' })
    expect(inGrid.closest('[hidden]')).toBeNull()
    expect(gridSlot(container).hidden).toBe(false)
    now += 2100
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(screen.getAllByText('Atualizada com mudanças de outro aparelho.', { selector: '#v3-mon-grid-slot *' })).toHaveLength(1)
  })
})

describe('the hidden view never shows (C141)', () => {
  it('the stylesheet hides [hidden] inside the monitor over any class display', () => {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const css = readFileSync(path.join(here, 'Monitor.css'), 'utf8')
    expect(css).toMatch(/\.v3-mon \[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/)
  })
})
