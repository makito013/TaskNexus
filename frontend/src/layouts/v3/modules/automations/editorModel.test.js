import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  applyAgentChange, applyTrigger, emptyForm, fieldIdFor, formFromAutomation, lossesOnAgentChange, toInput, triggerHasCard, triggerMeta, validateForm,
  slashCommandError, slashCommandFolder, slashCommandMode, slashCommandNotice, modelUnavailable, modelsOf, cloneForm, cloneName, isCloneOpenField, flowWarnings, FEATURES,
} from './editorModel.js'
import { onFinishPhrase, summarySentence } from './automationModel.js'
import { CAPABILITIES, automation, eventAutomation, scheduleAutomation } from './automationsFixtures.js'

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

  describe('approve-all confirmation across agent kinds', () => {
    const agy = (id) => ({ id, name: 'agy', kind: 'gemini', available: true })
    const agyCaps = { ...caps, agents: [...caps.agents, agy('agy'), agy('agy-second')] }
    const agyId = 'agy'
    const confirmed = (agentId) => filled({ agentId, permissionMode: 'approve_all', approveAllConfirmed: true, allowedTools: [] })

    it('asks again when a confirmed Claude form moves to agy', () => {
      const changed = applyAgentChange(confirmed('claude-main'), agyCaps, agyId)
      expect(changed.approveAllConfirmed).toBe(false)
      expect(validateForm(changed, agyCaps).map((problem) => problem.field)).toContain('approve_all_confirmed')
    })

    it('keeps the confirmation between two agents of the same kind', () => {
      const changed = applyAgentChange(confirmed(agyId), agyCaps, 'agy-second')
      expect(changed.approveAllConfirmed).toBe(true)
    })

    it('adds nothing new when moving from agy to Claude', () => {
      const changed = applyAgentChange(confirmed(agyId), agyCaps, 'claude-main')
      expect(changed.approveAllConfirmed).toBe(true)
    })
  })

  it('sends an empty time as null for Claude', () => {
    expect(toInput(filled(), caps).max_duration_seconds).toBeNull()
  })

  it('reads the trigger options from the capabilities of the server', () => {
    expect(caps.triggers.map((item) => item.event)).toContain('field_changed')
    expect(triggerMeta(caps, 'entered_column')).toMatchObject({ needs: 'column', required: true })
    expect(triggerMeta(caps, 'created')).toMatchObject({ needs: 'column', required: false })
    expect(triggerMeta(caps, 'nothing')).toBeNull()
  })

  it('makes previous_column a blocking problem on a trigger that is not a move', () => {
    const form = applyTrigger(filled({ command: 'from {{card.previous_column}}' }), 'created', { isNew: true })
    const fields = validateForm(form, caps).map((problem) => [problem.field, problem.message])
    expect(fields).toEqual([['command', expect.stringMatching(/Coluna anterior.*não existe neste gatilho/)]])
    const moved = applyTrigger(form, 'moved', { isNew: true })
    expect(validateForm(moved, caps)).toEqual([])
  })

  it('also finds the previous column of a terminal command', () => {
    const form = applyAgentChange(filled(), caps, 'pwsh')
    const created = applyTrigger({ ...form, command: 'echo $env:TN_CARD_PREVIOUS_COLUMN' }, 'created', { isNew: true })
    expect(validateForm(created, caps).map((problem) => problem.field)).toEqual(['command'])
  })

  it('starts an event automation switched off, and a manual one switched on', () => {
    const form = emptyForm(caps)
    expect(form.enabled).toBe(true)
    const event = applyTrigger(form, 'entered_column', { isNew: true })
    expect(event).toMatchObject({ enabled: false, triggerEvent: 'entered_column', triggerColumn: '', triggerField: '' })
    expect(applyTrigger(event, 'manual', { isNew: true }).enabled).toBe(true)
    expect(applyTrigger({ ...form, enabled: true }, 'moved', { isNew: false }).enabled).toBe(true)
  })

  it('asks for the column of an entering trigger and the field of a field trigger', () => {
    const entered = applyTrigger(filled(), 'entered_column', { isNew: true })
    expect(validateForm(entered, caps).map((problem) => problem.field)).toEqual(['trigger_config.column'])
    expect(validateForm({ ...entered, triggerColumn: 'review' }, caps)).toEqual([])
    const created = applyTrigger(filled(), 'created', { isNew: true })
    expect(validateForm(created, caps)).toEqual([])
    const changed = applyTrigger(filled(), 'field_changed', { isNew: true })
    expect(validateForm(changed, caps).map((problem) => problem.field)).toEqual(['trigger_config.field'])
  })

  it('flags a trigger column that no longer exists on the Board', () => {
    const form = { ...applyTrigger(filled(), 'entered_column', { isNew: true }), triggerColumn: 'gone' }
    const problems = validateForm(form, caps, { columns: [{ slug: 'review', label: 'Review' }] })
    expect(problems[0]).toMatchObject({ field: 'trigger_config.column', message: expect.stringMatching(/foi apagada/) })
  })

  it('needs a stored value for every parameter an event automation uses', () => {
    const base = { ...applyTrigger(filled({ command: 'go {{param.target}}' }), 'moved', { isNew: true }), params: [{ name: 'target', type: 'column', label: 'Destino', value: '' }] }
    expect(validateForm(base, caps).map((problem) => problem.field)).toEqual(['params.target'])
    const withValue = { ...base, params: [{ ...base.params[0], value: 'teste' }] }
    expect(validateForm(withValue, caps)).toEqual([])
    expect(validateForm(withValue, caps, { columns: [{ slug: 'review', label: 'Review' }] })[0].message).toMatch(/não existe mais/)
    // a manual automation asks for the value when it runs, not here
    expect(validateForm({ ...base, triggerEvent: 'manual' }, caps)).toEqual([])
  })

  it('keeps the range of the extra attempts the server gave', () => {
    expect(emptyForm(caps).retryMax).toBe('6')
    expect(validateForm({ ...filled(), retryMax: '21' }, caps)[0]).toMatchObject({ field: 'retry_max', message: 'De 0 a 20.' })
    expect(validateForm({ ...filled(), retryMax: '' }, caps)[0].field).toBe('retry_max')
    expect(validateForm({ ...filled(), retryMax: '1.5' }, caps)[0].field).toBe('retry_max')
    expect(validateForm({ ...filled(), retryMax: '0' }, caps)).toEqual([])
  })

  it('keeps an empty limit of simultaneous runs as no limit, and sends it as null', () => {
    expect(emptyForm(caps).maxConcurrentRuns).toBe('')
    expect(validateForm(filled(), caps)).toEqual([])
    expect(toInput(filled(), caps).max_concurrent_runs).toBeNull()
    expect(toInput(filled({ maxConcurrentRuns: '2' }), caps).max_concurrent_runs).toBe(2)
    expect(formFromAutomation(automation()).maxConcurrentRuns).toBe('')
    expect(formFromAutomation(automation({ max_concurrent_runs: 2 })).maxConcurrentRuns).toBe('2')
  })

  it('refuses a limit of simultaneous runs outside the server ceiling and says how to fix it', () => {
    for (const maxConcurrentRuns of ['0', '4', '1.5', 'x']) {
      expect(validateForm(filled({ maxConcurrentRuns }), caps)).toEqual([
        { field: 'max_concurrent_runs', message: 'Use de 1 a 3, o teto do servidor, ou deixe vazio.' },
      ])
    }
    expect(validateForm(filled({ maxConcurrentRuns: '3' }), caps)).toEqual([])
    expect(isCloneOpenField('max_concurrent_runs')).toBe(true)
  })

  it('opens an automation of phase 1 with retry_max zero, and keeps what the server stored', () => {
    const phase1 = automation()
    delete phase1.retry_max
    delete phase1.trigger_config
    delete phase1.on_finish
    const form = formFromAutomation(phase1)
    expect(form).toMatchObject({ retryMax: '0', triggerEvent: 'manual', triggerColumn: '' })
    expect(form.onFinish).toEqual({ notify: false, pause: false, finishMode: 'always', alwaysColumn: '', openColumn: null, noneColumn: '', failureColumn: '' })
    expect(form.startColumn).toBe('')
    expect(formFromAutomation(eventAutomation())).toMatchObject({ retryMax: '1', triggerEvent: 'entered_column', triggerColumn: 'review', enabled: false })
  })

  it('sends the event, the stored values, the final steps and the retries', () => {
    const form = {
      ...applyTrigger(filled({ command: 'x {{param.target}}', params: [{ name: 'target', type: 'column', label: 'Destino', value: 'teste' }] }), 'entered_column', { isNew: true }),
      triggerColumn: 'review',
      retryMax: '2',
      onFinish: { ...emptyForm(caps).onFinish, notify: true, alwaysColumn: 'teste' },
    }
    expect(toInput(form, caps)).toMatchObject({
      trigger_type: 'card_event',
      trigger_config: { event: 'entered_column', column: 'review' },
      params: [{ name: 'target', type: 'column', label: 'Destino', value: 'teste' }],
      on_finish: { notify: true, move_to_column: 'teste' },
      retry_max: 2,
      enabled: false,
    })
    expect(toInput(filled(), caps)).toMatchObject({ trigger_type: 'manual', trigger_config: null, on_finish: {}, retry_max: 6 })
  })

  it('never sends back the removed custom step of a stored automation', () => {
    const form = formFromAutomation(automation({ on_finish: { notify: true, custom: 'old' } }))
    expect(toInput(form, caps).on_finish).toEqual({ notify: true })
    expect(toInput(cloneForm(automation({ on_finish: { custom: 'old' } }), caps), caps).on_finish).toEqual({})
  })

  it('asks for nothing when no card move was chosen', () => {
    expect(validateForm(filled(), caps, { columns: [] })).toEqual([])
  })

  it('finds the control of a dotted field of the server', () => {
    expect(fieldIdFor('params.target')).toBe('v3-auto-param-value-target')
    expect(fieldIdFor('trigger_config.column')).toBe('v3-auto-gap-column')
    expect(fieldIdFor('on_finish.whatever')).toBe('v3-auto-f-onfinish')
    expect(fieldIdFor(null)).toBe('v3-auto-f-name')
  })
})

