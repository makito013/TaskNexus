import { describe, it, expect } from 'vitest'
import {
  applyTrigger, customMaxChars, emptyForm, formFromAutomation, lossyChars, requiredParamNames, toInput, usedParamNames, validateForm,
} from './editorModel.js'
import { onFinishRows } from './onFinishModel.js'
import { CAPABILITIES, BOARD_COLUMNS, automation, eventAutomation } from './automationsFixtures.js'

const OPEN = { ...CAPABILITIES, agents: CAPABILITIES.agents.map((agent) => ({ ...agent, available: true })) }
const columns = BOARD_COLUMNS
const base = (patch = {}) => ({ ...formFromAutomation(eventAutomation()), enabled: false, ...patch })
const fieldsOf = (form, caps = OPEN) => validateForm(form, caps, { columns }).map((problem) => problem.field)

describe('QA phase 2 editor model', () => {
  it('rejects retry values outside 0..20 and non integers, accepts the edges', () => {
    for (const bad of ['21', '-1', '1.5', '', 'abc']) expect(fieldsOf(base({ retryMax: bad }))).toContain('retry_max')
    for (const good of ['0', '20', '7']) expect(fieldsOf(base({ retryMax: good }))).not.toContain('retry_max')
  })

  it('rejects numeric looking junk in the retry field (hex, binary, exponent)', () => {
    for (const bad of ['0x5', '0b11', '1e1']) expect(fieldsOf(base({ retryMax: bad }))).toContain('retry_max')
  })

  it('applies the ceiling of the custom step per kind at the exact boundary', () => {
    const codex = base({ agentId: 'codex', onFinish: { notify: false, moveEnabled: false, moveColumn: '', customEnabled: true, custom: 'a'.repeat(4000) } })
    expect(fieldsOf(codex)).not.toContain('on_finish.custom')
    expect(fieldsOf({ ...codex, onFinish: { ...codex.onFinish, custom: 'a'.repeat(4001) } })).toContain('on_finish.custom')
    const claude = base({ onFinish: { notify: false, moveEnabled: false, moveColumn: '', customEnabled: true, custom: 'a'.repeat(20000) } })
    expect(fieldsOf(claude)).not.toContain('on_finish.custom')
    expect(fieldsOf({ ...claude, onFinish: { ...claude.onFinish, custom: 'a'.repeat(20001) } })).toContain('on_finish.custom')
  })

  it('accepts the legacy scalar ceiling and the per-kind object, and no ceiling when absent', () => {
    expect(customMaxChars({ limits: { on_finish_custom_max_chars: 20000 } }, 'codex')).toBe(20000)
    expect(customMaxChars({ limits: { on_finish_custom_max_chars: { claude: 20000, codex: 4000 } } }, 'codex')).toBe(4000)
    expect(customMaxChars({ limits: {} }, 'claude')).toBeNull()
  })

  it('does not send the custom step for the terminal even if the form still has it', () => {
    const form = base({ agentId: 'pwsh', command: 'echo $env:TN_CARD_ID', onFinish: { notify: true, moveEnabled: false, moveColumn: '', customEnabled: true, custom: 'x' } })
    expect(toInput(form, OPEN).on_finish).toEqual({ notify: true })
  })

  it('blocks previous_column on every non move trigger and allows it on move triggers', () => {
    const command = 'veio de {{card.previous_column}}'
    for (const event of ['created', 'field_changed']) {
      const form = base({ triggerEvent: event, triggerColumn: event === 'created' ? 'review' : '', triggerField: event === 'field_changed' ? 'titulo' : '', command })
      expect(fieldsOf(form)).toContain('command')
    }
    for (const event of ['moved', 'entered_column', 'left_column']) {
      expect(fieldsOf(base({ triggerEvent: event, triggerColumn: event === 'moved' ? '' : 'review', command }))).not.toContain('command')
    }
  })

  it('does not block previous_column on a manual automation (the server refuses it at run time)', () => {
    expect(fieldsOf(base({ triggerEvent: 'manual', triggerColumn: '', command: '{{card.previous_column}}' }))).not.toContain('command')
  })

  it('requires the column for entered and left, not for created and moved; the field for field_changed', () => {
    expect(fieldsOf(base({ triggerEvent: 'entered_column', triggerColumn: '' }))).toContain('trigger_config.column')
    expect(fieldsOf(base({ triggerEvent: 'left_column', triggerColumn: '' }))).toContain('trigger_config.column')
    expect(fieldsOf(base({ triggerEvent: 'created', triggerColumn: '' }))).not.toContain('trigger_config.column')
    expect(fieldsOf(base({ triggerEvent: 'moved', triggerColumn: '' }))).not.toContain('trigger_config.column')
    expect(fieldsOf(base({ triggerEvent: 'field_changed', triggerField: '' }))).toContain('trigger_config.field')
  })

  it('sends only what the event needs (no stale column on a field trigger)', () => {
    const form = applyTrigger(base({ triggerColumn: 'review' }), 'field_changed', { isNew: true })
    expect(form.triggerColumn).toBe('')
    const body = toInput({ ...form, triggerField: 'titulo' }, OPEN)
    expect(body.trigger_config).toEqual({ event: 'field_changed', field: 'titulo' })
    expect(toInput(applyTrigger(form, 'manual', { isNew: true }), OPEN).trigger_config).toBeNull()
  })

  it('a new event automation starts disabled and a new manual one enabled; the form of a new automation starts manual', () => {
    const fresh = emptyForm(OPEN)
    expect(fresh.triggerEvent).toBe('manual')
    expect(applyTrigger(fresh, 'created', { isNew: true }).enabled).toBe(false)
    expect(applyTrigger(applyTrigger(fresh, 'created', { isNew: true }), 'manual', { isNew: true }).enabled).toBe(true)
  })

  it('requires a stored value only for the parameters the event command really uses', () => {
    const form = base({ command: 'go to {{param.target}}', params: [{ name: 'target', type: 'column', label: 'Destino', value: '' }, { name: 'spare', type: 'text', label: 'Sobra', value: '' }] })
    expect(fieldsOf(form)).toEqual(expect.arrayContaining(['params.target']))
    expect(fieldsOf(form)).not.toContain('params.spare')
    expect(fieldsOf({ ...form, params: [{ ...form.params[0], value: 'gone_column' }, form.params[1]] })).toContain('params.target')
  })

  it('terminal parameter use is told by the exact variable, not by a prefix of another one', () => {
    const form = base({ agentId: 'pwsh', command: 'echo $env:TN_PARAM_TARGETS', params: [{ name: 'target', type: 'text', label: 'Alvo', value: '' }, { name: 'targets', type: 'text', label: 'Alvos', value: 'x' }] })
    expect(usedParamNames(form, 'terminal')).toEqual(['targets'])
  })

  it('a phase 1 automation opens with zero retries and an empty on_finish', () => {
    const form = formFromAutomation(automation({ retry_max: undefined, on_finish: undefined }))
    expect(form.retryMax).toBe('0')
    expect(toInput(form, OPEN).on_finish).toEqual({})
  })
})

