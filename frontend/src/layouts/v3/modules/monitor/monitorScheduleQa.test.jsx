import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import { gridListOf, gridOf } from '../../../../test/monitorGridFixtures.js'
import { resetServerClock, noteServerZone } from '../automations/serverClock.js'
import ActivityList from './ActivityList.jsx'
import MonitorScreen, { DESKTOP_QUERY, PHONE_QUERY } from './MonitorScreen.jsx'
import { occurrenceNote, originLabel, phoneOccurrence, rowCaption } from './activityModel.js'
import { resetMonitorPrefsMemoryForTests } from './monitorPrefs.js'

vi.mock('./ChatPanel.jsx', () => ({ default: () => <article /> }))
vi.mock('./TerminalPanel.jsx', () => ({ default: () => <article /> }))

const T0 = 1797178018

// -- the row of the queue: the focus when the row stops waiting ---------------------------------------------------------

const waitingRow = (extra = {}) => ({
  kind: 'run', id: 'w', title: 'Rodar w', status: 'waiting_retry', origin: 'automation', agent_kind: 'claude', panel: 'chat',
  refs: { run_id: 'w', chat_session_key: 'old-w' }, started_at: 100, ended_at: null, attempt_count: 1, retry_max: 2, next_attempt_at: 1765303000,
  parent_run_id: null, chain_depth: 0, ...extra,
})
const actions = () => ({ retryNow: vi.fn(() => Promise.resolve()), switchAgent: vi.fn(), cancel: vi.fn(() => Promise.resolve()), ack: vi.fn(() => Promise.resolve()) })

function listProps(rows, extra = {}) {
  return { status: 'ready', rows, pinnedKeys: new Set(), pinnedTerminals: 0, onPin: vi.fn(), onUnpin: vi.fn(), onRetry: vi.fn(), waiting: { actions: actions(), notify: vi.fn() }, ...extra }
}

describe('the queue row whose waiting ends (focus of the monitor row)', () => {
  afterEach(cleanup)

  it('the row can take focus (tabindex -1) and keeps its data-key', () => {
    render(<ActivityList {...listProps([waitingRow()])} />)
    const item = screen.getByRole('list', { name: 'Itens da fila' }).querySelector('li')
    expect(item.getAttribute('tabindex')).toBe('-1')
  })

  it('moves the focus to the row when the "Ações" button it held leaves the DOM', () => {
    const { rerender } = render(<ActivityList {...listProps([waitingRow()])} />)
    const toggle = screen.getByRole('button', { name: 'Ações' })
    toggle.focus()
    fireEvent.click(toggle)
    expect(document.activeElement).toBe(toggle)
    rerender(<ActivityList {...listProps([waitingRow({ status: 'running', next_attempt_at: null })])} />)
    const item = screen.getByRole('list', { name: 'Itens da fila' }).querySelector('li')
    expect(screen.queryByRole('button', { name: 'Ações' })).toBeNull()
    expect(document.activeElement).toBe(item)
    expect(document.activeElement).not.toBe(document.body)
  })

  it('does nothing to the focus when the panel was never opened', () => {
    const { rerender } = render(<ActivityList {...listProps([waitingRow()])} />)
    const search = screen.getByRole('searchbox')
    search.focus()
    rerender(<ActivityList {...listProps([waitingRow({ status: 'running', next_attempt_at: null })])} />)
    expect(document.activeElement).toBe(search)
  })

  // The row takes the focus only when it was inside the row and got lost: a control the person moved to keeps it.
  it('does not steal the focus from the search box when an open panel closes because the wait ended', () => {
    const { rerender } = render(<ActivityList {...listProps([waitingRow()])} />)
    fireEvent.click(screen.getByRole('button', { name: 'Ações' }))
    const search = screen.getByRole('searchbox')
    search.focus()
    rerender(<ActivityList {...listProps([waitingRow({ status: 'running', next_attempt_at: null })])} />)
    expect(document.activeElement).toBe(search)
  })
})

// -- what a time run says in the queue -----------------------------------------------------------------------------------

describe('the occurrence of a time run in the activity model', () => {
  beforeEach(() => noteServerZone('America/Sao_Paulo'))
  afterEach(resetServerClock)

  const base = { kind: 'run', trigger_source: 'schedule', occurrence_at: 1797249600, started_at: 1797249600 + 2, agent_kind: 'claude' }

  it('says the occurrence hour in the server zone, without the late part when on time', () => {
    expect(occurrenceNote(base)).toBe('ocorrência das 09:00')
    expect(phoneOccurrence(base)).toBe('Agendada para 09:00')
  })

  it('says when it ran late (more than a minute)', () => {
    const late = { ...base, started_at: 1797249600 + 180 }
    expect(occurrenceNote(late)).toBe('ocorrência das 09:00, rodou às 09:03')
    expect(phoneOccurrence(late)).toBe('Agendada para 09:00, rodou às 09:03')
    expect(occurrenceNote({ ...base, started_at: 1797249600 + 60 })).toBe('ocorrência das 09:00')
  })

  it('says nothing for a run that is not from a schedule, has no occurrence, or is not a run', () => {
    expect(occurrenceNote({ ...base, trigger_source: 'manual' })).toBeNull()
    expect(occurrenceNote({ ...base, occurrence_at: undefined })).toBeNull()
    expect(occurrenceNote({ ...base, kind: 'chat' })).toBeNull()
    expect(occurrenceNote(null)).toBeNull()
    expect(phoneOccurrence({ ...base, trigger_source: 'card_event' })).toBeNull()
  })

  it('names the origin and builds the caption of the grid panel', () => {
    expect(originLabel(base)).toBe('Automação agendada')
    expect(originLabel({ ...base, trigger_source: 'card_event' })).toBe('Automação')
    expect(rowCaption(base)).toBe('Automação agendada · ocorrência das 09:00 · Claude')
  })

  it('does not throw for a zone the browser cannot read (C78)', () => {
    noteServerZone('Nowhere/Nothing')
    expect(() => occurrenceNote(base)).not.toThrow()
    expect(occurrenceNote(base)).toMatch(/^ocorrência das \d{2}:\d{2}$/)
  })

  it('shows the note in the queue row', () => {
    render(<ActivityList {...listProps([{ ...base, id: 'r', title: 'Relatório', status: 'running', origin: 'automation', panel: 'terminal', refs: { run_id: 'r' } }])} />)
    expect(document.querySelector('.v3-mon-row__meta').textContent).toContain('Automação agendada · ocorrência das 09:00')
    cleanup()
  })
})

