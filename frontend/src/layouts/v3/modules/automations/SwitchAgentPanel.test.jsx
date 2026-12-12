import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import SwitchAgentPanel from './SwitchAgentPanel.jsx'
import { automation, waitingRun } from './automationsFixtures.js'

vi.mock('../../../../services/automationsApi.js', () => ({ automationsApi: { fetchAgentOptions: vi.fn() } }))
const { automationsApi } = await import('../../../../services/automationsApi.js')

const OPTIONS = {
  agents: [
    { id: 'claude-main', name: 'Claude', kind: 'claude', current: true, compatible: true },
    { id: 'claude-podesubir', name: 'Claude 2', kind: 'claude', current: false, compatible: true },
    { id: 'codex', name: 'codex', kind: 'codex', current: false, compatible: false, reason: 'capability_unsupported', field: 'allowed_tools' },
    { id: 'pwsh', name: 'terminal', kind: 'terminal', current: false, compatible: false, reason: 'capability_unsupported' },
  ],
}

beforeEach(() => {
  automationsApi.fetchAgentOptions.mockReset()
  automationsApi.fetchAgentOptions.mockResolvedValue(OPTIONS)
})
afterEach(() => cleanup())

function setup({ switchAgent = vi.fn().mockResolvedValue({}) } = {}) {
  const props = { run: waitingRun(), switchAgent, onClose: vi.fn(), onSwitched: vi.fn(), onGone: vi.fn() }
  render(<SwitchAgentPanel {...props} />)
  return props
}

describe('SwitchAgentPanel', () => {
  it('incompatible options disabled with server reason', async () => {
    setup()
    await screen.findByRole('radio', { name: /Claude 2/ })
    const codex = screen.getByRole('radio', { name: /codex/ })
    expect(codex.disabled).toBe(true)
    expect(screen.getByText('não aceita a lista de ferramentas desta execução')).toBeTruthy()
    expect(screen.getByRole('radio', { name: /terminal/ }).disabled).toBe(true)
    expect(screen.getByText('o terminal não troca para outro tipo')).toBeTruthy()
    expect(screen.getByRole('radio', { name: /Claude \(Claude\) \(atual\)|Claude \(atual\)/ }).disabled).toBe(true)
  })

  it('does not switch until a compatible agent is chosen, then switches that one', async () => {
    const props = setup()
    await screen.findByRole('radio', { name: /Claude 2/ })
    fireEvent.click(screen.getByRole('button', { name: 'Trocar agente' }))
    expect(props.switchAgent).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Trocar agente' }))
    await waitFor(() => expect(props.switchAgent).toHaveBeenCalledWith('run-wait', 'claude-podesubir'))
    await waitFor(() => expect(props.onSwitched).toHaveBeenCalledWith(expect.objectContaining({ id: 'claude-podesubir' })))
  })

  it('422 stays inside panel', async () => {
    const refusal = Object.assign(new Error('x'), { status: 422, code: 'capability_unsupported', field: 'allowed_tools' })
    const props = setup({ switchAgent: vi.fn().mockRejectedValue(refusal) })
    fireEvent.click(await screen.findByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Trocar agente' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/não aceita a lista de ferramentas/)
    expect(props.onClose).not.toHaveBeenCalled()
    expect(props.onSwitched).not.toHaveBeenCalled()
    expect(screen.getByRole('group', { name: 'Trocar o agente desta execução' })).toBeTruthy()
  })

  it('tells the run is no longer waiting on 409', async () => {
    const props = setup({ switchAgent: vi.fn().mockRejectedValue(Object.assign(new Error('x'), { status: 409, code: 'run_not_waiting' })) })
    fireEvent.click(await screen.findByRole('radio', { name: /Claude 2/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Trocar agente' }))
    await waitFor(() => expect(props.onGone).toHaveBeenCalled())
  })

  it('escape closes and restores focus', async () => {
    const data = {
      automations: { automations: [automation()] },
      runs: { cancel: vi.fn(), refetch: vi.fn(), retryNow: vi.fn(), switchAgent: vi.fn(), ack: vi.fn(), runs: [] },
      go: vi.fn(), openRunNow: vi.fn(), toast: { push: vi.fn() },
    }
    render(<AutomationsProvider value={data}><ul><RunRow run={waitingRun()} /></ul></AutomationsProvider>)
    const toggle = screen.getByRole('button', { name: /Trocar o agente da execução/ })
    fireEvent.click(toggle)
    const panel = await screen.findByRole('group', { name: 'Trocar o agente desta execução' })
    await screen.findByRole('radio', { name: /Claude 2/ })
    fireEvent.keyDown(panel, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Trocar o agente desta execução' })).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(toggle))
  })

  it('shows the failure to read the agents and tries again', async () => {
    automationsApi.fetchAgentOptions.mockRejectedValueOnce(new Error('down'))
    setup()
    await screen.findByText(/Não consegui ler os agentes/)
    fireEvent.click(screen.getByRole('button', { name: 'Tentar de novo' }))
    await screen.findByRole('radio', { name: /Claude 2/ })
  })

  it('keeps the current agent by the name of the button', async () => {
    const props = setup()
    await screen.findByRole('radio', { name: /Claude 2/ })
    fireEvent.click(screen.getByRole('button', { name: /^Manter Claude/ }))
    expect(props.onClose).toHaveBeenCalled()
  })
})