describe('required parameter values of an event automation', () => {
  it('asks a value of every declared parameter of a terminal, used in the command or not', () => {
    const form = base({ agentId: 'pwsh', command: 'echo $env:TN_PARAM_A', params: [{ name: 'a', type: 'text', label: 'A', value: '' }, { name: 'b', type: 'text', label: 'B', value: '' }] })
    expect(requiredParamNames(form, 'terminal')).toEqual(['a', 'b'])
    expect(fieldsOf(form)).toEqual(expect.arrayContaining(['params.a', 'params.b']))
  })
})

describe('QA lossy characters of the codex notice', () => {
  it('lists at most six distinct characters and none from Latin-1', () => {
    expect(lossyChars('ção — “x” — … • € ✓ → ★')).toEqual(['—', '“', '”', '…', '•', '€'])
    expect(lossyChars('\u00ff')).toEqual([])
    expect(lossyChars('\u0100')).toEqual(['\u0100'])
  })
  it('names a picture as emoji and never lists an invisible character', () => {
    expect(lossyChars('❤️')).toEqual(['❤'])
    expect(lossyChars('👨‍👩').every((item) => item.trim() !== '' && item !== '\u200d')).toBe(true)
  })
})

describe('QA on finish rows', () => {
  const config = { notify: true, move_to_column: 'teste', custom: 'x' }
  it('says nothing ran for a failed run and never claims a move for a cancelled one', () => {
    const rows = onFinishRows({ status: 'cancelled', warnings: [] }, config)
    expect(rows.find((row) => row.label === 'Mover o card').value).toMatch(/não rodou/)
    expect(rows.find((row) => row.label === 'Avisar').value).toMatch(/não se aplica/)
  })
  it('a failed run still notifies (only the notice runs)', () => {
    const rows = onFinishRows({ status: 'failed', warnings: [] }, config)
    expect(rows.find((row) => row.label === 'Avisar').value).toBe('feito')
  })
})
