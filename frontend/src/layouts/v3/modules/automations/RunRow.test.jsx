import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react'
import { installDialogElementStub } from '../../../../test/dialogElementStub.js'
import { AutomationsProvider } from './AutomationsContext.jsx'
import RunRow from './RunRow.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { automation, eventAutomation, limitWaitRun, run, waitingRun } from './automationsFixtures.js'

installDialogElementStub()
afterEach(() => cleanup())

function setup(item, { cancel = vi.fn().mockResolvedValue({}), props = {}, extra = {}, automations = [automation()], otherRuns = [] } = {}) {
  const data = {
    automations: { automations },
    runs: { cancel, refetch: vi.fn(), retryNow: vi.fn().mockResolvedValue({}), switchAgent: vi.fn().mockResolvedValue({}), ack: vi.fn().mockResolvedValue(null), runs: otherRuns, ...extra },
    go: vi.fn(),
    openRunNow: vi.fn(),
    toast: { push: vi.fn() },
  }
  render(<AutomationsProvider value={data}><ul><RunRow run={item} {...props} /></ul></AutomationsProvider>)
  return data
}

describe('RunRow', () => {
  it('cancels a queued run directly', async () => {
    const data = setup(run({ status: 'queued' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(data.runs.cancel).toHaveBeenCalledWith('run-1'))
    expect(document.querySelector('dialog')).toBeNull()
  })

  it('asks for confirmation before it cancels a running run', async () => {
    const data = setup(run({ status: 'running', started_at: 1765300110 }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(data.runs.cancel).not.toHaveBeenCalled()
    expect(screen.getByText('Cancelar esta execução?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar execução' }))
    await waitFor(() => expect(data.runs.cancel).toHaveBeenCalledWith('run-1'))
  })

  it('offers no cancel for an ended run', () => {
    setup(run({ status: 'succeeded', ended_at: 1765300200 }))
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull()
  })

  it('opens the list of what was denied for a run that ended with warnings', () => {
    setup(run({ status: 'succeeded_with_warnings', attempts: [{ permission_denials: ['Bash'] }] }))
    expect(screen.getByRole('list', { name: 'O que foi negado' }).textContent).toContain('Bash')
  })

  it('hides the denied block when no tool was denied', () => {
    // Lot 3.5 (F2): "com avisos" may come from a slash command nobody has, with nothing denied.
    setup(run({
      status: 'succeeded_with_warnings', attempts: [{ permission_denials: [] }],
      warnings: [{ code: 'slash_command_unknown', command: 'nao-existe', step: 'main' }],
    }))
    expect(screen.queryByRole('list', { name: 'O que foi negado' })).toBeNull()
    expect(screen.getByText('O comando /nao-existe não foi encontrado. O agente recebeu o texto como está.')).toBeTruthy()
  })

  it('writes the reason of a failed run and links to edit the automation', () => {
    const data = setup(run({ status: 'failed', failure_kind: 'command_not_found', automation_snapshot: { command: '/missing 1' } }))
    expect(screen.getByText(/O comando \/missing não existe/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Editar a automação' }))
    expect(data.go).toHaveBeenCalledWith('/automations/7')
  })

  it('opens the Dashboard on the panel of the run', () => {
    const data = setup(run())
    fireEvent.click(screen.getByRole('button', { name: 'Ver no Dashboard' }))
    expect(data.go).toHaveBeenCalledWith('/home?run=run-1')
  })

  it('runs a failed card run again with its card', () => {
    const data = setup(run({ status: 'failed', failure_kind: 'timeout' }))
    fireEvent.click(screen.getByRole('button', { name: 'Rodar de novo' }))
    expect(data.openRunNow).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }), { cardId: 132, card: { id: 132, title: 'Corrigir login' } })
  })

  it('cuts a long card label with an ellipsis and keeps the whole label in title and aria-label', () => {
    const longTitle = 'Corrigir login no Safari quando a sessão expira no meio do formulário de pagamento'
    setup(run({ card: { id: 405, title: longTitle } }))
    const chip = document.querySelector('.v3-auto-run__card')
    expect(chip.getAttribute('title')).toContain(longTitle)
    expect(chip.getAttribute('aria-label')).toBe(chip.getAttribute('title'))
    expect(chip.querySelector('.v3-auto-run__card-text').textContent).toBe(chip.getAttribute('title'))
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'Automations.css'), 'utf8')
    expect(css).toMatch(/\.v3-auto-run__card\s*\{[^}]*max-width:\s*100%[^}]*min-width:\s*0/)
    expect(css).toMatch(/\.v3-auto-run__card-text\s*\{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/)
  })

  describe('triage (card 414)', () => {
    const notice = (extra = {}) => run({ status: 'succeeded', attention_at: 1765300300, ended_at: 1765300300, ...extra })

    it('offers the two choices, named after the run, only in the mode of the tab "Pedem atenção"', () => {
      const onTriage = vi.fn()
      const item = notice()
      setup(item, { props: { triageMode: 'attention', autoAck: false, onTriage } })
      const group = screen.getByRole('group', { name: 'Triagem desta execução' })
      expect([...group.querySelectorAll('button')].map((node) => node.textContent)).toEqual(['Marcar como concluída', 'Marcar como erro'])
      expect(screen.queryByRole('button', { name: 'Marcar como vista' })).toBeNull()
      expect(screen.getByText('Pede sua atenção')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /^Marcar como concluída: Revisar card, \d{2}:\d{2}$/ }))
      expect(onTriage).toHaveBeenCalledWith(item, 'done')
      fireEvent.click(screen.getByRole('button', { name: /^Marcar como erro: / }))
      expect(onTriage).toHaveBeenLastCalledWith(item, 'error')
      cleanup()
      setup(notice())
      expect(screen.queryByRole('group', { name: 'Triagem desta execução' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Marcar como vista' })).toBeTruthy()
    })

    it('has a place for more actions in the group', () => {
      setup(notice(), { props: { triageMode: 'attention', onTriage: vi.fn(), extraActions: <button type="button">Extra</button> } })
      expect(screen.getByRole('group', { name: 'Triagem desta execução' }).textContent).toContain('Extra')
    })

    it('without autoAck, seeing the run does not clear the notice', () => {
      const data = setup(notice({ attempts: [{ chat_session_key: 'p::c1' }] }), { props: { autoAck: false } })
      for (const name of ['Detalhes', 'Abrir chat', 'Ver no Dashboard']) fireEvent.click(screen.getByRole('button', { name }))
      expect(data.runs.ack).not.toHaveBeenCalled()
    })

    it.each([['done', 'concluída'], ['error', 'erro']])('says it was marked as %s, with the way back', (triage, word) => {
      const onUntriage = vi.fn()
      const item = run({ status: 'succeeded_with_warnings', triage, triaged_at: 1765300900 })
      setup(item, { props: { onUntriage } })
      expect(screen.getByText(`Marcada por você como ${word}`)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: /^Voltar para Pedem atenção/ }))
      expect(onUntriage).toHaveBeenCalledWith(item)
    })

    it('a run the migration triaged (no triaged_at) is a common row', () => {
      setup(run({ status: 'succeeded_with_warnings', triage: 'done', triaged_at: null }), { props: { onUntriage: vi.fn() } })
      expect(screen.queryByText(/Marcada por você/)).toBeNull()
      expect(screen.queryByRole('button', { name: /Voltar para/ })).toBeNull()
    })

    it('tells the list when an action went through or found the run in another state, not when the network failed', async () => {
      const onChanged = vi.fn()
      const cancel = vi.fn().mockResolvedValueOnce({})
        .mockRejectedValueOnce(Object.assign(new Error('x'), { status: 409, code: 'run_already_finished' }))
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      const data = setup(run({ status: 'queued' }), { cancel, props: { onChanged } })
      const click = () => fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
      click()
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Cancelar' }).disabled).toBe(false))
      click()
      await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Cancelar' }).disabled).toBe(false))
      click()
      await waitFor(() => expect(data.toast.push).toHaveBeenLastCalledWith({ text: 'Não consegui cancelar a execução.', kind: 'error' }))
      expect(onChanged).toHaveBeenCalledTimes(2)
    })
  })

  describe('phase 2', () => {
    afterEach(() => vi.useRealTimers())

    it('waiting row shows attempt n of m and absolute plus relative time', () => {
      vi.useFakeTimers({ now: new Date(1765302400 * 1000) })
      setup(waitingRun())
      expect(screen.getByText(/^Tentativa 2 de 3 às \d{2}:\d{2} · em 10 min$/)).toBeTruthy()
      expect(screen.getByText('Última falha: O processo do agente terminou antes da hora.')).toBeTruthy()
    })

    it('moves the relative time on every 30 seconds without announcing it', () => {
      vi.useFakeTimers({ now: new Date(1765302400 * 1000) })
      setup(waitingRun())
      expect(screen.getByText(/em 10 min$/)).toBeTruthy()
      act(() => { vi.advanceTimersByTime(5 * 60 * 1000) })
      expect(screen.getByText(/em 5 min$/)).toBeTruthy()
      expect(document.querySelector('[aria-live]')).toBeNull()
    })

    it('three actions only in waiting_retry', () => {
      setup(waitingRun())
      expect(screen.getByRole('button', { name: /Retentar agora a execução de Revisar card para o card #132/ })).toBeTruthy()
      expect(screen.getByRole('button', { name: /Trocar o agente da execução/ })).toBeTruthy()
      expect(screen.getByRole('button', { name: /Cancelar a espera da execução/ })).toBeTruthy()
      cleanup()
      for (const status of ['queued', 'running', 'failed', 'skipped', 'succeeded']) {
        setup(run({ status, failure_kind: status === 'skipped' ? 'card_left_column' : null }))
        expect(screen.queryByRole('button', { name: /Retentar agora/ })).toBeNull()
        expect(screen.queryByRole('button', { name: /Trocar o agente/ })).toBeNull()
        cleanup()
      }
    })

    it('retry now updates row without reload', async () => {
      const data = setup(waitingRun())
      fireEvent.click(screen.getByRole('button', { name: /Retentar agora/ }))
      await waitFor(() => expect(data.runs.retryNow).toHaveBeenCalledWith('run-wait'))
      await waitFor(() => expect(data.toast.push).toHaveBeenCalledWith({ text: 'Entrou na fila. Roda assim que houver vaga.', kind: 'info' }))
      expect(data.runs.refetch).not.toHaveBeenCalled()
    })

    it('cancel waiting has no dialog', async () => {
      const data = setup(waitingRun())
      fireEvent.click(screen.getByRole('button', { name: /Cancelar a espera/ }))
      await waitFor(() => expect(data.runs.cancel).toHaveBeenCalledWith('run-wait'))
      expect(document.querySelector('dialog')).toBeNull()
      await waitFor(() => expect(data.toast.push).toHaveBeenCalledWith({ text: 'Espera cancelada.', kind: 'info' }))
    })

    it('409 shows toast and refetches', async () => {
      const retryNow = vi.fn().mockRejectedValue(Object.assign(new Error('x'), { status: 409, code: 'run_not_waiting' }))
      const data = setup(waitingRun(), { extra: { retryNow } })
      fireEvent.click(screen.getByRole('button', { name: /Retentar agora/ }))
      await waitFor(() => expect(data.toast.push).toHaveBeenCalledWith({ text: 'Esta execução já não está em espera.', kind: 'info' }))
    })

    it('says a network failure of an action and keeps the row', async () => {
      const cancel = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
      const data = setup(waitingRun(), { cancel })
      fireEvent.click(screen.getByRole('button', { name: /Cancelar a espera/ }))
      await waitFor(() => expect(data.toast.push).toHaveBeenCalledWith({ text: 'Não consegui cancelar. Tente de novo.', kind: 'error' }))
      expect(screen.getByRole('button', { name: /Retentar agora/ }).disabled).toBe(false)
    })

    it.each([
      ['card_gone', /O card foi removido antes de a execução abrir/, false],
      ['card_left_column', /O card saiu da coluna antes de a execução abrir/, false],
      ['chain_depth_exceeded', /Cadeia parada: esta seria a 4ª automação seguida/, true],
      ['chain_rate_limited', /Limite de 3 disparos por hora para este card nesta automação/, true],
      ['queue_full', /Fila cheia: esta automação já tem 20 execuções esperando/, true],
    ])('skipped shows reason text for each new code: %s', (code, text, limit) => {
      setup(run({ status: 'skipped', failure_kind: code, parent_run_id: code === 'chain_depth_exceeded' ? 'parent-1' : null, chain_depth: 3 }))
      expect(screen.getByText(text)).toBeTruthy()
      expect(Boolean(document.querySelector('.v3-auto-run__limit'))).toBe(limit)
      expect(screen.queryByRole('button', { name: 'Ver no Dashboard' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull()
    })

    it('says how many times a skip repeated in the last hour', () => {
      setup(run({ status: 'skipped', failure_kind: 'chain_rate_limited', repeat_count: 4 }))
      expect(screen.getByText(/5 vezes na última hora/)).toBeTruthy()
    })

    it('shows how many times a blocked scheduled run was refused', () => {
      setup(run({ status: 'failed', trigger_source: 'schedule', failure_kind: 'model_not_allowed', repeat_count: 2 }))
      expect(screen.getByText(/ · bloqueada 3 vezes/)).toBeTruthy()
      expect(screen.queryByText(/na última hora/)).toBeNull()
      cleanup()
      setup(run({ status: 'failed', trigger_source: 'schedule', failure_kind: 'model_not_allowed', repeat_count: 0 }))
      expect(screen.queryByText(/bloqueada/)).toBeNull()
      cleanup()
      setup(run({ status: 'failed', trigger_source: 'schedule', failure_kind: 'folder_unavailable', repeat_count: 2 }))
      expect(screen.queryByText(/bloqueada/)).toBeNull()
    })

    it('a grouped failed row says "última há X" from ended_at, never "na fila há X"', () => {
      const now = Math.floor(Date.now() / 1000)
      setup(run({
        status: 'failed', trigger_source: 'schedule', failure_kind: 'model_not_allowed', repeat_count: 2,
        started_at: null, queued_at: now - 7200, ended_at: now - 300,
      }))
      expect(screen.getByText(/ · última há 5 min/)).toBeTruthy()
      expect(screen.queryByText(/na fila/)).toBeNull()
    })

    it('a failed row without grouping keeps its start time wording', () => {
      const now = Math.floor(Date.now() / 1000)
      setup(run({ status: 'failed', failure_kind: 'folder_unavailable', repeat_count: 0, started_at: null, queued_at: now - 600, ended_at: now - 300 }))
      expect(screen.getByText(/ · na fila há 10 min/)).toBeTruthy()
      expect(screen.queryByText(/última/)).toBeNull()
    })

    it('keeps the skipped wording for skipped rows', () => {
      setup(run({ status: 'skipped', failure_kind: 'model_not_allowed', repeat_count: 2 }))
      expect(screen.getByText(/ · 3 vezes na última hora/)).toBeTruthy()
      expect(screen.queryByText(/bloqueada/)).toBeNull()
    })

    it('chain chip only with parent', () => {
      setup(run({ trigger_source: 'card_event', chain_depth: 0 }))
      expect(screen.queryByText(/Cadeia/)).toBeNull()
      cleanup()
      setup(run({ trigger_source: 'card_event', chain_depth: 1, parent_run_id: 'p1' }), { otherRuns: [{ id: 'p1', automation_name: 'Triagem' }] })
      expect(screen.getByText('Cadeia 2 de 3')).toBeTruthy()
      expect(screen.getByText(/Disparada pela execução de Triagem/)).toBeTruthy()
    })

    it('says where an event run came from', () => {
      setup(run({ trigger_source: 'card_event', trigger_detail: { event: 'entered_column', from_column: 'doing', to_column: 'review' } }), { })
      expect(screen.getByText(/Automático · Entrou na coluna review · card #132/)).toBeTruthy()
    })

    it('attention chip and mark as seen calls ack', async () => {
      const data = setup(run({ status: 'succeeded', attention_at: 1765300300, ended_at: 1765300300 }))
      expect(screen.getByText('Pede sua atenção')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Marcar como vista' }))
      // Not a failure: there is nothing to mark as seen on this device.
      await waitFor(() => expect(data.runs.ack).toHaveBeenCalledWith('run-1', undefined))
    })

    it('sends the end of a failed run along with the ack, and tells when it does not go through', async () => {
      const data = setup(
        run({ status: 'failed', attention_at: 1765300300, ended_at: 1765300200 }),
        { extra: { ack: vi.fn().mockRejectedValue(new Error('down')) } },
      )
      fireEvent.click(screen.getByRole('button', { name: 'Marcar como vista' }))
      expect(data.runs.ack).toHaveBeenCalledWith('run-1', 1765300200)
      await waitFor(() => expect(data.toast.push).toHaveBeenCalledWith({ text: 'Não consegui marcar como vista.', kind: 'error' }))
    })

    it('clears the notice when the detail is opened', async () => {
      const data = setup(run({ status: 'succeeded', attention_at: 1765300300, ended_at: 1765300300 }))
      fireEvent.click(screen.getByRole('button', { name: 'Detalhes' }))
      await waitFor(() => expect(data.runs.ack).toHaveBeenCalledTimes(1))
    })

    it('never asks for attention for a skipped run', () => {
      setup(run({ status: 'skipped', failure_kind: 'queue_full', attention_at: 1765300300 }))
      expect(screen.queryByText('Pede sua atenção')).toBeNull()
    })

    it('final step cancel asks confirmation', async () => {
      const data = setup(run({ status: 'running', started_at: 1765300110, main_outcome: 'succeeded', on_finish_state: 'running' }))
      expect(screen.getByText(/Trabalho principal: concluído\. Ao finalizar: em andamento/)).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar o passo final' }))
      expect(data.runs.cancel).not.toHaveBeenCalled()
      expect(screen.getByText('Cancelar o ao finalizar?')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Cancelar o passo' }))
      await waitFor(() => expect(data.runs.cancel).toHaveBeenCalledWith('run-1'))
    })

    it('writes the warnings of the run in view, not hidden in the detail', () => {
      setup(run({
        status: 'succeeded',
        warnings: [{ code: 'move_skipped', reason: 'not_in_column' }, { code: 'on_finish_failed', step: 'custom' }, { code: 'notify_unavailable' }],
      }))
      const list = screen.getByRole('list', { name: 'Avisos' })
      expect(list.textContent).toMatch(/Mover pulado: o card já tinha saído da coluna\./)
      expect(list.textContent).toMatch(/Ao finalizar falhou: comando personalizado\./)
      expect(list.textContent).toMatch(/Não havia aparelho para receber o aviso/)
    })

    it('shows the exhausted retries with the last failure and a way to edit', () => {
      const data = setup(run({ status: 'failed', failure_kind: 'process_exited', attempt_count: 3, warnings: [{ code: 'retries_exhausted', attempts: 3 }] }))
      expect(screen.getByText(/Tentativas esgotadas \(3\)\. Última falha: O processo do agente terminou antes da hora\./)).toBeTruthy()
      expect(screen.queryAllByText(/O processo do agente terminou antes da hora/)).toHaveLength(1)
      fireEvent.click(screen.getByRole('button', { name: 'Editar a automação' }))
      expect(data.go).toHaveBeenCalledWith('/automations/7')
    })

    it('lists what the final step did in the detail', () => {
      // The rows come from the run's own snapshot, not from the automation as it is now.
      setup(run({ status: 'succeeded', warnings: [{ code: 'move_skipped', reason: 'card_gone' }], on_finish: { notify: true, move_to_column: 'teste' } }), {
        automations: [eventAutomation({ id: 7, on_finish: {} })],
      })
      fireEvent.click(screen.getByRole('button', { name: 'Detalhes' }))
      const block = screen.getByLabelText('Ao finalizar')
      expect(block.textContent).toMatch(/Avisar.*feito/)
      expect(block.textContent).toMatch(/Mover o card.*pulado: o card foi removido/)
    })

    it('says the version of the automation a waiting run keeps', () => {
      setup(waitingRun())
      fireEvent.click(screen.getByRole('button', { name: 'Detalhes' }))
      expect(screen.getByText(/Roda a versão da automação de .* Editar a automação só vale para disparos novos/)).toBeTruthy()
    })
  })
})

describe('RunRow while it waits (card 443)', () => {
  afterEach(() => vi.useRealTimers())

  const text = () => document.querySelector('.v3-auto-run__wait').textContent

  it('says a retry goes on in the same chat and counts the tries really spent', () => {
    setup(waitingRun({ attempt_count: 3, tries_used: 1, limit_waits: 2, resumes_chat: true }))
    expect(screen.getByText('Última falha: O processo do agente terminou antes da hora. Continua no mesmo chat.')).toBeTruthy()
    expect(screen.getByText(/^Tentativa 2 de 3/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Detalhes' }))
    expect(screen.getByText('Tentativas').nextSibling.textContent).toBe('1')
    expect(screen.getByText('Esperas pelo limite').nextSibling.textContent).toBe('2')
  })

  it('shows a wait for the usage limit with no try counter and no last failure', () => {
    vi.useFakeTimers({ now: new Date(1765302400 * 1000) })
    setup(limitWaitRun())
    expect(text()).toMatch(/^Aguardando o limite de uso do Claude\. Continua .+ às \d{2}:\d{2}.* · em 10 min/)
    expect(text()).toContain('No mesmo chat. Esta espera não gasta tentativa.')
    expect(text()).not.toMatch(/Tentativa |Última falha|chat novo|do zero/)
  })

  it('says a new chat only when there is none to go on in, and no relative time a day or more ahead', () => {
    vi.useFakeTimers({ now: new Date(1765302400 * 1000) })
    setup(limitWaitRun({ resumes_chat: false, next_attempt_at: 1765302400 + 3 * 86400 }))
    expect(text()).toContain('Em um chat novo. Esta espera não gasta tentativa.')
    expect(text()).not.toContain(' · em ')
  })

  const restarted = [{ code: 'conversation_restarted', reason: 'resume_unavailable' }]

  it('does not call the new chat of a restarted run the same chat after a failure', () => {
    setup(waitingRun({ resumes_chat: true, warnings: restarted }))
    expect(text()).toContain('Continua no chat novo.')
    expect(text()).not.toContain('mesmo chat')
  })

  it('does not call the new chat of a restarted run the same chat while it waits for the limit', () => {
    setup(limitWaitRun({ resumes_chat: true, warnings: restarted }))
    expect(text()).toContain('No chat novo. Esta espera não gasta tentativa.')
    expect(text()).not.toContain('mesmo chat')
  })

  it('says only that the conversation is busy, even after a limit', () => {
    setup(limitWaitRun({ waiting_for_chat: true }))
    expect(text()).toBe('Esperando a conversa ficar livre.')
  })

  it('opens the last chat the server names, even if the newest attempt has none', () => {
    const data = setup(waitingRun({ chat_session_key: 'chat-9' }))
    fireEvent.click(screen.getByRole('button', { name: 'Abrir chat' }))
    expect(data.go).toHaveBeenCalledWith(chatPath('chat-9'))
  })
})