describe('a time trigger without a card (RF15)', () => {
  const NO_CARD_KINDS = ['once', 'interval', 'daily', 'weekly']
  const scheduled = (kind, extra = {}) => {
    const base = applyTrigger(filled(), kind, { isNew: true, capabilities: caps })
    const schedule = { ...base.schedule, date: '2026-12-25', everyValue: '30', weekdays: [1, 3], ...(extra.schedule ?? {}) }
    return { ...base, ...extra, schedule }
  }
  const commandProblems = (form) => validateForm(form, caps).filter((problem) => problem.field === 'command')

  it.each(NO_CARD_KINDS)('refuses a card variable in the command of a %s trigger, naming it', (kind) => {
    const problems = commandProblems(scheduled(kind, { command: 'Revise {{card.title}}' }))
    expect(problems).toHaveLength(1)
    expect(problems[0].message).toContain('“Nome do card”')
    expect(problems[0].message).toMatch(/não tem card/)
  })

  it('refuses any {{card.*}} variable, and a card env variable of the terminal, without a card', () => {
    expect(commandProblems(scheduled('daily', { command: 'Card {{card.id}}' }))).toHaveLength(1)
    const terminal = applyAgentChange(scheduled('daily'), caps, 'pwsh')
    const problems = commandProblems({ ...terminal, command: 'echo $env:TN_CARD_TITLE' })
    expect(problems).toHaveLength(1)
    expect(problems[0].message).toContain('“Nome do card”')
  })

  it('accepts the variables that exist without a card', () => {
    expect(commandProblems(scheduled('daily', { command: 'Resuma {{trigger.date}} ({{run.id}})' }))).toEqual([])
  })

  it('accepts a card variable on before_due, a time trigger with a card', () => {
    expect(commandProblems(scheduled('before_due', { command: 'Revise {{card.title}} ({{card.id}})' }))).toEqual([])
  })

  it('refuses on before_due a card variable that kind does not give, without saying the trigger has no card', () => {
    const problems = commandProblems(scheduled('before_due', { command: 'Veio de {{card.previous_column}}' }))
    expect(problems).toHaveLength(1)
    expect(problems[0].message).toContain('“Coluna anterior do card”')
    expect(problems[0].message).not.toMatch(/não tem card/)
  })

  it('accepts a card variable on a card event trigger', () => {
    const form = { ...applyTrigger(filled(), 'moved', { capabilities: caps }), command: 'Revise {{card.title}} de {{card.previous_column}}' }
    expect(commandProblems(form)).toEqual([])
  })

  describe('toInput', () => {
    const finishWithMove = { notify: true, finishMode: 'always', alwaysColumn: 'review', openColumn: null, noneColumn: '', failureColumn: '' }

    it.each(NO_CARD_KINDS)('drops move_to_column from on_finish for %s but keeps the other steps', (kind) => {
      const input = toInput(scheduled(kind, { onFinish: finishWithMove }), caps)
      expect(input.on_finish).toEqual({ notify: true })
    })

    it('keeps move_to_column for before_due and for a card event trigger', () => {
      expect(toInput(scheduled('before_due', { onFinish: finishWithMove }), caps).on_finish).toEqual({ notify: true, move_to_column: 'review' })
      const event = { ...applyTrigger(filled(), 'moved', { capabilities: caps }), onFinish: finishWithMove }
      expect(toInput(event, caps).on_finish).toEqual({ notify: true, move_to_column: 'review' })
    })

    it('does not touch the form: the move step is restored when going back to a trigger with a card', () => {
      const form = scheduled('daily', { onFinish: finishWithMove })
      toInput(form, caps)
      expect(form.onFinish).toEqual(finishWithMove)
      expect(toInput({ ...form, triggerEvent: 'before_due' }, caps).on_finish.move_to_column).toBe('review')
    })

    it('forces use_card_folder to false without a card and keeps it with one', () => {
      for (const kind of NO_CARD_KINDS) expect(toInput(scheduled(kind, { useCardFolder: true }), caps).use_card_folder).toBe(false)
      expect(toInput(scheduled('before_due', { useCardFolder: true }), caps).use_card_folder).toBe(true)
      expect(toInput({ ...applyTrigger(filled(), 'moved', { capabilities: caps }), useCardFolder: true }, caps).use_card_folder).toBe(true)
    })
  })

  it('does not check the move columns when the trigger has no card', () => {
    const form = scheduled('daily', { startColumn: 'gone', onFinish: { ...emptyForm(caps).onFinish, alwaysColumn: 'gone' } })
    expect(validateForm(form, caps, { columns: [] }).filter((problem) => /^on_(start|finish)/.test(problem.field))).toEqual([])
  })
})

