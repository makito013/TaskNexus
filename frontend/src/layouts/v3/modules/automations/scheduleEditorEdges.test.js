import { describe, expect, it } from 'vitest'
import { CAPABILITIES, scheduleAutomation, automation } from './automationsFixtures.js'
import { applyTrigger, emptyForm, formFromAutomation, toInput, validateForm } from './editorModel.js'
import { SCHEDULE_KINDS, intervalFields, intervalMinutes, scheduleConfigOf, scheduleFromConfig, schedulePhrase } from './scheduleModel.js'

const fresh = (kind, fields = {}) => {
  const form = applyTrigger(emptyForm(CAPABILITIES), kind, { isNew: true, capabilities: CAPABILITIES })
  return { ...form, name: 'N', command: 'Resuma {{trigger.date}}', folderRef: 'tasknexus', agentId: 'claude-main', schedule: { ...form.schedule, ...fields } }
}

describe('the five variants in the editor: going and coming back never loses the kind', () => {
  it.each(SCHEDULE_KINDS)('a stored %s automation saves as a schedule of the same kind, not manual', (kind) => {
    const input = toInput(formFromAutomation(scheduleAutomation(kind), CAPABILITIES), CAPABILITIES)
    expect(input.trigger_type).toBe('schedule')
    expect(input.trigger_config.kind).toBe(kind)
  })

  it.each(SCHEDULE_KINDS)('a stored %s automation passes validation untouched (the form is not the cause of a refusal)', (kind) => {
    const stored = scheduleAutomation(kind)
    const form = formFromAutomation(stored, CAPABILITIES)
    const problems = validateForm(form, CAPABILITIES).filter((item) => item.field.startsWith('trigger_config'))
    expect(problems).toEqual([])
  })

  it.each(SCHEDULE_KINDS.flatMap((from) => SCHEDULE_KINDS.map((to) => [from, to])))('%s -> %s: the kind of the second pick is what is sent', (from, to) => {
    const first = applyTrigger(formFromAutomation(scheduleAutomation(from), CAPABILITIES), from, { capabilities: CAPABILITIES })
    const second = applyTrigger(first, to, { capabilities: CAPABILITIES })
    expect(second.triggerEvent).toBe(to)
    expect(toInput(second, CAPABILITIES).trigger_type).toBe('schedule')
  })

  it.each(SCHEDULE_KINDS)('switching to manual and back to %s ends as a schedule, with a rule of that kind only', (kind) => {
    const manual = applyTrigger(formFromAutomation(scheduleAutomation(kind), CAPABILITIES), 'manual', { capabilities: CAPABILITIES })
    expect(toInput(manual, CAPABILITIES)).toMatchObject({ trigger_type: 'manual', trigger_config: null })
    const back = applyTrigger(manual, kind, { capabilities: CAPABILITIES })
    const input = toInput(back, CAPABILITIES)
    expect(input.trigger_type).toBe('schedule')
    expect(input.trigger_config === null || input.trigger_config.kind === kind).toBe(true)
  })

  it('an incomplete rule is a null config AND a refusal in the form (never a silent manual)', () => {
    const form = fresh('weekly', { weekdays: [] })
    expect(toInput(form, CAPABILITIES).trigger_config).toBeNull()
    expect(toInput(form, CAPABILITIES).trigger_type).toBe('schedule')
    expect(validateForm(form, CAPABILITIES).map((item) => item.field)).toContain('trigger_config.weekdays')
  })

  it('sends only the fields of its kind (the server refuses a field of another kind)', () => {
    const polluted = { date: '2026-12-25', at: '09:00', everyValue: '30', everyUnit: 'min', weekdays: [1], daysBefore: '2', columns: ['review'], skipMissed: true }
    const allowed = {
      once: ['kind', 'skip_missed', 'date', 'at'],
      interval: ['kind', 'skip_missed', 'every_minutes'],
      daily: ['kind', 'skip_missed', 'at'],
      weekly: ['kind', 'skip_missed', 'weekdays', 'at'],
      before_due: ['kind', 'skip_missed', 'days_before', 'at', 'columns'],
    }
    for (const kind of SCHEDULE_KINDS) expect(Object.keys(scheduleConfigOf(kind, polluted)).sort()).toEqual(allowed[kind].sort())
  })

  it('skip_missed true survives the round trip and false is sent explicitly', () => {
    const stored = scheduleAutomation('daily', { trigger_config: { kind: 'daily', at: '09:00', skip_missed: true } })
    expect(toInput(formFromAutomation(stored, CAPABILITIES), CAPABILITIES).trigger_config.skip_missed).toBe(true)
    const off = toInput(formFromAutomation(scheduleAutomation('daily'), CAPABILITIES), CAPABILITIES).trigger_config
    expect(off).toHaveProperty('skip_missed', false)
  })

  it('a weekly rule stored out of order and with a repeat is sent sorted', () => {
    const fields = { ...scheduleFromConfig({ kind: 'weekly', weekdays: [5, 1, 3], at: '08:30' }, CAPABILITIES) }
    expect(scheduleConfigOf('weekly', fields).weekdays).toEqual([1, 3, 5])
  })

  it('a before_due rule with columns keeps them and sends them back', () => {
    const stored = scheduleAutomation('before_due', { trigger_config: { kind: 'before_due', days_before: 0, at: '07:00', columns: ['review', 'doing'], skip_missed: false } })
    expect(toInput(formFromAutomation(stored, CAPABILITIES), CAPABILITIES).trigger_config).toEqual(stored.trigger_config)
  })

  it('a stored automation that fires by event stays an event automation', () => {
    const stored = automation({ trigger_type: 'card_event', trigger_config: { event: 'entered_column', column: 'review' } })
    expect(toInput(formFromAutomation(stored, CAPABILITIES), CAPABILITIES)).toMatchObject({ trigger_type: 'card_event', trigger_config: { event: 'entered_column', column: 'review' } })
  })

  // An automation whose stored kind this screen does not know (a newer server) keeps its trigger as received when saved untouched.
  it('a stored schedule of a kind this screen does not know is not turned into a manual automation on save', () => {
    const stored = scheduleAutomation('daily', { trigger_config: { kind: 'monthly', day: 1, at: '09:00', skip_missed: false } })
    const input = toInput(formFromAutomation(stored, CAPABILITIES), CAPABILITIES)
    expect(input.trigger_type).toBe('schedule')
    expect(input.trigger_config).toEqual(stored.trigger_config)
    expect(toInput(applyTrigger(formFromAutomation(stored, CAPABILITIES), 'manual', { capabilities: CAPABILITIES }), CAPABILITIES)).toMatchObject({ trigger_type: 'manual', trigger_config: null })
  })

  // Reproduction: a stored before_due rule with no `at` (the server default applies) is sent back WITH at '09:00'.
  it.fails('a before_due rule stored without an hour is sent back without one (the server default keeps deciding)', () => {
    const stored = scheduleAutomation('before_due', { trigger_config: { kind: 'before_due', days_before: 2, skip_missed: false } })
    expect(toInput(formFromAutomation(stored, CAPABILITIES), CAPABILITIES).trigger_config).toEqual(stored.trigger_config)
  })
})

