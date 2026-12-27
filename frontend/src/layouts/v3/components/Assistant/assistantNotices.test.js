import { describe, it, expect } from 'vitest'
import {
  DONE_WAIT_MS, NOTHING_READ, actOnReport, arrivalTexts, bubbleQueue, closeNotices, ignoreNotices, noticesOf,
  pendingCount, pickBubble, reportNotice, robotLabel, robotState, syncItems, syncReport, talkLines,
} from './assistantNotices.js'

const READY = { chats: 'ready', terminals: 'ready', runs: 'ready' }
const ALL_READ = { chats: true, terminals: true }

const chatItem = (key, type = 'request', extra = {}) => ({
  id: `chat:${key}`, type, product: 'projects', agentName: 'Claude', name: 'Deploy', projectName: 'site', since: 1,
  target: `/projects/chat/${key}`, ...extra,
})
const runItem = (id) => ({
  id: `run:${id}`, type: 'problem', product: 'automations', agentName: null, name: 'Revisar card', projectName: 'site',
  since: 1, target: `/automations/runs?run=${id}`,
})
const take = (marks, items, extra = {}) => {
  const { open = { key: null, type: null }, held = [] } = extra
  return syncItems(marks, {
    notices: noticesOf(items, open.key, held), sources: READY, read: ALL_READ, now: 0, talkOpen: false, ...extra, open, held,
  })
}
const bubbleOf = (items, marks, extra = {}) => {
  const notices = noticesOf(items, null)
  const queue = bubbleQueue({ notices, marks, report: null, shownKey: null, now: 0, ...extra })
  return pickBubble({ queue, waiting: notices.filter((notice) => notice.kind === 'request').length, shownKey: null, held: false, ...extra })
}

describe('the texts', () => {
  const textOf = (item) => noticesOf([item], null)[0].text

  it('says who and where, and leaves out what is not known', () => {
    expect(textOf(chatItem('a'))).toBe('Claude está esperando você em site.')
    expect(textOf(chatItem('a', 'done'))).toBe('Claude terminou em site.')
    expect(textOf(runItem('1'))).toBe('A automação “Revisar card” precisa de atenção.')
    expect(textOf(chatItem('a', 'request', { projectName: '' }))).toBe('Claude está esperando você.')
    expect(textOf(chatItem('a', 'done', { agentName: null }))).toBe('Um chat terminou em site.')
  })

  it('carries the product, the destination and a name for the repeated buttons', () => {
    expect(noticesOf([runItem('1')], null)[0]).toMatchObject({
      label: 'Automações', target: '/automations/runs?run=1', name: 'Revisar card, site',
    })
  })

  it('names the robot with its state and how many notices there are', () => {
    expect(robotLabel({ name: 'Kan', stateLabel: 'ocioso', count: 0 })).toBe('Assistente Kan, ocioso. 0 avisos. Abrir')
    expect(robotLabel({ name: 'Kan', stateLabel: 'em alerta', count: 1 })).toBe('Assistente Kan, em alerta. 1 aviso. Abrir')
  })
})

