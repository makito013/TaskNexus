import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REASON_CODES_WITH_TEXT, WARNING_CODES_WITH_TEXT, denialsOf, lastFailureReason, reasonFor, reasonText, rowWarningText, warningLines } from './runReasons.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ERRORS_PY = path.resolve(HERE, '../../../../../../backend/app/automation/errors.py')

// The codes of a tuple of errors.py. The tuple ends at a `)` that starts a line: a `)` inside a comment (the phase 2
// comment "(ADR-AUT-14)") must not cut the list short, and a code inside a comment is not a code.
function backendCodes(name) {
  const source = readFileSync(ERRORS_PY, 'utf8')
  const block = new RegExp(`${name}\\s*=\\s*\\(([\\s\\S]*?)\\n\\)`).exec(source)
  const code = block[1].replace(/#.*$/gm, '')
  return [...code.matchAll(/"([a-z_]+)"/g)].map((match) => match[1])
}
const backendReasonCodes = () => backendCodes('REASON_CODES')
const backendWarningCodes = () => backendCodes('WARNING_CODES')

describe('runReasons', () => {
  it('has a text for every reason code the backend can answer', () => {
    const codes = backendReasonCodes()
    expect(codes.length).toBeGreaterThan(20)
    expect(codes.filter((code) => !REASON_CODES_WITH_TEXT.includes(code))).toEqual([])
  })

  it('reads the phase 2 codes of the backend list (the parser is not cut short by a comment)', () => {
    expect(backendReasonCodes()).toEqual(expect.arrayContaining(['card_gone', 'card_left_column', 'chain_depth_exceeded', 'chain_rate_limited', 'automation_rate_limited', 'queue_full']))
    // 9 since lot 3.5: `slash_command_unknown` (contract C20); 10 with `conversation_restarted` (card 443); 11 with
    // `start_move_skipped` (card 465)
    expect(backendWarningCodes()).toHaveLength(11)
  })

  it('has a text for every warning code the backend can answer', () => {
    expect(backendWarningCodes().filter((code) => !WARNING_CODES_WITH_TEXT.includes(code))).toEqual([])
  })

  it.each([
    ['card_gone', /card foi removido/],
    ['card_left_column', /card saiu da coluna/],
    ['chain_depth_exceeded', /4ª automação seguida/],
    ['chain_rate_limited', /3 disparos por hora/],
    ['automation_rate_limited', /20 disparos por hora da automação/],
    ['queue_full', /20 execuções esperando/],
  ])('says why a run is skipped: %s', (code, expected) => {
    const reason = reasonFor({ status: 'skipped', failure_kind: code })
    expect(reason.text).toMatch(expected)
    expect(reason.hint).toBeTruthy()
  })

  it('marks the four limits (not the routine skips) as a limit', () => {
    const tones = Object.fromEntries(['card_gone', 'card_left_column', 'chain_depth_exceeded', 'chain_rate_limited', 'automation_rate_limited', 'queue_full'].map((code) => [code, reasonFor({ failure_kind: code }).tone]))
    expect(tones).toEqual({ card_gone: undefined, card_left_column: undefined, chain_depth_exceeded: 'limit', chain_rate_limited: 'limit', automation_rate_limited: 'limit', queue_full: 'limit' })
  })

  it('takes the last failure of a waiting run from its newest attempt', () => {
    const run = { status: 'waiting_retry', failure_kind: null, attempts: [{ error_kind: 'nonzero_exit', exit_code: 3 }] }
    expect(lastFailureReason(run).text).toBe('Terminou com código 3.')
    expect(lastFailureReason({ attempts: [] })).toBeNull()
  })

  it('writes the lines of the warnings, and reads a warning without detail', () => {
    const run = {
      failure_kind: 'process_exited',
      attempt_count: 3,
      warnings: [
        { code: 'retries_exhausted', attempts: 3 },
        { code: 'agent_switched', from: 'a', to: 'b' },
        { code: 'move_skipped', reason: 'not_in_column' },
        { code: 'move_skipped' },
        { code: 'on_finish_failed', step: 'custom' },
        { code: 'on_finish_interrupted' },
        { code: 'on_finish_tools_denied', tools: ['Bash', 'Write'] },
        { code: 'notify_unavailable' },
        { code: 'tools_denied', tools: ['Bash'] },
        { code: 'a_code_nobody_knows' },
      ],
    }
    const lines = warningLines(run, { agentName: (id) => ({ a: 'Claude', b: 'codex' })[id] })
    expect(lines.map((line) => line.text)).toEqual([
      'Tentativas esgotadas (3). Última falha: O processo do agente terminou antes da hora.',
      'Agente trocado de Claude para codex nesta execução.',
      'Mover pulado: o card já tinha saído da coluna.',
      'Mover pulado.',
      'Ao finalizar falhou: comando personalizado.',
      'O servidor reiniciou durante o ao finalizar. O trabalho principal já tinha terminado.',
      'O comando personalizado teve 2 ações negadas.',
      'Não havia aparelho para receber o aviso. O resultado está aqui.',
    ])
    expect(lines.find((line) => line.code === 'on_finish_failed').hint).toMatch(/não foi repetido/)
  })

  it('answers the unknown text for a code it does not know', () => {
    const reason = reasonFor({ failure_kind: 'brand_new_code' })
    expect(reason.text).toMatch(/motivo que não consegui identificar/)
    expect(reasonText('brand_new_code')).toBe(reason.text)
  })

  it('returns null for a run with no failure kind', () => {
    expect(reasonFor({ status: 'succeeded' })).toBeNull()
  })

  it('shows the time the limit resets for a rate limit', () => {
    const reason = reasonFor({ failure_kind: 'rate_limited' }, { attempt: { resets_at: 1700000000 } })
    expect(reason.text).toMatch(/Volta a funcionar às \d{2}:\d{2}/)
  })

  it('lists a denied tool once and cuts a shell command short', () => {
    const run = {
      attempts: [{ permission_denials: ['Bash', 'Bash'] }],
      warnings: [{ code: 'tools_denied', tools: ['Write'] }],
    }
    expect(denialsOf(run).map((item) => item.tool)).toEqual(['Bash', 'Write'])
    const [long] = denialsOf({ attempts: [{ permission_denials: [{ tool_name: 'Bash', target: 'x'.repeat(200) }] }] })
    expect(long.target.length).toBeLessThanOrEqual(40)
  })
})

describe('runReasons, the card folder (lot 3.5)', () => {
  it('names the project of a card without a folder by the registry, the key without a name, and a generic text without a key', () => {
    const named = reasonFor({ failure_kind: 'card_folder_unavailable', project_ref: '.w5/.p52' }, { projectName: () => 'Site' })
    expect(named.text).toBe('O card não tem pasta.')
    expect(named.hint).toBe('Confira na tela Projetos se a pasta “Site” existe e rode de novo.')
    expect(named.tone).toBe('limit')
    expect(reasonFor({ failure_kind: 'card_folder_unavailable', project_ref: 'cliente/site' }).hint).toMatch(/“cliente\/site”/)
    expect(reasonFor({ failure_kind: 'card_folder_unavailable' }).hint).toBe('Confira na tela Projetos se a pasta do card existe.')
  })

  it('says a card left the legacy filter, and the codex trust with the project name', () => {
    expect(reasonFor({ failure_kind: 'card_outside_filter' }).text).toBe('O card não passa mais no filtro desta automação.')
    const trust = reasonFor({ failure_kind: 'codex_project_not_trusted', project_ref: 'cliente/site' }, { projectName: () => 'Site' })
    expect(trust.text).toBe('O codex ainda não confia na pasta “Site”.')
    expect(trust.hint).toBe('Abra o codex nessa pasta uma vez, aceite a confiança e rode de novo.')
    expect(reasonFor({ failure_kind: 'codex_project_not_trusted' }).text).toBe('O codex ainda não confia nesta pasta.')
  })

  it('keeps a text for the old card_out_of_scope runs', () => {
    expect(REASON_CODES_WITH_TEXT).toEqual(expect.arrayContaining(['card_out_of_scope', 'card_folder_unavailable', 'card_outside_filter']))
    expect(reasonText('card_out_of_scope')).toBe('O card está fora do escopo desta automação.')
  })
})

describe('runReasons, a slash command nobody has (lot 3.5, F2)', () => {
  it('names the command and its step, and points to the chat', () => {
    const lines = warningLines({
      warnings: [
        { code: 'slash_command_unknown', command: 'nao-existe', step: 'main' },
        { code: 'slash_command_unknown', command: 'outro', step: 'custom' },
        { code: 'slash_command_unknown' },
      ],
    })
    expect(lines.map((line) => line.text)).toEqual([
      'O comando /nao-existe não foi encontrado. O agente recebeu o texto como está.',
      'O comando /outro do ao finalizar não foi encontrado. O agente recebeu o texto como está.',
      'Um comando não foi encontrado. O agente recebeu o texto como está.',
    ])
    for (const line of lines) {
      expect([line.hint, line.action, line.tone]).toEqual(['Confira no chat se ele entendeu.', 'edit_automation', 'limit'])
    }
  })

  it('cuts a long command name to 64 characters', () => {
    const [line] = warningLines({ warnings: [{ code: 'slash_command_unknown', command: 'x'.repeat(200), step: 'main' }] })
    expect(line.text).toContain(`/${'x'.repeat(64)} não`)
  })
})

describe('runReasons, the short warning of a monitor row', () => {
  it('maps tools_denied and slash_command_unknown and falls back to "com avisos"', () => {
    expect(rowWarningText('tools_denied').short).toBe('ações negadas')
    expect(rowWarningText('slash_command_unknown').short).toBe('comando não encontrado')
    for (const code of ['move_skipped', 'constructor', null]) {
      expect(rowWarningText(code)).toEqual({ short: 'com avisos', title: 'A execução terminou com avisos. Abra o painel para ver.' })
    }
  })
})

describe('runReasons: a run skipped after it already tried', () => {
  const STALE = /antes de a execução abrir|Nada foi feito/

  it.each([
    ['card_gone', /card foi removido antes da nova tentativa/],
    ['card_left_column', /card saiu da coluna antes da nova tentativa/],
    ['card_done', /card foi concluído antes da nova tentativa/],
    ['due_date_changed', /prazo do card mudou antes da nova tentativa/],
    ['due_date_removed', /prazo do card foi removido antes da nova tentativa/],
  ])('does not say it never opened: %s', (code, expected) => {
    const run = { status: 'skipped', failure_kind: code, attempt_count: 1 }
    const reason = reasonFor(run)

    expect(reason.text).toMatch(expected)
    expect(reason.text).toContain('não foi retomada')
    expect(`${reason.text} ${reason.hint ?? ''}`).not.toMatch(STALE)
    expect(reasonText(code, { attemptCount: 1 })).toBe(reason.text)
  })

  it.each(['card_gone', 'card_left_column', 'due_date_changed', 'due_date_removed'])('keeps the text of a run that never tried: %s', (code) => {
    const reason = reasonFor({ status: 'skipped', failure_kind: code, attempt_count: 0 })

    expect(reason.text).toContain('antes de a execução abrir')
    expect(reason.hint).toContain('Nada foi feito')
    expect(reasonText(code)).toBe(reason.text)
  })
})

describe('the warnings of the card moves (card 465)', () => {
  it.each([
    ['not_in_column', 'O card não foi movido ao iniciar: o card já tinha saído da coluna.'],
    ['column_gone', 'O card não foi movido ao iniciar: a coluna de destino não existe mais.'],
    ['step_failed', 'O card não foi movido ao iniciar: não foi possível mover o card.'],
    ['unavailable', 'O card não foi movido ao iniciar: o Board não estava disponível.'],
    ['a_reason_nobody_knows', 'O card não foi movido ao iniciar.'],
  ])('says why the card was not moved when the work began: %s', (reason, text) => {
    const [line] = warningLines({ warnings: [{ code: 'start_move_skipped', reason }] })
    expect(line.text).toBe(text)
  })

  it('never says that the main work ended normally in a run that failed', () => {
    const warnings = [{ code: 'on_finish_failed', step: 'move', reason: 'step_failed' }]
    expect(warningLines({ status: 'failed', warnings })[0].hint).toBeNull()
    expect(warningLines({ status: 'interrupted', warnings })[0].hint).toBeNull()
    expect(warningLines({ status: 'succeeded', warnings })[0].hint).toMatch(/terminou normalmente/)
  })
})

describe('the reasons and warnings of a run that resumes its chat (card 443)', () => {
  it.each([
    ['limit_wait_expired', 'Espera pelo limite de uso do Claude encerrada: o prazo é de 8 dias.'],
    ['chat_busy_expired', 'Espera encerrada: o prazo de 8 dias venceu com a conversa ainda ocupada.'],
  ])('says why %s ended the run and points at the chat', (code, text) => {
    const reason = reasonFor({ status: 'failed', failure_kind: code })
    expect(reason).toEqual({ text, hint: 'O que já foi feito não é desfeito.', action: 'open_chat' })
  })

  it.each([
    ['resume_unavailable', 'o chat anterior não estava mais disponível'],
    ['resume_failed', 'não deu para retomar o chat anterior'],
    ['resume_rejected', 'o chat anterior não aceitou continuar'],
    ['something_new', 'não deu para continuar o chat anterior'],
  ])('tells why the run left its chat (%s)', (code, motive) => {
    const [line] = warningLines({ warnings: [{ code: 'conversation_restarted', reason: code }] })
    expect(line.text).toBe(`A execução passou para um chat novo, com o comando original: ${motive}.`)
    expect(line.tone).toBeNull()
  })

  it('takes the last failure from the last attempt that reached the agent', () => {
    const run = {
      status: 'waiting_retry',
      attempts: [{ status: 'failed', error_kind: 'process_exited' }, { status: 'abandoned', error_kind: 'conversation_busy' }],
    }
    expect(lastFailureReason(run).text).toBe('O processo do agente terminou antes da hora.')
  })

  it('does not say a run that still waits was not resumed after a restart', () => {
    const attempts = [{ status: 'failed', error_kind: 'server_restart' }]
    expect(lastFailureReason({ status: 'waiting_retry', attempts }).text).toBe('O servidor reiniciou durante a execução.')
    expect(reasonFor({ status: 'interrupted', failure_kind: 'server_restart' }).text).toContain('Ela não foi retomada.')
  })
})
