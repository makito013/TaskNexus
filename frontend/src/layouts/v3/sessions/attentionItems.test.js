import { describe, it, expect } from 'vitest'
import { run } from '../modules/automations/automationsFixtures.js'
import { buildAttentionItems, pendingOf } from './attentionItems.js'

const KEY = 'acme/site::claude::a1'
const PTY_KEY = 'acme/site::codex::p1'
const AGENTS = [{ id: 'claude', nome: 'Claude' }, { id: 'codex', nome: 'Codex' }]

const chat = (extra = {}) => ({
  session_key: KEY, project_ref: 'acme/site', agent_id: 'claude', display_name: 'Deploy', needs_attention: true,
  attention_kind: 'question', live_status: 'idle', pending_permissions: 0, updated_at: 100, ...extra,
})
const finishedChat = (extra = {}) => chat({ attention_kind: 'finished', ...extra })
const failedRun = (extra = {}) => run({ id: 'r1', status: 'failed', ended_at: 50, project_ref: 'acme/api', ...extra })
const attemptOn = (field, key, extra = {}) => ({ attempt_no: 1, agent_id: 'codex', [field]: key, ...extra })

const build = (input) => buildAttentionItems({ agents: AGENTS, projectName: (ref) => ref?.split('/').pop() ?? '', ...input })
const types = (input) => build(input).map((item) => item.type)

describe('buildAttentionItems: conversations', () => {
  it('describes a chat that asks', () => {
    expect(build({ chats: [chat()] })).toEqual([{
      id: `chat:${KEY}`, type: 'request', product: 'projects', agentName: 'Claude', name: 'Deploy', projectName: 'site',
      since: 100, target: `/projects/chat/${encodeURIComponent(KEY)}`,
    }])
  })

  it.each([
    ['a question', chat(), ['request']],
    ['a finished turn', finishedChat(), ['done']],
    ['a live permission with no kind', chat({ needs_attention: false, attention_kind: null, live_status: 'awaiting_permission' }), ['request']],
    ['a pending permission marked finished', finishedChat({ pending_permissions: 2 }), ['request']],
    ['a kind left behind after the ack', chat({ needs_attention: false }), []],
    ['a finished kind left behind after the ack', finishedChat({ needs_attention: false }), []],
    ['attention with no kind', chat({ attention_kind: null }), []],
    ['attention with an unknown kind', chat({ attention_kind: 'other' }), []],
  ])('reads %s', (_label, row, expected) => {
    expect(types({ chats: [row] })).toEqual(expected)
  })

  it('lists a codex terminal that asks, named after its agent, with the project of its key and no moment', () => {
    const [item] = build({ ptyPersisted: { [PTY_KEY]: { needs_attention: true, attention_kind: 'question', display_name: '  ' } } })
    expect(item).toMatchObject({ type: 'request', agentName: 'Codex', name: 'Codex', projectName: 'site', since: null })
  })

  it('leaves the project empty for an automation terminal key and for a chat without project', () => {
    const [terminal] = build({ ptyPersisted: { 'automation:77': { needs_attention: true, attention_kind: 'question' } } })
    expect(terminal).toMatchObject({ projectName: '', agentName: null, name: 'Nova conversa' })
    const [orphan] = build({ chats: [chat({ project_ref: null })] })
    expect(orphan.projectName).toBe('')
  })

  it('falls back to the agent id when the agent is unknown', () => {
    const [item] = build({ chats: [chat({ agent_id: 'gemini', display_name: null })] })
    expect(item).toMatchObject({ agentName: 'gemini', name: 'gemini' })
  })

  it('makes one item of a key found in two sources, the request winning over done', () => {
    const items = build({ chats: [finishedChat()], ptyPersisted: { [KEY]: { needs_attention: true, attention_kind: 'question' } } })
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ type: 'request', name: 'Deploy', since: 100 })
  })

  it('drops the open conversation before anything else', () => {
    expect(build({ chats: [chat()], ptyPersisted: { [KEY]: { needs_attention: true, attention_kind: 'question' } }, openKey: KEY })).toEqual([])
  })

  it('keeps the request of a hidden chat and drops its finished turn, unless it also lives elsewhere', () => {
    expect(types({ hiddenChats: [chat({ automation_run_id: 'old' })] })).toEqual(['request'])
    expect(types({ hiddenChats: [finishedChat()] })).toEqual([])
    expect(types({ hiddenChats: [finishedChat()], ptyPersisted: { [KEY]: { needs_attention: false } } })).toEqual(['done'])
  })

  it.each([
    ['its origin', { chats: [chat({ origin: 'automation' })] }],
    ['its run id', { chats: [chat({ automation_run_id: 'gone' })] }],
    ['being hidden', { hiddenChats: [chat()] }],
  ])('counts a chat as of Automações by %s', (_label, input) => {
    expect(build(input)[0].product).toBe('automations')
  })
})