describe('taking the items in', () => {
  it('tells each notice once', () => {
    const first = take({}, [chatItem('a')])
    expect(first.arrived.map((notice) => notice.key)).toEqual(['chat:a|request'])
    expect(take(first.marks, [chatItem('a')]).arrived).toEqual([])
  })

  it('tells a chat that goes from finished to asking', () => {
    const { marks } = take({}, [chatItem('a', 'done')])
    expect(take(marks, [chatItem('a')]).arrived).toHaveLength(1)
  })

  it('takes what had already finished in silence on the first read of each source', () => {
    const first = take({}, [chatItem('a', 'done')], { read: NOTHING_READ, sources: { ...READY, terminals: 'failed' } })
    expect(first.arrived).toEqual([])
    expect(bubbleOf([chatItem('a', 'done')], first.marks)).toBeNull()
    expect(first.read).toEqual({ chats: true, terminals: false })
    // The terminals never answer: a chat that finishes now is still told.
    const next = take(first.marks, [chatItem('a', 'done'), chatItem('b', 'done')], { read: first.read, sources: { ...READY, terminals: 'failed' } })
    expect(next.arrived).toHaveLength(1)
    // They answer at last: what they bring is old.
    expect(take(next.marks, [chatItem('c', 'done')], { read: first.read }).arrived).toEqual([])
  })

  it('forgets a notice that went away, so that it is told again', () => {
    const items = [chatItem('a')]
    const ignored = ignoreNotices(take({}, items).marks, noticesOf(items, null))
    const gone = take(ignored, [])
    expect(gone.marks).toEqual({})
    expect(take(gone.marks, items).arrived).toHaveLength(1)
  })

  it('keeps an "Ignorar" through a failed read of its own source', () => {
    const items = [chatItem('a'), runItem('1')]
    const { marks } = take({}, items)
    expect(Object.keys(take(marks, [], { sources: { ...READY, terminals: 'failed' } }).marks)).toEqual(['chat:a|request'])
    expect(Object.keys(take(marks, [], { sources: { ...READY, runs: 'failed' } }).marks)).toEqual(['run:1|problem'])
  })

  it('leaves the open chat out and keeps what was done about it', () => {
    const items = [chatItem('a')]
    const { marks } = take({}, items)
    const closed = closeNotices(marks, noticesOf(items, null))
    const inside = take(closed, items, { open: { key: 'a', type: 'request', waiting: true } })
    expect(inside.arrived).toEqual([])
    expect(inside.marks).toEqual(closed)
    expect(take(inside.marks, items).arrived).toEqual([])
  })

  it.each([
    ['the list says so', { type: null }],
    ['the chat itself says so, before the list', { type: 'request', waiting: false }],
  ])('forgets an "Ignorar" once the open chat was answered, when %s', (_label, open) => {
    const items = [chatItem('a')]
    const ignored = ignoreNotices(take({}, items).marks, noticesOf(items, null))
    const inside = take(ignored, items, { open: { key: 'a', ...open } })
    expect(inside.marks).toEqual({})
    // It asked again meanwhile: another request.
    expect(take(inside.marks, items).arrived).toHaveLength(1)
  })

  it('keeps an "Ignorar" while it is not known whether the open chat was answered', () => {
    const items = [chatItem('a')]
    const ignored = ignoreNotices(take({}, items).marks, noticesOf(items, null))
    expect(take(ignored, items, { open: { key: 'a', type: 'request' } }).marks).toEqual(ignored)
    expect(take(ignored, items, { open: { key: 'a', type: null }, sources: { ...READY, chats: 'failed' } }).marks).toEqual(ignored)
  })

  it('waits for what is held, without taking it in or forgetting it', () => {
    const items = [chatItem('a', 'done')]
    const held = ['chat:a|done']
    expect(take({}, items, { held })).toMatchObject({ marks: {}, arrived: [] })
    expect(take({}, items).arrived).toHaveLength(1)
    const { marks } = take({}, items)
    expect(take(marks, items, { held }).marks).toEqual(marks)
  })

  it('announces but opens no bubble while the conversation is open', () => {
    const { marks, arrived } = take({}, [chatItem('a')], { talkOpen: true })
    expect(arrived).toHaveLength(1)
    expect(bubbleOf([chatItem('a')], marks)).toBeNull()
  })

  it('says one summary first and each text later', () => {
    const arrived = noticesOf([chatItem('a'), runItem('1'), chatItem('b', 'done')], null)
    expect(arrivalTexts(arrived, true)).toEqual(['2 avisos esperando você.'])
    expect(arrivalTexts(arrived.slice(0, 1), true)).toEqual(['1 aviso esperando você.'])
    expect(arrivalTexts(arrived.slice(2), true)).toEqual([])
    expect(arrivalTexts(arrived.slice(0, 2), false)).toEqual(['Claude está esperando você em site.', 'A automação “Revisar card” precisa de atenção.'])
  })
})

describe('the bubble', () => {
  const items = [chatItem('a'), chatItem('b'), runItem('1'), chatItem('c', 'done')]
  const { marks } = take({}, items)
  const sticky = reportNotice({ moduleId: 'tasks', message: 'Falhou.', bubble: 'sticky', actions: [{ label: 'Tentar de novo' }] })

  it('shows one at a time: requests, problems, finished and then the screen', () => {
    let current = marks
    const seen = []
    for (let bubble = bubbleOf(items, current, { report: sticky }); bubble; bubble = bubbleOf(items, current, { report: sticky })) {
      seen.push([bubble.key, bubble.total])
      current = closeNotices(current, [bubble])
    }
    expect(seen).toEqual([
      ['chat:a|request', 5], ['chat:b|request', 4], ['run:1|problem', 3], ['chat:c|done', 2], ['screen:tasks:Tentar de novo', 1],
    ])
  })

  it('has nothing for an item that was not taken in yet', () => {
    expect(bubbleOf(items, {})).toBeNull()
  })

  it('groups four requests, and dismissing the group takes all of them', () => {
    const many = ['a', 'b', 'c', 'd'].map((key) => chatItem(key))
    const taken = take({}, many).marks
    const group = bubbleOf(many, taken)
    expect(group).toMatchObject({ kind: 'group', text: '4 chats esperando você.' })
    expect(bubbleOf(many, closeNotices(taken, group.members))).toBeNull()
    expect(bubbleOf(many.slice(0, 3), taken).key).toBe('chat:a|request')
  })

  it('stays the same while it holds the focus', () => {
    expect(bubbleOf(items, marks, { shownKey: 'run:1|problem', held: true }).key).toBe('run:1|problem')
    expect(bubbleOf(items.slice(0, 2), marks, { shownKey: 'run:1|problem', held: true }).key).toBe('chat:a|request')
    const many = ['a', 'b', 'c', 'd'].map((key) => chatItem(key))
    expect(bubbleOf(many, take({}, many).marks, { shownKey: 'chat:b|request', held: true }).key).toBe('chat:b|request')
  })

  it('drops a "finished" that waited too long, but not the one on the screen', () => {
    const done = [chatItem('c', 'done')]
    const late = { now: DONE_WAIT_MS + 1 }
    expect(bubbleOf(done, marks, late)).toBeNull()
    expect(bubbleOf(done, marks, { ...late, shownKey: 'chat:c|done' }).key).toBe('chat:c|done')
  })

  it('counts on the badge the requests and problems that were not ignored', () => {
    const notices = noticesOf(items, null)
    expect(pendingCount(notices, marks)).toBe(3)
    expect(pendingCount(notices, closeNotices(marks, notices))).toBe(3)
    expect(pendingCount(notices, ignoreNotices(marks, notices.slice(0, 1)))).toBe(2)
  })
})

