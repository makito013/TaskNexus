import { describe, it, expect } from 'vitest'
import { applyAgentChange, emptyForm, lossesOnAgentChange, toInput, validateForm } from './editorModel.js'
import { CAPABILITIES } from './automationsFixtures.js'

const caps = {
  ...CAPABILITIES,
  agents: CAPABILITIES.agents.map((agent) => ({ ...agent, available: true })),
}
const filled = (extra = {}) => ({ ...emptyForm(caps), name: 'A', folderRef: 'proj', command: 'do it', allowedTools: ['Read'], ...extra })

describe('editorModel', () => {
  it('starts a new automation on the first available agent with a tool list', () => {
    const form = emptyForm(caps)
    expect(form.agentId).toBe('claude-main')
    expect(form.permissionMode).toBe('tool_list')
  })

  it('has no problem on a complete Claude form', () => {
    expect(validateForm(filled(), caps)).toEqual([])
  })

  it('asks for a tool when the list is empty', () => {
    expect(validateForm(filled({ allowedTools: [] }), caps).map((problem) => problem.field)).toEqual(['allowed_tools'])
  })

  it('turns {{ in a terminal command into a problem', () => {
    const form = applyAgentChange(filled(), caps, 'pwsh')
    const problems = validateForm({ ...form, command: 'echo {{card.id}}' }, caps)
    expect(problems.find((problem) => problem.field === 'command').message).toMatch(/\$env:TN_/)
  })

  it('requires the time for an agent that needs it and fills the default of the kind', () => {
    const form = applyAgentChange(filled(), caps, 'pwsh')
    expect(form.maxMinutes).toBe('30')
    expect(validateForm({ ...form, maxMinutes: '' }, caps).map((problem) => problem.field)).toContain('max_duration_seconds')
  })

  it('lists what an agent change drops and drops it', () => {
    const form = filled({ command: '/review {{card.id}}' })
    expect(lossesOnAgentChange(form, caps, 'codex')).toEqual(['a lista de 1 ferramenta', 'o comando pronto /review'])
    const changed = applyAgentChange(form, caps, 'codex')
    expect(changed.allowedTools).toEqual([])
    expect(changed.command).toBe('{{card.id}}')
  })

  it('sends no tool list for an agent without one, and the confirmation only for Aprovar tudo', () => {
    const codexForm = applyAgentChange(filled(), caps, 'codex')
    expect(toInput(codexForm, caps).allowed_tools).toEqual([])
    const approveAll = filled({ permissionMode: 'approve_all', approveAllConfirmed: true })
    expect(toInput(approveAll, caps)).toMatchObject({ permission_mode: 'approve_all', allowed_tools: [], approve_all_confirmed: true })
    expect(toInput(filled(), caps).approve_all_confirmed).toBe(false)
  })

  it('sends an empty time as null for Claude', () => {
    expect(toInput(filled(), caps).max_duration_seconds).toBeNull()
  })
})
