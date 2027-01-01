import { afterEach, describe, expect, it } from 'vitest'
import { CAPABILITIES, automation } from './automationsFixtures.js'
import { readDraft, writeDraft } from './editorDraft.js'
import { formFromAutomation, toInput } from './editorModel.js'

afterEach(() => window.localStorage.clear())

describe('a draft kept before the custom final step was removed', () => {
  it('is dropped as stale, so its custom text is never sent', () => {
    const current = formFromAutomation(automation())
    const old = { ...current, onFinish: { ...current.onFinish, customEnabled: false, custom: '' } }
    writeDraft(7, old, { ...old, onFinish: { ...old.onFinish, customEnabled: true, custom: 'old text' } })

    expect(readDraft(7, current)).toBeNull()
    expect(toInput(current, CAPABILITIES).on_finish).not.toHaveProperty('custom')
  })
})