describe('triggerHasCard', () => {
  it.each([
    ['once', false], ['interval', false], ['daily', false], ['weekly', false], ['before_due', true],
    ['entered_column', true], ['created', true], ['moved', true], ['manual', true],
  ])('%s -> %s', (event, expected) => {
    expect(triggerHasCard(event)).toBe(expected)
  })
})

describe('editorModel, the card folder (lot 3.5)', () => {
  it('needs a project only when the run does not open in the card folder of a trigger with a card', async () => {
    const { needsFolder } = await import('./editorModel.js')
    expect(needsFolder({ useCardFolder: true, triggerEvent: 'manual' })).toBe(false)
    expect(needsFolder({ useCardFolder: true, triggerEvent: 'entered_column' })).toBe(false)
    expect(needsFolder({ useCardFolder: true, triggerEvent: 'before_due' })).toBe(false)
    expect(needsFolder({ useCardFolder: true, triggerEvent: 'daily' })).toBe(true)
    expect(needsFolder({ useCardFolder: false, triggerEvent: 'manual' })).toBe(true)
  })

  it('asks "Escolha o projeto." only when the project is needed', () => {
    const fields = (form) => validateForm(form, caps).map((problem) => problem.field)
    expect(fields(filled({ folderRef: '' }))).not.toContain('folder_ref')
    expect(fields(filled({ folderRef: '', useCardFolder: false }))).toContain('folder_ref')
  })

  it('sends folder_ref null when the form has none, and reads a null folder_ref as empty', () => {
    expect(toInput(filled({ folderRef: '' }), caps).folder_ref).toBeNull()
    expect(toInput(filled({ folderRef: 'proj' }), caps).folder_ref).toBe('proj')
    const form = formFromAutomation(automation({ folder_ref: null }), caps)
    expect(form.folderRef).toBe('')
    expect(form.savedFolderRef).toBe('')
  })

  it('takes the saved project back as the filter when the card folder is marked again, and never invents one', async () => {
    const { applyProjectMode } = await import('./editorModel.js')
    const saved = formFromAutomation(eventAutomation(), caps)
    const fixed = { ...applyProjectMode(saved, false), folderRef: 'other' }
    expect(applyProjectMode(fixed, true).folderRef).toBe('tasknexus')
    const fresh = { ...applyProjectMode(emptyForm(caps), false), folderRef: 'other' }
    expect(applyProjectMode(fresh, true).folderRef).toBe('')
  })

  it('tells the scope of the cards for the texts of the trigger', async () => {
    const { projectScope } = await import('./editorModel.js')
    const names = { nameOf: (key) => `name ${key}`, workspaceNameOf: (key) => `ws ${key}` }
    expect(projectScope(filled({ folderRef: '', triggerEvent: 'entered_column' }), names).mode).toBe('all')
    const byWorkspace = filled({ triggerEvent: 'entered_column', cardFilterKind: 'workspaces', workspaceKeys: ['a', 'b'] })
    expect(projectScope(byWorkspace, names)).toMatchObject({ mode: 'workspaces', name: 'ws a e ws b' })
    expect(projectScope(filled({ useCardFolder: false, triggerEvent: 'entered_column' }), names)).toMatchObject({ mode: 'fixed', name: 'name proj' })
  })
})