describe('the report of the screen', () => {
  const failure = { moduleId: 'board', message: 'Falhou.', state: 'alert', bubble: 'sticky', actions: [{ label: 'Tentar de novo' }] }
  const fine = { moduleId: 'board', message: 'Pronto.', state: 'idle', actions: [] }
  const reading = { ...fine, loading: true }
  const key = 'screen:board:Tentar de novo'
  const closed = closeNotices({}, [reportNotice(failure)])

  it('is a notice only when the screen asks for a bubble', () => {
    expect(reportNotice(null)).toBeNull()
    expect(reportNotice(fine)).toBeNull()
    expect(reportNotice(failure)).toMatchObject({ key, kind: 'sticky', label: 'Board' })
    expect(reportNotice({ moduleId: 'projects', message: 'x', bubble: 'brief', scope: 'k', turnKey: 7 }).key).toBe('brief:k:7')
  })

  it('is forgotten when its action is gone, not while reading, passing by or on another screen', () => {
    expect(syncReport(closed, fine, true)).toEqual({})
    for (const [report, settled] of [[failure, true], [reading, true], [{ ...fine, state: 'thinking' }, true], [fine, false], [null, true]]) {
      expect(syncReport(closed, report, settled)).toHaveProperty([key, 'closed'], true)
    }
    expect(syncReport(closed, { ...fine, moduleId: 'tasks' }, true)).toHaveProperty([key, 'closed'], true)
  })

  it('stays closed when only the bubble of the report goes and its action stays', () => {
    expect(syncReport(closed, { ...failure, bubble: undefined, state: 'idle' }, true)).toBe(closed)
  })

  it('is told again when the retry the person asked for fails, and not after a trip to another screen', () => {
    const acted = actOnReport({}, reportNotice(failure))
    expect(acted[key]).toMatchObject({ closed: true, acted: true })
    expect(syncReport(acted, reading, false)).toEqual({})
    expect(syncReport(syncReport(acted, null, true), reading, false)).toHaveProperty([key, 'closed'], true)
  })

  it('of a chat settles nothing of Projetos', () => {
    const projects = closeNotices({}, [reportNotice({ ...failure, moduleId: 'projects' })])
    expect(syncReport(projects, { ...fine, moduleId: 'projects', scope: 'k' }, true)).toBe(projects)
  })
})

describe('the robot', () => {
  it('has one state at a time, in order', () => {
    const all = { busy: true, alert: true, talking: true, working: true, asleep: true }
    expect(robotState(all)).toBe('listening')
    expect(robotState({ ...all, busy: false })).toBe('alert')
    expect(robotState({ ...all, busy: false, alert: false })).toBe('talking')
    expect(robotState({ working: true, asleep: true })).toBe('thinking')
    expect(robotState({ asleep: true })).toBe('sleeping')
    expect(robotState({})).toBe('idle')
  })
})

describe('the lines of the conversation', () => {
  const lines = (extra) => talkLines({ requests: 0, others: 0, sources: READY, openChatWaits: false, ...extra })

  it('says nobody waits only when it is sure', () => {
    expect(lines()).toEqual({ intro: 'Ninguém está esperando você agora.', heading: null, warning: null })
    expect(lines({ openChatWaits: true }).intro).toBe('Nenhum outro chat está esperando você agora.')
    expect(lines({ sources: { ...READY, runs: 'loading' } }).intro).toBe('Ainda estou conferindo os avisos.')
    expect(lines({ sources: { ...READY, runs: 'failed' } }).intro).toBe('Não consegui conferir todos os avisos agora.')
  })

  it('counts who waits and introduces the rest', () => {
    expect(lines({ requests: 1 }).intro).toBe('Um chat está esperando você. Quer ir até lá?')
    expect(lines({ requests: 2, others: 1 })).toEqual({
      intro: '2 chats estão esperando você. Quer ir até algum deles?', heading: 'Também tenho isto para contar:', warning: null,
    })
    expect(lines({ others: 1 }).heading).toBe('Mas tenho isto para contar:')
  })

  it('warns at the end of the list when a source failed', () => {
    expect(lines({ others: 1, sources: { ...READY, chats: 'failed' } })).toEqual({
      intro: null, heading: 'Tenho isto para contar:', warning: 'Não consegui conferir todos os avisos agora.',
    })
  })
})
