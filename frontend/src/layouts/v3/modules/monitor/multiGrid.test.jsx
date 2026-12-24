import { useState } from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor, within } from '@testing-library/react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { chatApi } from '../../../../services/chatApi.js'
import { monitorApi } from '../../../../services/monitorApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { GRID_LIMITS, gridListOf, gridOf } from '../../../../test/monitorGridFixtures.js'
import { rowKey } from './activityModel.js'
import LiveGrid from './LiveGrid.jsx'
import MonitorScreen, { DESKTOP_QUERY, PHONE_QUERY } from './MonitorScreen.jsx'
import { readActiveGrid, resetMonitorPrefsMemoryForTests, writeActiveGrid } from './monitorPrefs.js'
import { ACTIVITY_POLL_MS, useActivity } from './useActivity.js'
import { REREAD_MIN_INTERVAL_MS, useMonitorLayout } from './useMonitorLayout.js'
import { RELEASE_OFF_SCREEN_MS, terminalSlotsOf, useTerminalGate } from './useTerminalGate.js'

// Several grids on one page (card 432), with the real panels: only the terminal (xterm + its socket), the chat socket and
// the REST clients are stand-ins. A terminal mounted is a connection opened, unmounted a connection let go.
installDialogElementStub()

const frames = vi.hoisted(() => ({ mounts: [], unmounts: [], props: new Map() }))
vi.mock('../chat/terminal/TerminalFrame.jsx', async () => {
  const { useEffect } = await import('react')
  return {
    default: function FakeFrame(props) {
      const { label } = props.connection
      frames.props.set(label, props)
      useEffect(() => {
        frames.mounts.push(label)
        return () => frames.unmounts.push(label)
      }, [label])
      return <div data-testid="terminal" data-label={label} data-autofocus={String(props.autoFocus)} />
    },
  }
})
const sockets = vi.hoisted(() => [])
vi.mock('../../../../services/chatSocket.js', () => ({
  connect: (sessionKey, options) => {
    sockets.push({ sessionKey, options })
    return { close: () => {} }
  },
}))

const automationRow = (id, title, extra) => ({
  kind: 'run', id, title, status: 'running', origin: 'automation', agent_kind: 'claude', panel: 'chat', started_at: 5,
  refs: { run_id: id, chat_session_key: `k-${id}` }, ...extra,
})
const terminalRow = (id, title) => automationRow(id, title, { agent_kind: 'terminal', panel: 'terminal', refs: { run_id: id, attempt_id: `a-${id}` } })
const waitingRow = () => automationRow('w', 'Esperando', { status: 'waiting_retry', attempt_count: 1, retry_max: 2, next_attempt_at: 1765303000 })
const ROWS = [automationRow('c', 'Revisar'), terminalRow('t', 'Deploy'), terminalRow('u', 'Build'), waitingRow()]

const chat = (id) => ({ kind: 'chat', ref: { run_id: id } })
const terminal = (id) => ({ kind: 'terminal', ref: { run_id: id } })
const gridA = (panels, revision = 1) => gridOf(panels, { id: 'automations', name: 'Grade A', position: 0, revision })
const gridB = (panels, revision = 1) => gridOf(panels, { id: 'g_b', name: 'Grade B', position: 1, revision })

const USAGE = [
  'You are currently using your subscription to power your Claude Code usage', '',
  'Current session: 100% used · resets Dec 4, 2:10am (America/Sao_Paulo)', '',
  "What's contributing to your usage?", 'Approximate · sessions on this machine only · shares overlap', '',
  'Last 24h · 1897 requests · 44 sessions', '  66%  Start fresh when you switch tasks · run /clear',
].join('\n')
const AGENTS = {
  agents: [
    { id: 'main', name: 'Claude', kind: 'claude', current: true, compatible: true },
    { id: 'second', name: 'Claude 2', kind: 'claude', current: false, compatible: true },
  ],
}

let phoneListeners = []
const matchesAt = (query, width) => (query === PHONE_QUERY && width <= 767) || (query === DESKTOP_QUERY && width >= 1280)
function viewport(width) {
  phoneListeners = []
  vi.stubGlobal('matchMedia', (query) => ({
    matches: matchesAt(query, width),
    addEventListener(_type, handler) { phoneListeners.push({ query, handler }) },
    removeEventListener() {},
  }))
}
const resizeTo = (width) => act(() => {
  for (const { query, handler } of phoneListeners) handler({ matches: matchesAt(query, width) })
})