describe('editorModel, the slash command (lot 3.5, F2)', () => {
  const claude = CAPABILITIES.capabilities.claude
  const terminal = CAPABILITIES.capabilities.terminal
  const LIST = [
    { name: 'review', handling: 'dispatch' },
    { name: 'model', handling: 'ui' },
    { name: 'login', handling: 'terminal_only' },
  ]
  const problemsOf = (form, commands = LIST) => validateForm(form, caps, { commands }).filter((p) => ['command', 'on_finish.custom'].includes(p.field))

  it('never blocks an unknown name, in the command or in the custom step', () => {
    const form = filled({ command: '/nao-existe agora', onFinish: { ...filled().onFinish, customEnabled: true, custom: '/outro-inexistente' } })
    expect(problemsOf(form)).toEqual([])
    expect(problemsOf(form, null)).toEqual([]) // the list not loaded yet blocks nothing either
  })

  it('blocks a variable as the name and a command the app does not run (ui, terminal_only)', () => {
    expect(slashCommandError('/{{card.title}} x', claude, LIST)).toBe('O nome do comando não pode ser uma variável.')
    expect(slashCommandError('/model opus', claude, LIST)).toBe('Esse comando não é um que o TaskNexus executa.')
    expect(slashCommandError('/LOGIN', claude, LIST)).toBe('Esse comando não é um que o TaskNexus executa.')
    expect(slashCommandError('/review 12', claude, LIST)).toBeNull()
    expect(slashCommandError('/nao-existe', claude, LIST)).toBeNull()
    expect(slashCommandError('plain text', claude, LIST)).toBeNull()
    expect(slashCommandError('/model', terminal, LIST)).toBeNull() // a terminal command is a shell line, never checked
    const form = filled({ command: '/model opus' })
    expect(problemsOf(form).map((p) => [p.field, p.message])).toEqual([
      ['command', 'Esse comando não é um que o TaskNexus executa.'],
    ])
  })

  it('reads the list of the card folder (globals) or of the fixed project', () => {
    const card = { ...emptyForm(caps), useCardFolder: true, triggerEvent: 'manual', folderRef: 'proj' }
    const fixed = { ...card, useCardFolder: false }
    const unpicked = { ...fixed, folderRef: '' }
    expect([slashCommandMode(card), slashCommandFolder(card)]).toEqual(['card', ''])
    expect([slashCommandMode(fixed), slashCommandFolder(fixed)]).toEqual(['fixed', 'proj'])
    expect([slashCommandMode(unpicked), slashCommandFolder(unpicked)]).toEqual(['unpicked', ''])
  })

  it('notices an unknown name only once it is finished and the list is ready', () => {
    const base = { caps: claude, mode: 'fixed', status: 'ready', commands: LIST, settled: true }
    expect(slashCommandNotice('/nao-existe', base)).toEqual({ tone: 'warn', text: 'Não encontrei este comando; o agente recebe o texto como está.' })
    expect(slashCommandNotice('/nao-existe', { ...base, mode: 'card' })).toEqual({
      tone: 'note', text: '/nao-existe não está entre os comandos globais; será conferido na pasta do card ao rodar.',
    })
    expect(slashCommandNotice('/nao-existe', { ...base, settled: false })).toBeNull()
    expect(slashCommandNotice('/nao-existe', { ...base, status: 'loading' })).toBeNull()
    expect(slashCommandNotice('/nao-existe', { ...base, mode: 'unpicked' })).toBeNull()
    expect(slashCommandNotice('/review', base)).toBeNull()
    expect(slashCommandNotice('/', base)).toBeNull()
    expect(slashCommandNotice('/nao-existe', { ...base, caps: CAPABILITIES.capabilities.codex })).toBeNull()
  })
})