describe('buildAttentionItems: runs', () => {
  it('describes a failed run', () => {
    expect(build({ runs: [failedRun({ attempts: [{ attempt_no: 1, agent_id: 'codex' }] })] })).toEqual([{
      id: 'run:r1', type: 'problem', product: 'automations', agentName: 'Codex', name: 'Revisar card', projectName: 'api',
      since: 50, target: '/automations/runs?run=r1',
    }])
  })

  it('names the engine of a run that never started an attempt', () => {
    expect(build({ runs: [failedRun()] })[0].agentName).toBe('claude')
  })

  it.each([
    ['failed and unseen', failedRun(), ['problem']],
    ['interrupted and unseen', failedRun({ status: 'interrupted' }), ['problem']],
    ['failed and seen', failedRun({ ended_at: 10 }), []],
    ['interrupted and seen', failedRun({ status: 'interrupted', ended_at: 10 }), []],
    ['failed and triaged', failedRun({ triage: 'error' }), []],
    ['interrupted and triaged', failedRun({ status: 'interrupted', triage: 'done' }), []],
    ['cancelled', failedRun({ status: 'cancelled' }), []],
    ['skipped', failedRun({ status: 'skipped', attention_at: 60 }), []],
    ['waiting for a retry', failedRun({ status: 'waiting_retry', attention_at: 60 }), []],
    ['seen but asking for attention', failedRun({ ended_at: 10, attention_at: 60 }), ['problem']],
    ['ended with warnings', failedRun({ status: 'succeeded_with_warnings', ended_at: 10 }), ['problem']],
  ])('reads a run %s', (_label, value, expected) => {
    expect(types({ runs: [value], seen: { at: 20, byId: {} } })).toEqual(expected)
  })

  it('drops a successful run once its notice was acknowledged', () => {
    const notice = failedRun({ status: 'succeeded', attention_at: 60 })
    expect(types({ runs: [notice] })).toEqual(['problem'])
    expect(types({ runs: [{ ...notice, attention_at: null }] })).toEqual([])
  })

  it.each(['failed', 'interrupted'])('drops a %s run marked as seen, even while it still asks for attention', (status) => {
    const marked = failedRun({ status, attention_at: 60 })
    expect(types({ runs: [marked], seen: { at: 0, byId: { r1: 50 } } })).toEqual([])
  })

  it('keeps the older and the newer failures of a marked one', () => {
    const runs = [failedRun({ id: 'older', ended_at: 40 }), failedRun(), failedRun({ id: 'newer', ended_at: 60 })]
    const items = build({ runs, seen: { at: 0, byId: { r1: 50 } } })
    expect(items.map((item) => item.id)).toEqual(['run:older', 'run:newer'])
  })

  it('tells again of a marked run that failed once more', () => {
    expect(types({ runs: [failedRun({ ended_at: 70 })], seen: { at: 0, byId: { r1: 50 } } })).toEqual(['problem'])
  })

  it('keeps one item for a run that repeats in the list', () => {
    expect(build({ runs: [failedRun(), failedRun()] })).toHaveLength(1)
  })
})