// The screen of the test: one reader of the activity, one writer of the grids, one gate, one LiveGrid per grid of `show`.
let host
function Host({ show, actions }) {
  const [hiddenId, setHiddenId] = useState(null)
  const activity = useActivity({ source: 'automations' })
  const grids = useMonitorLayout({ source: 'automations' })
  const [phone, setPhone] = useState(false)
  const rowsByKey = new Map(activity.rows.map((row) => [rowKey(row), row]))
  const queueReady = activity.status === 'ready'
  const gate = useTerminalGate({
    phone,
    slots: show.flatMap((id) => terminalSlotsOf({
      gridId: id, panels: grids.layouts.find((grid) => grid.id === id)?.panels ?? [], rowsByKey, queueReady, inView: id !== hiddenId,
    })),
  })
  const [announce] = useState(() => vi.fn())
  host = { grids, activity, setPhone, setHiddenId, announce }
  return (
    <>
      {show.map((id) => (
        <div key={id} data-testid={id}>
          <LiveGrid
            gridId={id}
            grids={grids}
            announce={announce}
            rowsByKey={rowsByKey}
            queueReady={queueReady}
            panelsPerRow={2}
            onPanelsPerRowChange={() => {}}
            onUnpin={grids.unpin}
            onOpenChat={() => {}}
            onSeeDenied={() => {}}
            waiting={{ actions, notify: () => {} }}
            phone={phone}
            inView={id !== hiddenId}
            gate={gate}
          />
        </div>
      ))}
    </>
  )
}

const inGrid = (id) => within(screen.getByTestId(id))
const flush = () => act(async () => {})
const deferred = () => {
  let resolve
  const promise = new Promise((done) => { resolve = done })
  return { promise, resolve }
}

async function mountGrids(layouts, { show = ['automations', 'g_b'], rows = ROWS, actions = {} } = {}) {
  monitorApi.fetchActivity.mockResolvedValue({ rows })
  monitorApi.fetchGrids.mockResolvedValue(gridListOf(...layouts))
  const view = render(<Host show={show} actions={actions} />)
  await waitFor(() => expect(host.grids.status === 'ready' && host.activity.status === 'ready').toBe(true))
  await flush()
  return view
}

const REFERENCES = ['aria-labelledby', 'aria-controls', 'aria-describedby', 'for']
function expectOwnIds() {
  const ids = [...document.querySelectorAll('[id]')].map((node) => node.id)
  expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
  for (const id of ['automations', 'g_b']) {
    const root = screen.getByTestId(id)
    for (const name of REFERENCES) {
      for (const node of root.querySelectorAll(`[${name}]`)) {
        for (const target of node.getAttribute(name).split(/\s+/)) {
          expect(root.contains(document.getElementById(target)), `${name}="${target}" in ${id}`).toBe(true)
        }
      }
    }
  }
}