describe('the model of the form (lot 3.5, F3)', () => {
  it('reads the list from the capabilities and tells a missing one from an empty one', () => {
    expect(modelsOf(caps).map((item) => item.value)).toEqual(['opus', 'sonnet', 'haiku'])
    expect(modelsOf({ ...caps, models: null })).toBeNull()
    expect(modelsOf({ ...caps, models: undefined })).toBeNull()
    expect(modelsOf({ ...caps, models: [] })).toEqual([])
  })

  it('flags a saved model that left the catalog, and blocks saving with it', () => {
    const problems = validateForm(filled({ model: 'fable' }), caps)
    expect(problems.map((problem) => problem.field)).toEqual(['model'])
    expect(problems[0].message).toMatch(/Este modelo não está mais liberado/)
    expect(modelUnavailable(filled({ model: 'haiku' }), caps)).toBe(false)
    expect(modelUnavailable(filled({ model: 'haiku' }), { ...caps, models: [] })).toBe(true)
  })

  it('flags nothing for the default model or when the catalog could not be read', () => {
    expect(validateForm(filled({ model: null }), caps)).toEqual([])
    expect(validateForm(filled({ model: 'fable' }), { ...caps, models: null })).toEqual([])
    expect(validateForm(filled({ model: 'fable' }), { ...caps, models: undefined })).toEqual([])
  })

  it('round-trips the model through the form and the payload ("Padrão do agente" is null)', () => {
    expect(formFromAutomation(automation({ model: 'haiku' }), caps).model).toBe('haiku')
    expect(formFromAutomation(automation({ model: null }), caps).model).toBeNull()
    expect(toInput(filled({ model: 'haiku' }), caps).model).toBe('haiku')
    expect(toInput(filled({ model: null }), caps).model).toBeNull()
    expect(toInput(filled({ model: '' }), caps).model).toBeNull()
  })

  it('sends the model field to the control of the picker', () => {
    expect(fieldIdFor('model')).toBe('v3-auto-f-model')
  })

  it('lists the model among the losses of a switch to another kind and clears it', () => {
    const form = filled({ model: 'haiku' })
    expect(lossesOnAgentChange(form, caps, 'codex')).toContain('o modelo Haiku')
    expect(lossesOnAgentChange(form, caps, 'pwsh')).toContain('o modelo Haiku')
    expect(lossesOnAgentChange(form, caps, 'claude-main')).toEqual([])
    expect(applyAgentChange(form, caps, 'codex').model).toBeNull()
    expect(applyAgentChange(form, caps, 'pwsh').model).toBeNull()
    expect(applyAgentChange(form, caps, 'claude-main').model).toBe('haiku')
  })

  it('names the model by its value when the catalog no longer has it', () => {
    expect(lossesOnAgentChange(filled({ model: 'fable' }), caps, 'codex')).toContain('o modelo fable')
  })

  it('lists no model loss when no model was chosen', () => {
    expect(lossesOnAgentChange(filled({ model: null }), caps, 'codex').some((item) => item.startsWith('o modelo'))).toBe(false)
  })
})

