import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { monitorApi } from '../../../../services/monitorApi.js'
import StatusAnnouncer from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { AutomationsProvider } from './AutomationsContext.jsx'
import AutomationSchedules from './AutomationSchedules.jsx'
import { resetServerClock } from './serverClock.js'

const T0 = 1797178018

const missed = (id, at, extra = {}) => ({
  automation_id: id, name: `Auto ${id}`, kind: 'daily', state: 'armed', next_fire_at: T0 + 3600, pending_count: 0, last_fired_at: null,
  last_run: { status: 'skipped', failure_kind: 'schedule_missed', occurrence_at: at, ended_at: at + 100 }, ...extra,
})

let answers
let go
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date(T0 * 1000))
  answers = []
  go = vi.fn()
  vi.spyOn(monitorApi, 'fetchActivity').mockImplementation(() => Promise.resolve(answers.length > 1 ? answers.shift() : answers[0]))
})
afterEach(() => {
  cleanup()
  resetServerClock()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const poll = (ms = 3000) => act(() => vi.advanceTimersByTimeAsync(ms))
const said = () => document.querySelector('.v3-status-announcer').textContent.replace(/\u200b/g, '')
async function mount() {
  render(<StatusAnnouncer><AutomationsProvider value={{ go, toast: { push: vi.fn() }, scheduleInfo: null }}><AutomationSchedules /></AutomationsProvider></StatusAnnouncer>)
  await poll(0)
}

describe('AutomationSchedules', () => {
  it('announces nothing for what the first read already held, nor for the same occurrence again', async () => {
    answers.push({ rows: [], schedules: [missed(1, 100)], generated_at: T0 })
    await mount()
    await poll()
    await poll()
    expect(said()).toBe('')
  })

  it('announces a new missed occurrence, and several of one read in one sentence', async () => {
    const first = [missed(1, 100), missed(2, 100)]
    answers.push(...[first, [missed(1, 200), missed(2, 100)], [missed(1, 300), missed(2, 300)]].map((schedules) => ({ rows: [], schedules, generated_at: T0 })))
    await mount()
    await poll()
    await poll(1)
    expect(said()).toBe('Auto 1: um horário foi perdido e não rodou.')
    await poll()
    await poll(1)
    expect(said()).toBe('2 horários foram perdidos e não rodaram.')
  })

  it('is closed by default, by the clock of the server, and opens an automation', async () => {
    vi.setSystemTime(new Date((T0 + 7200) * 1000))
    answers.push({ rows: [], schedules: [missed(1, 100)], generated_at: T0 })
    await mount()
    const block = document.querySelector('details.v3-mon-schedules')
    expect(block.open).toBe(false)
    expect(within(block).getByRole('heading', { name: 'Agendamentos' })).toBeTruthy()
    expect(block.querySelector('summary').textContent).toMatch(/1 ligado · próximo em 1 h/)
    fireEvent.click(within(block).getByText('Abrir a automação'))
    expect(go).toHaveBeenCalledWith('/automations/1')
  })

  it('an older server with no schedules shows no block', async () => {
    answers.push({ rows: [] })
    await mount()
    expect(screen.queryByRole('heading', { name: 'Agendamentos' })).toBeNull()
  })

  it('a first read that fails says so and tries again', async () => {
    monitorApi.fetchActivity.mockRejectedValueOnce(new Error('down'))
    answers.push({ rows: [], schedules: [missed(1, 100)], generated_at: T0 })
    await mount()
    expect(screen.getByText('Não consegui carregar os agendamentos.')).toBeTruthy()
    const again = screen.getByRole('button', { name: 'Tentar de novo' })
    again.focus()
    fireEvent.click(again)
    expect(document.activeElement).toBe(again)
    await poll(0)
    const heading = screen.getByRole('heading', { name: 'Agendamentos' })
    expect(document.activeElement.contains(heading)).toBe(true)
    expect(document.activeElement).not.toBe(document.body)
  })
})
