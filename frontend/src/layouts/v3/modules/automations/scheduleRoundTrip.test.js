import { describe, expect, it } from 'vitest'
import { CAPABILITIES, scheduleAutomation } from './automationsFixtures.js'
import { applyTrigger, emptyForm, formFromAutomation, toInput, validateForm } from './editorModel.js'
import { SCHEDULE_KINDS, offeredKinds } from './scheduleModel.js'

describe('schedule form round trip', () => {
  it('offers the five kinds the server listed', () => {
    expect(offeredKinds(CAPABILITIES)).toEqual(SCHEDULE_KINDS)
  })

  it.each(SCHEDULE_KINDS)('keeps the stored rule of kind %s through the form', (kind) => {
    const stored = scheduleAutomation(kind)
    const input = toInput(formFromAutomation(stored, CAPABILITIES), CAPABILITIES)
    expect(input.trigger_type).toBe('schedule')
    expect(input.trigger_config).toEqual(stored.trigger_config)
  })

  it('always sends skip_missed', () => {
    const input = toInput(formFromAutomation(scheduleAutomation('daily'), CAPABILITIES), CAPABILITIES)
    expect(input.trigger_config.skip_missed).toBe(false)
  })

  it('starts a new time automation switched off and without the card folder', () => {
    const form = applyTrigger(emptyForm(CAPABILITIES), 'daily', { isNew: true, capabilities: CAPABILITIES })
    expect(form.enabled).toBe(false)
    expect(form.useCardFolder).toBe(false)
  })

  it('refuses an interval under the server limit', () => {
    const form = formFromAutomation(scheduleAutomation('interval', { trigger_config: { kind: 'interval', every_minutes: 5, skip_missed: false } }), CAPABILITIES)
    const problems = validateForm(form, CAPABILITIES)
    expect(JSON.stringify(problems)).toMatch(/every_minutes/)
  })
})