describe('cloning an automation (card 410)', () => {
  it('names the copy and never goes past 80 characters', () => {
    expect(cloneName('Revisar card')).toBe('Cópia de Revisar card')
    expect(cloneName('x'.repeat(80))).toBe(`Cópia de ${'x'.repeat(71)}`)
    // The limit is counted in code points (as the server does), so an emoji at the cut is never split in half.
    const name = cloneName(`${'x'.repeat(70)}😀😀`)
    expect(Array.from(name)).toHaveLength(80)
    expect(name.endsWith('x😀')).toBe(true)
    expect(cloneName(`${'x'.repeat(70)} tail`)).toBe(`Cópia de ${'x'.repeat(70)}`)
  })

  it.each([
    ['a manual automation that is switched off', automation({ enabled: false }), true],
    ['a card event', eventAutomation({ enabled: true }), false],
    ['a card event with no event', eventAutomation({ enabled: true, trigger_config: {} }), false],
    ['a schedule', scheduleAutomation('daily', { enabled: true }), false],
    ['a schedule of a kind this screen does not know', scheduleAutomation('daily', { enabled: true, trigger_config: { kind: 'lunar' } }), false],
  ])('switches the copy of %s to the starting state of a new one', (_, source, enabled) => {
    expect(cloneForm(source, caps).enabled).toBe(enabled)
  })

  it('never inherits the confirmation of "Aprovar tudo"', () => {
    const source = automation({ permission_mode: 'approve_all', approve_all_confirmed: true, allowed_tools: [] })
    const form = cloneForm(source, caps)
    expect(form).toMatchObject({ permissionMode: 'approve_all', approveAllConfirmed: false })
    expect(toInput(form, caps).approve_all_confirmed).toBe(false)
    expect(validateForm(form, caps).map((problem) => problem.field)).toContain('approve_all_confirmed')
  })

  it.each([
    ['manual', automation({ params: [{ name: 'target', type: 'text', label: 'Alvo', value: 'x' }], model: 'haiku', retry_max: 3 })],
    ['event', eventAutomation({ card_filter: { kind: 'folders', keys: ['a'] }, folder_ref: null, on_finish: { notify: true, move_to_column: 'teste' } })],
    ['schedule', scheduleAutomation('weekly', { enabled: true })],
  ])('sends the same body as editing a %s one, except the name, the switch and the confirmation', (_, source) => {
    const { name, enabled, approve_all_confirmed: confirmed, ...copy } = toInput(cloneForm(source, caps), caps)
    const { name: _name, enabled: _enabled, approve_all_confirmed: _confirmed, ...original } = toInput(formFromAutomation(source, caps), caps)
    expect(copy).toEqual(original)
  })

  it('turns a legacy folder filter into the workspace filter and sends no folder', () => {
    const form = cloneForm(eventAutomation({ folder_filter_workspace: 'ws' }), caps)
    expect(toInput(form, caps)).toMatchObject({ card_filter: { kind: 'workspaces', keys: ['ws'] }, folder_ref: null })
  })

  it('tells which problems are inherited from the source and shown when the copy opens', () => {
    for (const field of ['agent_id', 'trigger_config.column', 'trigger_config.columns', 'on_start.move_to_column', 'on_finish.move_to_column',
      'on_finish.move_by_questions.open', 'on_finish.move_by_questions.none', 'on_finish.move_on_failure', 'max_duration_seconds', 'idle_end_seconds', 'params.target']) {
      expect(isCloneOpenField(field)).toBe(true)
    }
    for (const field of ['name', 'command', 'allowed_tools', 'approve_all_confirmed', 'model']) expect(isCloneOpenField(field)).toBe(false)
  })
})