let now
beforeEach(() => {
  frames.mounts.length = 0
  frames.unmounts.length = 0
  frames.props.clear()
  sockets.length = 0
  window.localStorage.clear()
  resetMonitorPrefsMemoryForTests()
  now = 5_000_000
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.spyOn(monitorApi, 'fetchActivity')
  vi.spyOn(monitorApi, 'fetchGrids')
  vi.spyOn(monitorApi, 'unpinGrid')
  vi.spyOn(chatApi, 'fetchEvents').mockResolvedValue({ events: [], last_seq: 0 })
  vi.spyOn(automationsApi, 'fetchAgentOptions').mockResolvedValue(AGENTS)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ids of two grids on one page (CA1)', () => {
  const both = [chat('c'), terminal('t'), chat('w'), chat('left-the-queue')]

  it('the same chat, terminal, waiting run and dead panel in both', async () => {
    await mountGrids([gridA(both), gridB(both)])
    expect(screen.getAllByRole('article')).toHaveLength(8)
    expectOwnIds()
    expect(screen.getByRole('region', { name: 'Grade A' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Grade B' })).toBeTruthy()
  })

  it('"Trocar agente" open in both: own ids and own radio groups', async () => {
    await mountGrids([gridA(both), gridB(both)])
    for (const id of ['automations', 'g_b']) fireEvent.click(inGrid(id).getByRole('button', { name: /^Trocar o agente/ }))
    await waitFor(() => expect(screen.getAllByRole('radio', { name: /Claude 2/ })).toHaveLength(2))
    expectOwnIds()
    const choices = ['automations', 'g_b'].map((id) => inGrid(id).getByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(choices[0])
    fireEvent.click(choices[1])
    expect(choices.map((choice) => choice.checked)).toEqual([true, true])
  })

  it('a /usage answer of the shared chat, with its details open in one grid', async () => {
    await mountGrids([gridA([chat('c')]), gridB([chat('c')])])
    act(() => {
      for (const { options } of sockets) options.onEvent({ type: 'system.notice', kind: 'synthetic', seq: 1, ts: 1, text: USAGE })
    })
    expectOwnIds()
    fireEvent.click(inGrid('automations').getByRole('button', { name: 'Ver detalhes' }))
    expect(screen.getByRole('dialog', { name: 'Uso do plano' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'O que mais pesa no uso' })).toBeTruthy()
    expectOwnIds()
  })

  it('the takeover question of a terminal', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([terminal('t'), terminal('u')])])
    act(() => frames.props.get('Build').connection.onTerminalClose(4409))
    fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Assumir de volta' }))
    expect(screen.getByRole('alertdialog', { name: 'Assumir este terminal?' })).toBeTruthy()
    expectOwnIds()
  })

  it.each([
    ['empty grids', [gridA([]), gridB([])]],
    ['the limit of grids', [
      gridA(both), gridB([]),
      ...Array.from({ length: GRID_LIMITS.max_layouts - 2 }, (_, i) => gridOf([], { id: `g_${i}`, name: `Grade ${i}`, position: i + 2 })),
    ]],
  ])('%s, on the desktop and on the phone', async (_name, layouts) => {
    await mountGrids(layouts)
    expectOwnIds()
    act(() => host.setPhone(true))
    expectOwnIds()
  })

  it('a bound grid has no tabs and no actions on the grids', async () => {
    await mountGrids([gridA(both), gridB([])])
    for (const role of ['tablist', 'tabpanel']) expect(screen.queryByRole(role)).toBeNull()
    expect(screen.queryByRole('button', { name: /Renomear|Excluir|Nova grade/ })).toBeNull()
    act(() => host.setPhone(true))
    expect(screen.queryByRole('button', { name: /Trocar de grade/ })).toBeNull()
  })
})

describe('the focus stays in its grid (CA2)', () => {
  const focusIn = (id, name) => {
    const button = inGrid(id).getByRole('button', { name })
    act(() => button.focus())
    return button
  }

  it('the answer of a write in one grid', async () => {
    const answer = deferred()
    monitorApi.unpinGrid.mockReturnValue(answer.promise)
    await mountGrids([gridA([chat('c')]), gridB([chat('c')])])
    const leave = focusIn('automations', 'Soltar Revisar da grade')
    fireEvent.click(leave)
    const held = focusIn('g_b', 'Soltar Revisar da grade')
    await act(async () => answer.resolve({ layout: gridA([], 2), layouts: [gridA([], 2), gridB([chat('c')])] }))
    expect(inGrid('automations').queryByRole('article')).toBeNull()
    expect(document.activeElement).toBe(held)
  })

  it('a re-read finds the other grid deleted: it draws nothing, and nothing is announced per grid', async () => {
    await mountGrids([gridA([chat('c')]), gridB([chat('w')])])
    const held = focusIn('g_b', 'Soltar Esperando da grade')
    monitorApi.fetchGrids.mockResolvedValue(gridListOf(gridB([chat('w')])))
    now += REREAD_MIN_INTERVAL_MS + 1
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(host.grids.notice.kind).toBe('deleted_elsewhere')
    expect(screen.getByTestId('automations').childElementCount).toBe(0)
    expect(document.activeElement).toBe(held)
    expect(host.announce).not.toHaveBeenCalled()
  })

  it('the agents of "Trocar agente" arrive late', async () => {
    const answer = deferred()
    automationsApi.fetchAgentOptions.mockReturnValue(answer.promise)
    await mountGrids([gridA([chat('w')]), gridB([chat('c')])])
    fireEvent.click(focusIn('automations', /^Trocar o agente/))
    const held = focusIn('g_b', 'Soltar Revisar da grade')
    await act(async () => answer.resolve(AGENTS))
    expect(inGrid('automations').getByRole('radio', { name: /Claude 2/ })).toBeTruthy()
    expect(document.activeElement).toBe(held)
  })

  it('the agents take the focus when the person stayed', async () => {
    await mountGrids([gridA([chat('w')]), gridB([])])
    fireEvent.click(focusIn('automations', /^Trocar o agente/))
    await waitFor(() => expect(document.activeElement).toBe(inGrid('automations').getByRole('radio', { name: /Claude 2/ })))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(inGrid('automations').getByRole('button', { name: /^Trocar o agente/ })))
  })

  it('the switch of the agent answers late', async () => {
    const answer = deferred()
    await mountGrids([gridA([chat('w')]), gridB([chat('c')])], { actions: { switchAgent: () => answer.promise } })
    fireEvent.click(focusIn('automations', /^Trocar o agente/))
    fireEvent.click(await screen.findByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(inGrid('automations').getByRole('button', { name: 'Trocar agente' }))
    const held = focusIn('g_b', 'Soltar Revisar da grade')
    await act(async () => {
      answer.resolve({})
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    expect(inGrid('automations').queryByRole('radio', { name: /Claude 2/ })).toBeNull()
    expect(document.activeElement).toBe(held)
  })

  // The person acted in the other grid and the control they used went away: the focus is on <body>, in no grid at all.
  it('the agents arrive after "Soltar" took its own panel away in the other grid', async () => {
    const answer = deferred()
    automationsApi.fetchAgentOptions.mockReturnValue(answer.promise)
    const layouts = [gridA([chat('w')]), gridB([chat('c')])]
    monitorApi.unpinGrid.mockResolvedValue({ layout: gridB([], 2), layouts: [layouts[0], gridB([], 2)] })
    await mountGrids(layouts)
    fireEvent.click(focusIn('automations', /^Trocar o agente/))
    const leave = focusIn('g_b', 'Soltar Revisar da grade')
    await act(async () => { fireEvent.click(leave) })
    expect(leave.isConnected).toBe(false)
    expect(document.activeElement).toBe(document.body)
    await act(async () => answer.resolve(AGENTS))
    expect(inGrid('automations').getByRole('radio', { name: /Claude 2/ })).toBeTruthy()
    expect(document.activeElement).toBe(document.body)
  })

  // `focuses`: a browser may not focus a button that is clicked (Safari), so the click alone has to count.
  it.each([['focused', true], ['only clicked', false]])('the switch answers after "Retentar agora", %s, got disabled in the other grid', async (_name, focuses) => {
    const answer = deferred()
    const actions = { switchAgent: () => answer.promise, retryNow: () => new Promise(() => {}) }
    await mountGrids([gridA([chat('w')]), gridB([chat('w')])], { actions })
    fireEvent.click(focusIn('automations', /^Trocar o agente/))
    fireEvent.click(await screen.findByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(inGrid('automations').getByRole('button', { name: 'Trocar agente' }))
    const retry = inGrid('g_b').getByRole('button', { name: /^Retentar agora/ })
    if (focuses) act(() => retry.focus())
    // jsdom keeps the focus on a button that gets disabled; a browser moves it to <body>.
    act(() => {
      document.activeElement.blur()
      retry.click()
    })
    expect(retry.disabled).toBe(true)
    expect(document.activeElement).toBe(document.body)
    await act(async () => {
      answer.resolve({})
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    expect(inGrid('automations').queryByRole('radio', { name: /Claude 2/ })).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('the agents take the focus of the person who went to the other grid and came back', async () => {
    const answer = deferred()
    automationsApi.fetchAgentOptions.mockReturnValue(answer.promise)
    await mountGrids([gridA([chat('w')]), gridB([chat('c')])])
    fireEvent.click(focusIn('automations', /^Trocar o agente/))
    fireEvent.click(focusIn('g_b', 'Soltar Revisar da grade'))
    act(() => focusIn('automations', /^Trocar o agente/).blur())
    await act(async () => answer.resolve(AGENTS))
    expect(document.activeElement).toBe(inGrid('automations').getByRole('radio', { name: /Claude 2/ }))
  })

  it('the run stops waiting in both: the grid the person is in keeps the focus, not the one that had it before', async () => {
    const answer = deferred()
    await mountGrids([gridA([chat('w')]), gridB([chat('w')])], { actions: { retryNow: () => answer.promise } })
    const retry = focusIn('automations', /^Retentar agora/)
    // Disabled while it runs, which takes the focus to <body> in a browser: the first grid still remembers it had it.
    act(() => {
      retry.blur()
      retry.click()
    })
    expect(retry.disabled).toBe(true)
    await flush()
    expect(document.activeElement).toBe(document.body)
    focusIn('g_b', /^Retentar agora/)
    monitorApi.fetchActivity.mockResolvedValue({ rows: [automationRow('w', 'Esperando')] })
    await act(async () => { await host.activity.refetch() })
    expect(document.activeElement).toBe(inGrid('g_b').getByRole('heading', { name: 'Esperando' }))
  })

  it('a terminal asked to open does not take the focus after the person left for the other grid', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([chat('c')])])
    act(() => host.setPhone(true))
    act(() => frames.props.get('Deploy').connection.onTerminalClose(1000))
    fireEvent.click(focusIn('automations', 'Tentar de novo'))
    expect(screen.getByTestId('terminal').dataset.autofocus).toBe('true')
    focusIn('g_b', 'Soltar Revisar da grade')
    expect(screen.getByTestId('terminal').dataset.autofocus).toBe('false')
  })
})

describe('removing from a grid (CA3)', () => {
  // A server that forgets the panel for good, whatever the list of this device said.
  function serve(layouts) {
    let current = layouts
    monitorApi.fetchGrids.mockImplementation(async () => gridListOf(...current))
    monitorApi.unpinGrid.mockImplementation(async (id, keys) => {
      current = current.map((grid) => (grid.id === id
        ? { ...grid, revision: grid.revision + 1, panels: grid.panels.filter((panel) => !keys.includes(panel.ref.run_id)) }
        : grid))
      return { layout: current.find((grid) => grid.id === id), layouts: current }
    })
  }

  it('writes to the grid of the panel, keeps the active one, and stays removed after a re-read', async () => {
    writeActiveGrid('automations', 'automations')
    const layouts = [gridA([chat('c')]), gridB([chat('c'), chat('w')])]
    await mountGrids(layouts)
    serve(layouts)
    const held = inGrid('automations').getByRole('button', { name: 'Soltar Revisar da grade' })
    act(() => held.focus())
    await act(async () => { fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Soltar Revisar da grade' })) })
    expect(monitorApi.unpinGrid.mock.calls).toEqual([['g_b', ['c']]])
    now += REREAD_MIN_INTERVAL_MS + 1
    const reads = monitorApi.fetchGrids.mock.calls.length
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(monitorApi.fetchGrids.mock.calls.length).toBe(reads + 1)
    expect(inGrid('g_b').queryByRole('heading', { name: 'Revisar' })).toBeNull()
    expect(inGrid('automations').getByRole('heading', { name: 'Revisar' })).toBeTruthy()
    expect(document.activeElement).toBe(held)
    expect(host.grids.activeId).toBe('automations')
    expect(readActiveGrid('automations')).toBe('automations')
    expect(host.grids.notice).toBeNull()
  })

  it('sends the write also for a key the list does not hold', async () => {
    const layouts = [gridA([chat('c')]), gridB([])]
    await mountGrids(layouts)
    serve(layouts)
    let result
    await act(async () => { result = await host.grids.unpin('c', 'g_b') })
    expect(result).toMatchObject({ ok: true, layout: { id: 'g_b' } })
    expect(monitorApi.unpinGrid.mock.calls).toEqual([['g_b', ['c']]])
  })

  it.each([['an unknown id', 'g_gone'], ['no id at all', null]])('%s is layout_not_found, never another grid', async (_name, id) => {
    await mountGrids([gridA([chat('c')]), gridB([chat('c')])])
    let result
    await act(async () => { result = await host.grids.unpin('c', id) })
    expect(result).toEqual({ ok: false, code: 'layout_not_found' })
    expect(monitorApi.unpinGrid).not.toHaveBeenCalled()
  })
})

describe('a removal the server refuses (CA3)', () => {
  const layouts = [gridA([chat('c')]), gridB([chat('c')])]
  const refusal = (fields) => Object.assign(new Error('refused'), fields)
  const removeFromB = async () => {
    let result
    await act(async () => { result = await host.grids.unpin('c', 'g_b') })
    return result
  }

  it('404: the grid is gone, the write never goes to another one and the active grid stays', async () => {
    writeActiveGrid('automations', 'automations')
    await mountGrids(layouts)
    const held = inGrid('automations').getByRole('button', { name: 'Soltar Revisar da grade' })
    act(() => held.focus())
    monitorApi.unpinGrid.mockRejectedValue(refusal({ status: 404, code: 'layout_not_found' }))
    monitorApi.fetchGrids.mockResolvedValue(gridListOf(layouts[0]))
    expect(await removeFromB()).toEqual({ ok: false, code: 'layout_not_found' })
    expect(monitorApi.unpinGrid.mock.calls).toEqual([['g_b', ['c']]])
    expect(screen.getByTestId('g_b').childElementCount).toBe(0)
    expect(inGrid('automations').getByRole('heading', { name: 'Revisar' })).toBeTruthy()
    expect(host.grids.activeId).toBe('automations')
    expect(readActiveGrid('automations')).toBe('automations')
    expect(host.grids.notice.kind).toBe('other_deleted_elsewhere')
    expect(document.activeElement).toBe(held)
  })

  it.each([
    ['a failing server', { status: 503, code: 'unavailable' }, 'unavailable'],
    ['no network', {}, 'request_failed'],
  ])('%s: the panel stays in both grids and the notice says so', async (_name, fields, code) => {
    await mountGrids(layouts)
    monitorApi.unpinGrid.mockRejectedValue(refusal(fields))
    expect(await removeFromB()).toEqual({ ok: false, code })
    expect(monitorApi.unpinGrid.mock.calls).toEqual([['g_b', ['c']]])
    for (const id of ['automations', 'g_b']) expect(inGrid(id).getByRole('heading', { name: 'Revisar' })).toBeTruthy()
    expect(host.grids.activeId).toBe('automations')
    expect(host.grids.notice.kind).toBe('write_failed')
  })
})

describe('the grids could not be read', () => {
  it('says so in each grid, never that it is empty, and "Tentar de novo" reads them again', async () => {
    monitorApi.fetchActivity.mockResolvedValue({ rows: ROWS })
    monitorApi.fetchGrids.mockRejectedValue(new Error('offline'))
    render(<Host show={['automations', 'g_b']} actions={{}} />)
    await waitFor(() => expect(host.grids.status).toBe('failed'))
    for (const id of ['automations', 'g_b']) {
      expect(inGrid(id).getByText('Não consegui carregar a grade.')).toBeTruthy()
      expect(inGrid(id).queryByText(/Nenhum painel|0 fixados/)).toBeNull()
    }
    expectOwnIds()
    monitorApi.fetchGrids.mockResolvedValue(gridListOf(gridA([chat('c')]), gridB([])))
    await act(async () => { fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Tentar de novo' })) })
    expect(screen.queryByText('Não consegui carregar a grade.')).toBeNull()
    expect(inGrid('automations').getByRole('heading', { name: 'Revisar' })).toBeTruthy()
    expect(inGrid('g_b').getByText('Nenhum painel nesta grade.')).toBeTruthy()
  })
})

describe('one reading of the activity for all the grids (CA4)', () => {
  it('one fetchActivity per cycle', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await mountGrids([gridA([chat('c')]), gridB([chat('c')])])
    expect(monitorApi.fetchActivity).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(ACTIVITY_POLL_MS) })
    expect(monitorApi.fetchActivity).toHaveBeenCalledTimes(2)
  })
})

describe('one terminal connected on the whole phone (CA5)', () => {
  const connected = () => screen.queryAllByTestId('terminal').map((node) => node.dataset.label)

  it('crossing 767/768 keeps exactly one, without remounting it', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([terminal('u')])])
    const kept = inGrid('automations').getByTestId('terminal')
    expect(frames.mounts).toEqual(['Deploy', 'Build'])
    act(() => host.setPhone(true))
    expect(connected()).toEqual(['Deploy'])
    expect(inGrid('automations').getByTestId('terminal')).toBe(kept)
    expect(frames.mounts).toEqual(['Deploy', 'Build'])
    expect(frames.unmounts).toEqual(['Build'])
    act(() => host.setPhone(false))
    expect(inGrid('automations').getByTestId('terminal')).toBe(kept)
    expect(frames.unmounts).toEqual(['Build'])
  })

  it('keeps the one of the second grid when the first has none reading', async () => {
    const queued = { ...terminalRow('t', 'Deploy'), status: 'queued', refs: { run_id: 't' } }
    await mountGrids([gridA([terminal('t')]), gridB([terminal('u')])], { rows: [queued, terminalRow('u', 'Build')] })
    act(() => host.setPhone(true))
    expect(connected()).toEqual(['Build'])
    expect(frames.unmounts).toEqual([])
  })

  it('a touch in one grid lets go of the terminal of the other, also when both hold the same run', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([terminal('t'), terminal('u')])])
    act(() => host.setPhone(true))
    expect(connected()).toEqual(['Deploy'])
    fireEvent.click(inGrid('g_b').getAllByRole('button', { name: 'Tocar para conectar' })[0])
    expect(connected()).toEqual(['Deploy'])
    expect(inGrid('automations').queryByTestId('terminal')).toBeNull()
    fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Tocar para conectar' }))
    expect(connected()).toEqual(['Build'])
  })

  it('a hidden grid lets go of its terminal, and shown again it waits for a touch', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([terminal('u')])])
    act(() => host.setPhone(true))
    expect(connected()).toEqual(['Deploy'])
    act(() => host.setHiddenId('automations'))
    expect(connected()).toEqual([])
    act(() => host.setHiddenId(null))
    expect(connected()).toEqual([])
    fireEvent.click(inGrid('automations').getByRole('button', { name: 'Tocar para conectar' }))
    expect(connected()).toEqual(['Deploy'])
  })

  it('falling to the phone never keeps the terminal of a hidden grid', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([terminal('u')])])
    act(() => host.setHiddenId('automations'))
    act(() => host.setPhone(true))
    expect(connected()).toEqual(['Build'])
    expect(frames.unmounts).toEqual(['Deploy'])
  })

  it('the connected panel removed and pinned again waits for a touch', async () => {
    const [first, second] = [gridA([terminal('t')]), gridB([terminal('u')])]
    await mountGrids([first, second])
    act(() => host.setPhone(true))
    fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Tocar para conectar' }))
    expect(connected()).toEqual(['Build'])
    monitorApi.unpinGrid.mockResolvedValue({ layout: gridB([], 2), layouts: [first, gridB([], 2)] })
    await act(async () => { fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Soltar Build da grade' })) })
    expect(connected()).toEqual([])
    monitorApi.fetchGrids.mockResolvedValue(gridListOf(first, gridB([terminal('u')], 3)))
    now += REREAD_MIN_INTERVAL_MS + 1
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    expect(inGrid('g_b').getByRole('heading', { name: 'Build' })).toBeTruthy()
    expect(connected()).toEqual([])
    fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Tocar para conectar' }))
    expect(connected()).toEqual(['Build'])
  })

  it('off the screen for 3 s lets go, whichever grid it is in', async () => {
    const observers = []
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback) { this.callback = callback }
      observe(node) { observers.push({ node, callback: this.callback }) }
      disconnect() {}
    })
    await mountGrids([gridA([terminal('t')]), gridB([terminal('u')])])
    act(() => host.setPhone(true))
    fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Tocar para conectar' }))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { callback } = observers.find(({ node }) => screen.getByTestId('g_b').contains(node))
    act(() => callback([{ isIntersecting: false }]))
    act(() => vi.advanceTimersByTime(RELEASE_OFF_SCREEN_MS - 1))
    expect(connected()).toEqual(['Build'])
    act(() => vi.advanceTimersByTime(1))
    expect(connected()).toEqual([])
  })
})

describe('the monitor of one grid stays as it was (CA6)', () => {
  it('plain ids, and a terminal shared by two saved grids survives a change of tab and the fall to the phone', async () => {
    viewport(1000)
    monitorApi.fetchActivity.mockResolvedValue({ rows: ROWS })
    monitorApi.fetchGrids.mockResolvedValue(gridListOf(gridA([terminal('t')]), gridB([terminal('t')])))
    const { container } = render(<MonitorScreen source="automations" navigate={vi.fn()} />)
    await waitFor(() => expect(frames.mounts).toEqual(['Deploy']))
    for (const id of ['v3-mon-grid-title', 'v3-mon-gpanel', 'v3-mon-gtab-g_b', 'v3-mon-panel-t-title', 'v3-mon-perrow-label']) {
      expect(document.getElementById(id), id).toBeTruthy()
    }
    expect(screen.getByRole('heading', { name: 'Grade ao vivo' })).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: /^Grade B/ }))
    resizeTo(390)
    expect(container.querySelectorAll('[data-testid="terminal"]')).toHaveLength(1)
    expect(frames.mounts).toEqual(['Deploy'])
    expect(frames.unmounts).toEqual([])
  })
})
