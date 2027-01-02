import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import StatusAnnouncer from '../../components/StatusAnnouncer/StatusAnnouncer.jsx'
import { AttentionContext, INERT_ATTENTION } from '../../sessions/useAttention.js'
import { INERT_SESSIONS, ProjectsSessionsContext } from '../../sessions/useProjectsSessions.js'
import DashboardWidget from './DashboardWidget.jsx'
import { waitingWidget } from './dashboardFixtures.js'

const NOW = Date.parse('2026-01-01T12:00:00Z') / 1000
const READY = { chats: 'ready', terminals: 'ready', runs: 'ready' }
const request = (id, extra = {}) => ({
  id, type: 'request', product: 'projects', agentName: 'Claude', name: `Chat ${id}`, projectName: 'site',
  since: NOW - 300, target: `/projects/chat/${id}`, ...extra,
})

let view
let sessions

function tree({ items = [], sources = READY }) {
  return (
    <StatusAnnouncer>
      <ProjectsSessionsContext.Provider value={sessions}>
        <AttentionContext.Provider value={{ ...INERT_ATTENTION, items, sources: { ...READY, ...sources } }}>
          <ul><DashboardWidget layout={waitingWidget()} isFirst isLast onMove={() => {}} onRemove={() => {}} /></ul>
        </AttentionContext.Provider>
      </ProjectsSessionsContext.Provider>
    </StatusAnnouncer>
  )
}
const open = (state) => { view = render(tree(state)) }
const change = (state) => view.rerender(tree(state))
const rows = () => [...document.querySelectorAll('.v3-dash-waiting__row')].map((row) => [...row.querySelectorAll('p')].map((p) => p.textContent))
const heading = () => screen.getByRole('heading', { level: 2, name: 'Esperando você' })
const announced = () => screen.getByRole('status').textContent
const advance = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(NOW * 1000)
  sessions = { ...INERT_SESSIONS, goTo: vi.fn(), refresh: vi.fn().mockResolvedValue(undefined) }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('WaitingWidget', () => {
  it('lists the requests only, in the order received, with who, where and since when, and how many', () => {
    open({ items: [
      request('a'),
      request('b', { product: 'automations', projectName: '', name: 'Revisão', since: null }),
      request('c', { agentName: 'Codex', name: 'Codex' }),
      request('d', { agentName: null }),
      request('e', { type: 'problem' }),
      request('f', { type: 'done' }),
      // A card with questions is told by the assistant, not by this widget.
      request('card:7', { product: 'board', name: 'Card' }),
    ] })
    expect(rows()).toEqual([
      ['Chat a', 'Claude · Projetos · site · há 5 min'],
      ['Revisão', 'Claude · Automações'],
      ['Codex', 'Projetos · site · há 5 min'],
      ['Chat d', 'Projetos · site · há 5 min'],
    ])
    expect(document.querySelector('.v3-dash-widget__count').textContent).toBe('4')
  })

  it('the time moves with the clock', async () => {
    open({ items: [request('a')] })
    await advance(60000)
    expect(rows()[0][1]).toContain('há 6 min')
  })

  it('"Ver" goes to the chat through the navigation of the shell', () => {
    open({ items: [request('a')] })
    fireEvent.click(screen.getByRole('button', { name: 'Ver Chat a' }))
    expect(sessions.goTo).toHaveBeenCalledWith('/projects/chat/a')
  })

  it.each([
    ['both ready', {}, 'Ninguém está esperando você.'],
    ['the runs failed', { runs: 'failed' }, 'Ninguém está esperando você.'],
    ['the chats still loading', { chats: 'loading' }, 'Carregando quem espera você…'],
    ['the terminals still loading', { terminals: 'loading' }, 'Carregando quem espera você…'],
    ['the chats failed', { chats: 'failed' }, 'Não consegui ver quem espera você.'],
    ['one failed and one loading', { chats: 'loading', terminals: 'failed' }, 'Não consegui ver quem espera você.'],
  ])('with nobody and %s it says "%s"', (_label, sources, text) => {
    open({ sources })
    const texts = [...document.querySelectorAll('.v3-dash-waiting p')].map((node) => node.textContent)
    expect(texts).toEqual([text])
    expect(screen.queryByRole('button', { name: 'Tentar de novo' }) !== null).toBe(text.startsWith('Não consegui'))
  })

  it('with somebody and a source that failed it shows the list and the warning; a failure of the runs is not one', () => {
    open({ items: [request('a')], sources: { terminals: 'failed' } })
    expect(rows()).toHaveLength(1)
    expect(screen.getByText('Esta lista pode estar incompleta.')).toBeTruthy()
    change({ items: [request('a')], sources: { runs: 'failed', terminals: 'loading' } })
    expect(screen.queryByText('Esta lista pode estar incompleta.')).toBeNull()
  })

  it('a retry that fails again is announced each time, and the button keeps the focus', async () => {
    open({ sources: { chats: 'failed' } })
    for (let round = 1; round <= 2; round += 1) {
      let finish
      sessions.refresh.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      const retry = screen.getByRole('button', { name: 'Tentar de novo' })
      retry.focus()
      fireEvent.click(retry)
      expect(retry.textContent).toBe('Tentando…')
      fireEvent.click(retry)
      expect(sessions.refresh).toHaveBeenCalledTimes(round)
      expect(announced()).toBe('')
      finish()
      await advance()
      await advance()
      expect(announced()).toBe('Não consegui ver quem espera você.')
      expect(document.activeElement).toBe(retry)
      await advance(2000)
    }
  })

  it('a retry that works is announced and takes the focus to the heading', async () => {
    open({ sources: { chats: 'failed' } })
    sessions.refresh.mockImplementationOnce(async () => { change({ items: [request('a')] }) })
    const retry = screen.getByRole('button', { name: 'Tentar de novo' })
    retry.focus()
    fireEvent.click(retry)
    await advance()
    await advance()
    expect(announced()).toBe('Lista atualizada.')
    expect(document.activeElement).toBe(heading())
  })

  it('an answered request that had the focus hands it to the heading; a new one is not announced', async () => {
    open({ items: [request('a'), request('b')] })
    screen.getByRole('button', { name: 'Ver Chat a' }).focus()
    change({ items: [request('b')] })
    expect(document.activeElement).toBe(heading())
    change({ items: [request('b'), request('c')] })
    await advance()
    await advance()
    expect(announced()).toBe('')
  })
})