describe('card moves of the editor (card 465)', () => {
  const byQuestions = (extra = {}) => ({ ...emptyForm(caps).onFinish, finishMode: 'by_questions', ...extra })
  const board = [{ slug: 'fazendo', label: 'Fazendo' }, { slug: 'feito', label: 'Feito', isDone: true }]

  it('reads the start step and the destinations that depend on the questions, and sends them back', () => {
    const saved = eventAutomation({
      on_start: { move_to_column: 'review' },
      on_finish: { notify: true, move_by_questions: { open: 'a_fazer' }, move_on_failure: 'teste' },
      max_concurrent_runs: 2,
    })
    const form = formFromAutomation(saved, caps)
    expect(form).toMatchObject({ startColumn: 'review', onFinish: { finishMode: 'by_questions', openColumn: 'a_fazer', noneColumn: '', failureColumn: 'teste' } })
    expect(toInput(form, caps)).toMatchObject({ on_start: saved.on_start, on_finish: saved.on_finish, max_concurrent_runs: 2 })
  })

  it('sends {} to clear the start step, also when the trigger lost its card', () => {
    expect(toInput(filled(), caps).on_start).toEqual({})
    const noCard = { ...applyTrigger(filled({ startColumn: 'review' }), 'daily', { capabilities: caps }) }
    expect(toInput(noCard, caps).on_start).toEqual({})
    expect(noCard.startColumn).toBe('review')
  })

  it('sends only the destinations of the selected mode and keeps the others in the form', () => {
    const onFinish = byQuestions({ alwaysColumn: 'teste', openColumn: 'a_fazer', noneColumn: 'review' })
    expect(toInput(filled({ onFinish }), caps).on_finish).toEqual({ move_by_questions: { open: 'a_fazer', none: 'review' } })
    expect(toInput(filled({ onFinish: { ...onFinish, finishMode: 'always' } }), caps).on_finish).toEqual({ move_to_column: 'teste' })
  })

  it('leaves move_by_questions out when no destination moves', () => {
    expect(toInput(filled({ onFinish: byQuestions({ openColumn: '' }) }), caps).on_finish).toEqual({})
    expect(toInput(filled({ onFinish: byQuestions() }), caps).on_finish).toEqual({})
  })

  it('names the field of each column that is gone, and ignores the ones of the other mode', () => {
    const form = filled({ startColumn: 'x', onFinish: byQuestions({ alwaysColumn: 'hidden', openColumn: 'x', noneColumn: 'y', failureColumn: 'z' }) })
    expect(validateForm(form, caps, { columns: board }).map((problem) => problem.field)).toEqual([
      'on_start.move_to_column', 'on_finish.move_by_questions.open', 'on_finish.move_by_questions.none', 'on_finish.move_on_failure',
    ])
  })

  it('refuses the done column at the start only', () => {
    const form = filled({ startColumn: 'feito', onFinish: { ...emptyForm(caps).onFinish, alwaysColumn: 'feito' } })
    const problems = validateForm(form, caps, { columns: board })
    expect(problems.map((problem) => problem.field)).toEqual(['on_start.move_to_column'])
    expect(problems[0].message).toMatch(/concluídos/)
  })

  it('gives every new field its own control', () => {
    expect(['on_start.move_to_column', 'on_finish.move_by_questions', 'on_finish.move_by_questions.open', 'on_finish.move_by_questions.none', 'on_finish.move_on_failure'].map(fieldIdFor))
      .toEqual(['v3-auto-f-onstart-move', 'v3-auto-f-onfinish-mode', 'v3-auto-f-onfinish-open', 'v3-auto-f-onfinish-none', 'v3-auto-f-onfinish-failure'])
  })

  describe('flowWarnings', () => {
    const codes = (form, kind = 'claude') => flowWarnings(form, { kind }).map((warning) => warning.code)

    it('is empty without a move or a condition', () => {
      expect(codes(filled())).toEqual([])
    })

    it('asks for the destination of a question until one is chosen, "stay" included', () => {
      expect(codes(filled({ onFinish: byQuestions() }))).toContain('open_destination_missing')
      expect(codes(filled({ onFinish: byQuestions({ openColumn: '' }) }))).not.toContain('open_destination_missing')
    })

    it('says when the agent cannot create questions', () => {
      const onFinish = byQuestions({ openColumn: 'teste' })
      expect(codes(filled({ onFinish }))).toContain('ask_not_allowed')
      expect(codes(filled({ onFinish, allowedTools: ['mcp__escritorio-cards__perguntar_card'] }))).not.toContain('ask_not_allowed')
      expect(codes(filled({ onFinish, permissionMode: 'approve_all' }))).not.toContain('ask_not_allowed')
      expect(codes(filled({ onFinish }), 'codex')).toContain('agent_cannot_ask')
    })

    it('points at the destination that is the column of the trigger', () => {
      const trigger = { ...applyTrigger(filled(), 'entered_column', { capabilities: caps }), triggerColumn: 'review' }
      const form = { ...trigger, startColumn: 'review', onFinish: { ...trigger.onFinish, failureColumn: 'review' } }
      expect(flowWarnings(form).filter((warning) => warning.code.endsWith('_is_trigger'))).toEqual([
        { code: 'start_is_trigger', field: 'on_start.move_to_column', params: {} },
        { code: 'destination_is_trigger', field: 'on_finish.move_on_failure', params: { event: 'entered_column' } },
      ])
    })

    it('warns about a destination on the column a card left, but not about the start', () => {
      const trigger = { ...applyTrigger(filled(), 'left_column', { capabilities: caps }), triggerColumn: 'review' }
      const form = { ...trigger, startColumn: 'review', onFinish: { ...trigger.onFinish, alwaysColumn: 'review' } }
      expect(codes(form).filter((code) => code.endsWith('_is_trigger'))).toEqual(['destination_is_trigger'])
    })

    it('says, for any move, that the command need not ask for it and that other automations may react', () => {
      expect(codes(filled({ startColumn: 'teste' }))).toEqual(['command_need_not_move', 'other_automations'])
    })

    it('only says the moves are dropped when the trigger has no card', () => {
      const form = applyTrigger(filled({ startColumn: 'teste' }), 'daily', { capabilities: caps })
      expect(codes(form)).toEqual(['moves_need_card'])
    })
  })

  describe('in words', () => {
    const label = (slug) => slug.toUpperCase()

    it('says the condition and the failure', () => {
      expect(onFinishPhrase({ move_by_questions: { open: 'a', none: 'b' }, move_on_failure: 'c' }, label))
        .toBe('mover o card para A se houver pergunta sem resposta ou para B se não houver e mover o card para C se falhar')
      expect(onFinishPhrase({ move_by_questions: { none: 'b' } }, label)).toBe('mover o card para B se não houver pergunta sem resposta')
    })

    it('says the start in the sentence of the list', () => {
      expect(summarySentence(automation({ on_start: { move_to_column: 'a' } }), label)).toMatch(/\{\{card\.id\}\}\. Ao começar, a automação move o card para A$/)
      expect(summarySentence(automation(), label)).toMatch(/\{\{card\.id\}\}$/)
    })
  })
})

