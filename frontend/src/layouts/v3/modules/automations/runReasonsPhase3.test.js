import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REASON_CODES_WITH_TEXT, formatClock, lastFailureReason, reasonFor, reasonText } from './runReasons.js'
import { noteServerZone, resetServerClock } from './serverClock.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ERRORS_PY = path.resolve(HERE, '../../../../../../backend/app/automation/errors.py')

function backendReasonCodes() {
  const source = readFileSync(ERRORS_PY, 'utf8')
  const block = /REASON_CODES\s*=\s*\(([\s\S]*?)\n\)/.exec(source)
  return [...block[1].replace(/#.*$/gm, '').matchAll(/"([a-z_]+)"/g)].map((match) => match[1])
}

const PHASE_3_CODES = ['schedule_missed', 'schedule_skipped_missed', 'previous_run_active', 'due_date_changed', 'due_date_removed', 'timezone_unavailable']

describe('parity of the reasons with REASON_CODES of the backend', () => {
  it('the backend list holds the six phase 3 codes (the parser still reads past the new comment)', () => {
    expect(backendReasonCodes()).toEqual(expect.arrayContaining(PHASE_3_CODES))
  })

  it('every code of the backend has a text of its own, never the "unknown" one', () => {
    const unknown = reasonText('no_such_code_at_all')
    for (const code of backendReasonCodes()) expect(reasonText(code), code).not.toBe(unknown)
  })

  it('the screen holds no code the backend does not know (a dead entry hides a rename)', () => {
    const backend = new Set(backendReasonCodes())
    expect(REASON_CODES_WITH_TEXT.filter((code) => !backend.has(code))).toEqual([])
  })

  it('has no duplicate code on either side', () => {
    expect(new Set(backendReasonCodes()).size).toBe(backendReasonCodes().length)
  })
})

describe('the six phase 3 reasons', () => {
  beforeEach(() => noteServerZone('America/Sao_Paulo'))
  afterEach(resetServerClock)

  it.each([
    ['schedule_missed', /Disparo perdido: o servidor estava desligado e passou de 24 h do horário\./, null],
    ['schedule_skipped_missed', /Pular perdidos/, 'edit_automation'],
    ['previous_run_active', /A execução anterior ainda não terminou\./, 'view_run'],
    ['due_date_changed', /O prazo do card mudou/, null],
    ['due_date_removed', /O prazo do card foi removido/, null],
    ['timezone_unavailable', /sem fuso horário/, 'edit_automation'],
  ])('%s says it in words and carries its action', (code, text, action) => {
    const reason = reasonFor({ id: 'r', failure_kind: code })
    expect(reason.text).toMatch(text)
    expect(reason.action).toBe(action)
    expect(reason.text).not.toMatch(/Falhou por um motivo que não consegui identificar/)
  })

  it('every one of them says nothing happened or what to do, never leaves the person with a bare code', () => {
    for (const code of PHASE_3_CODES) {
      const reason = reasonFor({ id: 'r', failure_kind: code })
      expect(reason.text.length, code).toBeGreaterThan(20)
      expect(`${reason.text} ${reason.hint ?? ''}`, code).not.toContain(code)
    }
  })

  it('schedule_missed of a before_due occurrence that waited for the queue does not claim the server was off', () => {
    const reason = reasonFor({ id: 'r', failure_kind: 'schedule_missed', trigger_detail: { pending: true } })
    expect(reason.text).toBe('Esperou vaga na fila por mais de 24 h e foi descartada.')
  })

  it('an unknown code of a newer server falls back to the generic text with a way to the chat', () => {
    const reason = reasonFor({ id: 'r', failure_kind: 'schedule_something_new' })
    expect(reason.text).toMatch(/motivo que não consegui identificar/)
    expect(reason.action).toBe('open_chat')
  })

  it('a waiting run reads the reason of its last attempt from the same table', () => {
    const reason = lastFailureReason({ id: 'r', status: 'waiting_retry', attempts: [{ error_kind: 'timezone_unavailable' }] })
    expect(reason.text).toMatch(/sem fuso horário/)
  })

  it('formatClock follows the server zone and does not throw for a zone the browser cannot read (C78)', () => {
    expect(formatClock(1797249600)).toBe('09:00')
    noteServerZone('Nowhere/Nothing')
    expect(() => formatClock(1797249600)).not.toThrow()
    expect(formatClock(1797249600)).toMatch(/^\d{2}:\d{2}$/)
  })
})