// -- the screen: the announcement of a missed occurrence (C75) and the clock of the server (CA44) -------------------------

let listeners = []
function viewport(width) {
  listeners = []
  vi.stubGlobal('matchMedia', (query) => ({
    matches: (query === PHONE_QUERY && width <= 767) || (query === DESKTOP_QUERY && width >= 1280),
    addEventListener(_type, handler) { listeners.push({ query, handler }) },
    removeEventListener() {},
  }))
}

const missed = (id, at, extra = {}) => ({
  automation_id: id, name: `Auto ${id}`, kind: 'daily', state: 'armed', next_fire_at: T0 + 3600, pending_count: 0, last_fired_at: null,
  last_run: { status: 'skipped', failure_kind: 'schedule_missed', occurrence_at: at, ended_at: at + 100 }, ...extra,
})

describe('MonitorScreen with schedules', () => {
  const answers = []
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
    vi.setSystemTime(new Date(T0 * 1000))
    window.localStorage.clear()
    resetMonitorPrefsMemoryForTests()
    answers.length = 0
    viewport(1440)
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([])))
    vi.spyOn(monitorApi, 'fetchActivity').mockImplementation(() => Promise.resolve(answers.length > 1 ? answers.shift() : answers[0]))
  })
  afterEach(() => {
    cleanup()
    resetServerClock()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  const settle = () => act(async () => { for (let index = 0; index < 5; index += 1) await Promise.resolve() })
  const poll = async () => { await act(async () => { vi.advanceTimersByTime(3000) }); await settle() }
  const announcement = () => screen.getAllByRole('status').find((node) => node.classList.contains('v3-mon-sr-only')).textContent

  async function mount(source = 'automations') {
    render(<MonitorScreen source={source} navigate={vi.fn()} />)
    await settle()
  }

  it('announces nothing for what the first read already held, nor for the same occurrence again', async () => {
    answers.push({ rows: [], schedules: [missed(1, 100)], generated_at: T0 })
    await mount()
    expect(announcement()).toBe('')
    await poll()
    await poll()
    expect(announcement()).toBe('')
  })

  it('announces a new missed occurrence once, in the one status region', async () => {
    answers.push({ rows: [], schedules: [missed(1, 100)], generated_at: T0 }, { rows: [], schedules: [missed(1, 200)], generated_at: T0 })
    await mount()
    await poll()
    expect(announcement()).toBe('Auto 1: um horário foi perdido e não rodou.')
    expect(screen.getAllByRole('status').filter((node) => node.classList.contains('v3-mon-sr-only'))).toHaveLength(1)
  })

  it('says one sentence with a count when two automations missed in the same read', async () => {
    answers.push({ rows: [], schedules: [], generated_at: T0 }, { rows: [], schedules: [missed(1, 100), missed(2, 100)], generated_at: T0 })
    await mount()
    await poll()
    expect(announcement()).toBe('2 horários foram perdidos e não rodaram.')
  })

  it('an older server with no schedules never announces and shows no block', async () => {
    answers.push({ rows: [] }, { rows: [] })
    await mount()
    await poll()
    expect(announcement()).toBe('')
    expect(screen.queryByRole('heading', { name: 'Agendamentos' })).toBeNull()
  })

  it('the source "project" shows no schedules block and never announces a missed run', async () => {
    answers.push({ rows: [], schedules: [missed(1, 100)], generated_at: T0 }, { rows: [], schedules: [missed(1, 200)], generated_at: T0 })
    vi.spyOn(monitorApi, 'fetchGrids').mockResolvedValue(gridListOf(gridOf([])))
    render(<MonitorScreen source="project" workspaceKey="p" navigate={vi.fn()} />)
    await settle()
    await poll()
    expect(announcement()).toBe('')
    expect(screen.queryByRole('heading', { name: 'Agendamentos' })).toBeNull()
  })

  it('the schedules block is closed by default and the server clock decides "em 1 h" (CA44: device 2 h ahead)', async () => {
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    answers.push({ rows: [], schedules: [missed(1, 100)], generated_at: T0 })
    await mount()
    const block = document.querySelector('details.v3-mon-schedules')
    expect(block.open).toBe(false)
    expect(within(block).getByRole('heading', { name: 'Agendamentos' })).toBeTruthy()
    expect(block.querySelector('summary').textContent).toMatch(/1 ligado · próximo em 1 h/)
  })

  it('a queue row reads "há 3 min" by the server clock when the device is 2 h ahead', async () => {
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    const row = { kind: 'run', id: 'r', title: 'Relatório', status: 'running', origin: 'automation', agent_kind: 'terminal', panel: 'terminal', refs: { run_id: 'r' }, started_at: T0 - 180 }
    answers.push({ rows: [row], schedules: [], generated_at: T0 })
    await mount()
    expect(document.querySelector('.v3-mon-row__meta').textContent).toContain('há 3 min')
    expect(document.querySelector('.v3-mon-row__meta').textContent).not.toContain('há 2 h')
  })
})