describe('the limits of the interval', () => {
  it.each([[10, '10', 'min'], [60, '1', 'h'], [90, '90', 'min'], [1440, '1', 'd'], [10080, '7', 'd'], [1500, '25', 'h']])('%i minutes is shown as %s %s and comes back equal', (minutes, value, unit) => {
    expect(intervalFields(minutes)).toEqual({ everyValue: value, everyUnit: unit })
    expect(intervalMinutes(value, unit)).toBe(minutes)
  })

  it('refuses under the minimum and over the maximum, with the limits of the server (not hard-coded)', () => {
    const tight = { ...CAPABILITIES, limits: { ...CAPABILITIES.limits, schedule: { ...CAPABILITIES.limits.schedule, interval_minutes: { min: 15, max: 2880 } } } }
    const at = (value, unit) => validateForm(fresh('interval', { everyValue: value, everyUnit: unit }), tight).find((item) => item.field === 'trigger_config.every_minutes')?.message
    expect(at('14', 'min')).toBe('O intervalo mínimo é de 15 minutos.')
    expect(at('15', 'min')).toBeUndefined()
    expect(at('2', 'd')).toBeUndefined()
    expect(at('3', 'd')).toBe('O intervalo máximo é de 2 dias.')
  })

  it('refuses a non-integer, empty or negative interval and a non-numeric days-before', () => {
    for (const bad of ['', '1.5', '-3', 'abc', ' ']) {
      expect(validateForm(fresh('interval', { everyValue: bad }), CAPABILITIES).map((item) => item.field)).toContain('trigger_config.every_minutes')
      expect(validateForm(fresh('before_due', { daysBefore: bad }), CAPABILITIES).map((item) => item.field)).toContain('trigger_config.days_before')
    }
    expect(validateForm(fresh('before_due', { daysBefore: '366' }), CAPABILITIES).map((item) => item.field)).toContain('trigger_config.days_before')
    expect(validateForm(fresh('before_due', { daysBefore: '0' }), CAPABILITIES).map((item) => item.field)).not.toContain('trigger_config.days_before')
  })

  it('refuses an invalid clock and a missing date, and accepts 00:00 and 23:59', () => {
    for (const at of ['24:00', '9:00', '09:60', '', 'ab:cd']) {
      expect(validateForm(fresh('daily', { at }), CAPABILITIES).map((item) => item.field)).toContain('trigger_config.at')
    }
    for (const at of ['00:00', '23:59']) expect(validateForm(fresh('daily', { at }), CAPABILITIES).map((item) => item.field)).not.toContain('trigger_config.at')
    expect(validateForm(fresh('once', { date: '' }), CAPABILITIES).map((item) => item.field)).toContain('trigger_config.date')
  })
})

describe('the words of a rule', () => {
  it('is null for an incomplete or unknown rule instead of "undefined"', () => {
    expect(schedulePhrase({ kind: 'once', date: '', at: '09:00' })).toBeNull()
    expect(schedulePhrase({ kind: 'weekly', weekdays: [], at: '09:00' })).toBeNull()
    expect(schedulePhrase({ kind: 'monthly' })).toBeNull()
    expect(schedulePhrase(null)).toBeNull()
  })

  it('says every weekday set in words', () => {
    expect(schedulePhrase({ kind: 'weekly', weekdays: [1, 2, 3, 4, 5], at: '09:00' })).toBe('Nos dias úteis às 09:00')
    expect(schedulePhrase({ kind: 'weekly', weekdays: [6, 7], at: '09:00' })).toBe('Nos fins de semana às 09:00')
    expect(schedulePhrase({ kind: 'weekly', weekdays: [1, 2, 3, 4, 5, 6, 7], at: '09:00' })).toBe('Todo dia às 09:00')
    expect(schedulePhrase({ kind: 'weekly', weekdays: [2], at: '09:00' })).toBe('Toda ter às 09:00')
  })

  it('says the interval in the largest exact unit', () => {
    expect(schedulePhrase({ kind: 'interval', every_minutes: 90 })).toBe('A cada 1 h 30 min')
    expect(schedulePhrase({ kind: 'interval', every_minutes: 2880 })).toBe('A cada 2 dias')
  })
})