describe('buildAttentionItems: a run and its conversation', () => {
  const linked = (extra = {}) => failedRun({ attempts: [attemptOn('chat_session_key', KEY)], ...extra })

  it('lets the request win, under the names of the run', () => {
    const items = build({ chats: [chat()], runs: [linked()] })
    expect(items).toEqual([expect.objectContaining({
      id: `chat:${KEY}`, type: 'request', product: 'automations', name: 'Revisar card', projectName: 'api', agentName: 'Claude',
    })])
  })

  it('lets the problem win over a finished turn', () => {
    expect(build({ chats: [finishedChat()], runs: [linked()] })).toEqual([expect.objectContaining({ id: 'run:r1', type: 'problem' })])
  })

  it.each([
    ['marked as seen', {}, { at: 0, byId: { r1: 50 } }],
    ['seen with the errors', {}, { at: 60, byId: {} }],
    ['triaged', { triage: 'error' }, undefined],
    ['interrupted and marked', { status: 'interrupted' }, { at: 0, byId: { r1: 50 } }],
  ])('does not bring back the finished turn of a failed run %s', (_label, extra, seen) => {
    expect(build({ chats: [finishedChat()], runs: [linked(extra)], seen })).toEqual([])
  })

  it('still lets a request of the chat of a marked run through', () => {
    const items = build({ chats: [chat()], runs: [linked()], seen: { at: 0, byId: { r1: 50 } } })
    expect(items).toEqual([expect.objectContaining({ id: `chat:${KEY}`, type: 'request' })])
  })

  it('knows the chat of a marked run that is no longer listed', () => {
    const seen = { at: 0, byId: { r1: 50 } }
    expect(types({ chats: [finishedChat({ automation_run_id: 'r1' })], seen })).toEqual([])
    expect(types({ chats: [chat({ automation_run_id: 'r1' })], seen })).toEqual(['request'])
    expect(types({ chats: [finishedChat({ automation_run_id: 'r2' })], seen })).toEqual(['done'])
  })

  it('tells the finished turn of a marked run that later succeeded', () => {
    const input = { chats: [finishedChat()], runs: [linked({ status: 'succeeded' })], seen: { at: 0, byId: { r1: 50 } } }
    expect(types(input)).toEqual(['done'])
  })

  it('leaves the finished turn of a run that needs nothing', () => {
    const items = build({ chats: [finishedChat()], runs: [linked({ status: 'succeeded' })] })
    expect(items).toEqual([expect.objectContaining({ type: 'done', product: 'automations', name: 'Revisar card' })])
  })

  it.each(['running', 'waiting_retry'])('drops the finished turn while the run is %s', (status) => {
    expect(build({ chats: [finishedChat()], runs: [linked({ status })] })).toEqual([])
  })

  it('links by the terminal key of any attempt and by the run id of the chat', () => {
    const terminal = build({
      ptyPersisted: { [PTY_KEY]: { needs_attention: true, attention_kind: 'question' } },
      runs: [failedRun({ attempts: [attemptOn('pty_key', PTY_KEY), { attempt_no: 2, agent_id: 'claude' }] })],
    })
    expect(terminal).toEqual([expect.objectContaining({ type: 'request', product: 'automations', name: 'Revisar card' })])
    const byId = build({ chats: [chat({ automation_run_id: 'r1' })], runs: [failedRun()] })
    expect(byId).toEqual([expect.objectContaining({ id: `chat:${KEY}`, type: 'request' })])
  })

  it('keeps the problem of the run while its conversation is open', () => {
    expect(build({ chats: [chat()], runs: [linked()], openKey: KEY })).toEqual([expect.objectContaining({ id: 'run:r1' })])
  })
})

describe('buildAttentionItems: order', () => {
  it('sorts requests, problems and finished turns, oldest first, unknown moments last, then by id', () => {
    const items = build({
      chats: [
        finishedChat({ session_key: 'd', updated_at: 1 }),
        chat({ session_key: 'b', updated_at: 90 }),
        chat({ session_key: 'c', updated_at: 80 }),
      ],
      ptyPersisted: {
        z: { needs_attention: true, attention_kind: 'question' },
        a: { needs_attention: true, attention_kind: 'question' },
      },
      runs: [failedRun()],
    })
    expect(items.map((item) => item.id)).toEqual(['chat:c', 'chat:b', 'chat:a', 'chat:z', 'run:r1', 'chat:d'])
  })
})

describe('pendingOf', () => {
  const pending = (input) => pendingOf(build(input), input.runs ?? [])

  it('counts the requests by product, and nothing of a finished turn', () => {
    const chats = [chat(), finishedChat({ session_key: 'acme/site::claude::b2' })]
    expect(pending({ chats })).toEqual({ requests: { projects: 1, automations: 0 }, problems: [] })
  })

  it('counts a run that asks as a request only', () => {
    const runs = [failedRun({ attempts: [attemptOn('chat_session_key', KEY)] })]
    expect(pending({ chats: [chat()], runs })).toEqual({ requests: { projects: 0, automations: 1 }, problems: [] })
  })

  it('takes the end of a failed run as its instant, and the attention mark only without one', () => {
    const runs = [
      failedRun({ ended_at: 50, attention_at: 900 }),
      failedRun({ id: 'r2', status: 'succeeded', ended_at: null, attention_at: 70 }),
    ]
    expect(pending({ runs }).problems).toEqual(expect.arrayContaining([{ runId: 'r1', at: 50 }, { runId: 'r2', at: 70 }]))
  })
})

describe('buildAttentionItems: cards', () => {
  const cardRow = { card_id: 3, titulo: 'Fix login', projeto_id: '', count: 1, last_question_id: 9, since: 5 }

  it('makes one request of the board per card', () => {
    expect(buildAttentionItems({ cards: [cardRow] })).toEqual([{
      id: 'card:3', type: 'request', product: 'board', agentName: null, name: 'Fix login', projectName: '', since: 5,
      target: '/board?card=3', lastQuestionId: 9,
    }])
  })

  it('leaves the counts of the rail as numbers', () => {
    expect(pendingOf(buildAttentionItems({ cards: [cardRow] }), []).requests).toEqual({ projects: 0, automations: 0 })
  })
})

describe('buildAttentionItems: a paused run (card 465)', () => {
  it('never announces its chat as finished', () => {
    const paused = run({ id: 'r1', status: 'waiting_answers' })
    expect(types({ chats: [finishedChat({ automation_run_id: 'r1' })], runs: [paused] })).toEqual([])
  })
})
