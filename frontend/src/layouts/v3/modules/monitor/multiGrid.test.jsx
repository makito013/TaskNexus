import { useState } from 'react'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, waitFor, within } from '@testing-library/react'
import { automationsApi } from '../../../../services/automationsApi.js'
import { chatApi } from '../../../../services/chatApi.js'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { panelKey, rowKey } from './activityModel.js'
import LiveGrid, { DeadPanel } from './LiveGrid.jsx'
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
const gridA = (panels) => ({ id: 'g_a', name: 'Grade A', panels })
const gridB = (panels) => ({ id: 'g_b', name: 'Grade B', panels })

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

// The screen of the test: the activity and the grids are its state, with one gate and one LiveGrid per grid.
let host
function Host({ initial, actions }) {
  const [rows, setRows] = useState(initial.rows)
  const [layouts, setLayouts] = useState(initial.layouts)
  const [hiddenId, setHiddenId] = useState(null)
  const [phone, setPhone] = useState(false)
  const rowsByKey = new Map(rows.map((row) => [rowKey(row), row]))
  const gate = useTerminalGate({
    phone,
    slots: layouts.filter((grid) => grid.id !== hiddenId).flatMap((grid) => terminalSlotsOf({ gridId: grid.id, panels: grid.panels, rowsByKey })),
  })
  host = { setRows, setLayouts, setPhone, setHiddenId }
  const unpin = (id, key) => setLayouts((current) => current.map((grid) => (
    grid.id === id ? { ...grid, panels: grid.panels.filter((panel) => panelKey(panel) !== key) } : grid
  )))
  return (
    <>
      {layouts.map((grid) => (
        <div key={grid.id} data-testid={grid.id}>
          <LiveGrid
            gridId={grid.id}
            name={grid.name}
            panels={grid.panels}
            rowsByKey={rowsByKey}
            panelsPerRow={2}
            onUnpin={(key) => unpin(grid.id, key)}
            onOpenChat={() => {}}
            onSeeDenied={() => {}}
            waiting={{ actions, notify: () => {} }}
            phone={phone}
            gate={gate}
            renderPanel={(_panel, row, props) => (row ? null : <DeadPanel {...props} hint="" />)}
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

async function mountGrids(layouts, { rows = ROWS, actions = {} } = {}) {
  const view = render(<Host initial={{ rows, layouts }} actions={actions} />)
  await flush()
  return view
}

const REFERENCES = ['aria-labelledby', 'aria-controls', 'aria-describedby', 'for']
function expectOwnIds() {
  const ids = [...document.querySelectorAll('[id]')].map((node) => node.id)
  expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
  for (const id of ['g_a', 'g_b']) {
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

beforeEach(() => {
  frames.mounts.length = 0
  frames.unmounts.length = 0
  frames.props.clear()
  sockets.length = 0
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
    for (const id of ['g_a', 'g_b']) fireEvent.click(inGrid(id).getByRole('button', { name: /^Trocar o agente/ }))
    await waitFor(() => expect(screen.getAllByRole('radio', { name: /Claude 2/ })).toHaveLength(2))
    expectOwnIds()
    const choices = ['g_a', 'g_b'].map((id) => inGrid(id).getByRole('radio', { name: /Claude 2/ }))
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
    fireEvent.click(inGrid('g_a').getByRole('button', { name: 'Ver detalhes' }))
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
})

describe('the focus stays in its grid (CA2)', () => {
  const focusIn = (id, name) => {
    const button = inGrid(id).getByRole('button', { name })
    act(() => button.focus())
    return button
  }

  it('the agents of "Trocar agente" arrive late', async () => {
    const answer = deferred()
    automationsApi.fetchAgentOptions.mockReturnValue(answer.promise)
    await mountGrids([gridA([chat('w')]), gridB([chat('c')])])
    fireEvent.click(focusIn('g_a', /^Trocar o agente/))
    const held = focusIn('g_b', 'Tirar Revisar da grade')
    await act(async () => answer.resolve(AGENTS))
    expect(inGrid('g_a').getByRole('radio', { name: /Claude 2/ })).toBeTruthy()
    expect(document.activeElement).toBe(held)
  })

  it('the agents take the focus when the person stayed', async () => {
    await mountGrids([gridA([chat('w')]), gridB([])])
    fireEvent.click(focusIn('g_a', /^Trocar o agente/))
    await waitFor(() => expect(document.activeElement).toBe(inGrid('g_a').getByRole('radio', { name: /Claude 2/ })))
    fireEvent.keyDown(document.activeElement, { key: 'Escape' })
    await waitFor(() => expect(document.activeElement).toBe(inGrid('g_a').getByRole('button', { name: /^Trocar o agente/ })))
  })

  it('the switch of the agent answers late', async () => {
    const answer = deferred()
    await mountGrids([gridA([chat('w')]), gridB([chat('c')])], { actions: { switchAgent: () => answer.promise } })
    fireEvent.click(focusIn('g_a', /^Trocar o agente/))
    fireEvent.click(await screen.findByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(inGrid('g_a').getByRole('button', { name: 'Trocar agente' }))
    const held = focusIn('g_b', 'Tirar Revisar da grade')
    await act(async () => {
      answer.resolve({})
      await new Promise((resolve) => { setTimeout(resolve, 20) })
    })
    expect(inGrid('g_a').queryByRole('radio', { name: /Claude 2/ })).toBeNull()
    expect(document.activeElement).toBe(held)
  })

  // The person acted in the other grid and the control they used went away: the focus is on <body>, in no grid at all.
  it('the agents arrive after "Tirar" took its own panel away in the other grid', async () => {
    const answer = deferred()
    automationsApi.fetchAgentOptions.mockReturnValue(answer.promise)
    const layouts = [gridA([chat('w')]), gridB([chat('c')])]
    await mountGrids(layouts)
    fireEvent.click(focusIn('g_a', /^Trocar o agente/))
    const leave = focusIn('g_b', 'Tirar Revisar da grade')
    await act(async () => { fireEvent.click(leave) })
    expect(leave.isConnected).toBe(false)
    expect(document.activeElement).toBe(document.body)
    await act(async () => answer.resolve(AGENTS))
    expect(inGrid('g_a').getByRole('radio', { name: /Claude 2/ })).toBeTruthy()
    expect(document.activeElement).toBe(document.body)
  })

  // `focuses`: a browser may not focus a button that is clicked (Safari), so the click alone has to count.
  it.each([['focused', true], ['only clicked', false]])('the switch answers after "Retentar agora", %s, got disabled in the other grid', async (_name, focuses) => {
    const answer = deferred()
    const actions = { switchAgent: () => answer.promise, retryNow: () => new Promise(() => {}) }
    await mountGrids([gridA([chat('w')]), gridB([chat('w')])], { actions })
    fireEvent.click(focusIn('g_a', /^Trocar o agente/))
    fireEvent.click(await screen.findByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(inGrid('g_a').getByRole('button', { name: 'Trocar agente' }))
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
    expect(inGrid('g_a').queryByRole('radio', { name: /Claude 2/ })).toBeNull()
    expect(document.activeElement).toBe(document.body)
  })

  it('the agents take the focus of the person who went to the other grid and came back', async () => {
    const answer = deferred()
    automationsApi.fetchAgentOptions.mockReturnValue(answer.promise)
    await mountGrids([gridA([chat('w')]), gridB([chat('c')])])
    fireEvent.click(focusIn('g_a', /^Trocar o agente/))
    fireEvent.click(focusIn('g_b', 'Tirar Revisar da grade'))
    act(() => focusIn('g_a', /^Trocar o agente/).blur())
    await act(async () => answer.resolve(AGENTS))
    expect(document.activeElement).toBe(inGrid('g_a').getByRole('radio', { name: /Claude 2/ }))
  })

  it('the run stops waiting in both: the grid the person is in keeps the focus, not the one that had it before', async () => {
    const answer = deferred()
    await mountGrids([gridA([chat('w')]), gridB([chat('w')])], { actions: { retryNow: () => answer.promise } })
    const retry = focusIn('g_a', /^Retentar agora/)
    // Disabled while it runs, which takes the focus to <body> in a browser: the first grid still remembers it had it.
    act(() => {
      retry.blur()
      retry.click()
    })
    expect(retry.disabled).toBe(true)
    await flush()
    expect(document.activeElement).toBe(document.body)
    focusIn('g_b', /^Retentar agora/)
    act(() => host.setRows([automationRow('w', 'Esperando')]))
    expect(document.activeElement).toBe(inGrid('g_b').getByRole('heading', { name: 'Esperando' }))
  })

  it('a terminal asked to open does not take the focus after the person left for the other grid', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([chat('c')])])
    act(() => host.setPhone(true))
    act(() => frames.props.get('Deploy').connection.onTerminalClose(1000))
    fireEvent.click(focusIn('g_a', 'Tentar de novo'))
    expect(screen.getByTestId('terminal').dataset.autofocus).toBe('true')
    focusIn('g_b', 'Tirar Revisar da grade')
    expect(screen.getByTestId('terminal').dataset.autofocus).toBe('false')
  })
})

describe('one terminal connected on the whole phone (CA5)', () => {
  const connected = () => screen.queryAllByTestId('terminal').map((node) => node.dataset.label)

  it('crossing 767/768 keeps exactly one, without remounting it', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([terminal('u')])])
    const kept = inGrid('g_a').getByTestId('terminal')
    expect(frames.mounts).toEqual(['Deploy', 'Build'])
    act(() => host.setPhone(true))
    expect(connected()).toEqual(['Deploy'])
    expect(inGrid('g_a').getByTestId('terminal')).toBe(kept)
    expect(frames.mounts).toEqual(['Deploy', 'Build'])
    expect(frames.unmounts).toEqual(['Build'])
    act(() => host.setPhone(false))
    expect(inGrid('g_a').getByTestId('terminal')).toBe(kept)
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
    expect(inGrid('g_a').queryByTestId('terminal')).toBeNull()
    fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Tocar para conectar' }))
    expect(connected()).toEqual(['Build'])
  })

  it('a hidden grid lets go of its terminal, and shown again it waits for a touch', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([terminal('u')])])
    act(() => host.setPhone(true))
    expect(connected()).toEqual(['Deploy'])
    act(() => host.setHiddenId('g_a'))
    expect(connected()).toEqual([])
    act(() => host.setHiddenId(null))
    expect(connected()).toEqual([])
    fireEvent.click(inGrid('g_a').getByRole('button', { name: 'Tocar para conectar' }))
    expect(connected()).toEqual(['Deploy'])
  })

  it('falling to the phone never keeps the terminal of a hidden grid', async () => {
    await mountGrids([gridA([terminal('t')]), gridB([terminal('u')])])
    act(() => host.setHiddenId('g_a'))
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
    await act(async () => { fireEvent.click(inGrid('g_b').getByRole('button', { name: 'Tirar Build da grade' })) })
    expect(connected()).toEqual([])
    act(() => host.setLayouts([first, second]))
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
    act(() => callback([{ isIntersecting: true }]))
    expect(connected()).toEqual([])
  })
})