describe('the pause on questions (card 465)', () => {
  const claude = caps.capabilities.claude
  const paused = (extra = {}) => filled({
    onFinish: { ...emptyForm(caps).onFinish, pause: true, finishMode: 'by_questions', openColumn: 'review', noneColumn: 'teste', ...extra },
  })

  const shipped = FEATURES.pauseOnQuestions
  beforeEach(() => {
    FEATURES.pauseOnQuestions = true
  })
  afterEach(() => {
    FEATURES.pauseOnQuestions = shipped
  })

  it('sends the pause without a destination for an open question, and keeps the choice in the form', () => {
    const form = paused()
    expect(toInput(form, caps).on_finish).toEqual({ pause_on_questions: true, move_by_questions: { none: 'teste' } })
    const off = { ...form, onFinish: { ...form.onFinish, pause: false } }
    expect(toInput(off, caps).on_finish).toEqual({ move_by_questions: { open: 'review', none: 'teste' } })
  })

  it('works with the destination that is always the same', () => {
    const form = paused({ finishMode: 'always', alwaysColumn: 'teste' })
    expect(toInput(form, caps).on_finish).toEqual({ pause_on_questions: true, move_to_column: 'teste' })
  })

  it('reopens a saved pause with the question destination still to be chosen', () => {
    const saved = automation({ on_finish: { pause_on_questions: true, move_by_questions: { none: 'teste' } } })
    expect(formFromAutomation(saved, caps).onFinish).toMatchObject({ pause: true, openColumn: null, noneColumn: 'teste' })
  })

  it('is not sent for an agent that cannot go on with the answers', () => {
    const form = { ...paused(), agentId: caps.agents.find((agent) => agent.kind === 'codex').id }
    expect(toInput(form, caps).on_finish.pause_on_questions).toBeUndefined()
  })

  it('is not sent while the feature is off', () => {
    FEATURES.pauseOnQuestions = false
    expect(toInput(paused(), caps).on_finish).toEqual({ move_by_questions: { open: 'review', none: 'teste' } })
  })

  it('warns that the agent may not ask, on the switch, and asks for no question destination', () => {
    const form = paused({ openColumn: null })
    const warnings = flowWarnings(form, { kind: 'claude', agentCaps: claude })
    expect(warnings.map((warning) => warning.code)).not.toContain('open_destination_missing')
    expect(warnings.find((warning) => warning.code === 'ask_not_allowed').field).toBe('on_finish.pause_on_questions')
    expect(fieldIdFor('on_finish.pause_on_questions')).toBe('v3-auto-f-onfinish-pause')
  })

  it('says the pause in the phrase of what happens at the end', () => {
    expect(onFinishPhrase({ pause_on_questions: true, notify: true })).toBe('pausar enquanto houver pergunta sem resposta e avisar')
  })
})
