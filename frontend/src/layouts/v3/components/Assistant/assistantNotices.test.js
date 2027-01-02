import { describe, it, expect } from 'vitest'
import {
  DONE_WAIT_MS, NOTHING_READ, actOnReport, arrivalTexts, bubbleQueue, closeNotices, ignoreNotices, noticesOf, pendingCount, petOwners, pickBubble, reportNotice, robotLabel, robotState, syncItems, syncReport, talkLines, cardNoticesOf, cardsBubble, cardsText,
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
    const kan = { name: 'Kan', stateLabel: 'ocioso' }
    expect(robotLabel({ robots: [kan], count: 0 })).toBe('Assistente Kan, ocioso. 0 avisos. Abrir')
    expect(robotLabel({ robots: [{ name: 'Kan', stateLabel: 'com dúvida' }, { name: 'Volt', stateLabel: 'com erro' }], count: 2 }))
      .toBe('Assistente Kan, com dúvida; Volt, com erro. 2 avisos. Abrir')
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
    const all = { busy: true, notice: 'request', talking: true, working: true, asleep: true }
    expect(robotState(all)).toBe('listening')
    expect(robotState({ ...all, busy: false })).toBe('doubt')
    expect(robotState({ ...all, busy: false, notice: undefined })).toBe('talking')
    expect(robotState({ working: true, asleep: true })).toBe('thinking')
    expect(robotState({ asleep: true })).toBe('sleeping')
    expect(robotState({})).toBe('idle')
  })

  it.each([['request', 'doubt'], ['problem', 'error'], ['failure', 'error'], ['done', 'happy'], ['alert', 'alert']])(
    'wears the face of what its owner tells: %s', (notice, state) => {
      expect(robotState({ notice, working: true })).toBe(state)
    },
  )
})

describe('whose pets the assistant shows', () => {
  const closedChat = { moduleId: 'projects', waiting: false, failed: false }
  const owners = ({ items = [], marks, report = null, openChat = closedChat }) => {
    const notices = noticesOf(items, null)
    const taken = marks ?? take({}, items).marks
    const queue = bubbleQueue({ notices, marks: taken, report, shownKey: null, now: 0 })
    return petOwners({ notices, marks: taken, queue, openChat })
  }
  const overdue = reportNotice({ moduleId: 'tasks', message: 'x', bubble: 'sticky', actions: [{ label: 'Ver atrasadas' }] })

  it('gives one pet per module, the most urgent reason winning', () => {
    expect(owners({ items: [chatItem('a', 'done'), chatItem('b'), chatItem('c'), runItem('1')], report: overdue })).toEqual([
      { moduleId: 'projects', kind: 'request' },
      { moduleId: 'automations', kind: 'problem' },
      { moduleId: 'tasks', kind: 'alert' },
    ])
  })

  it('gives the "working" report an owner only while its bubble is on the screen, after the others', () => {
    const brief = reportNotice({ moduleId: 'projects', message: 'x', bubble: 'brief', scope: 'k', turnKey: 1 })
    const notices = noticesOf([runItem('1')], null)
    const base = { notices, marks: take({}, [runItem('1')]).marks, queue: [brief], openChat: closedChat }
    expect(petOwners({ ...base, bubble: brief })).toEqual([
      { moduleId: 'automations', kind: 'problem' },
      { moduleId: 'projects', kind: 'talking' },
    ])
    expect(petOwners({ ...base, bubble: notices[0] })).toEqual([{ moduleId: 'automations', kind: 'problem' }])
  })

  it('leaves out what was ignored and a "working" report that is only queued', () => {
    const items = [chatItem('a'), runItem('1')]
    const marks = ignoreNotices(take({}, items).marks, [noticesOf(items, null)[0]])
    const brief = reportNotice({ moduleId: 'projects', message: 'x', bubble: 'brief', scope: 'k', turnKey: 1 })
    expect(owners({ items, marks, report: brief })).toEqual([{ moduleId: 'automations', kind: 'problem' }])
  })

  it('counts the open chat that waits or failed, and a failed screen', () => {
    expect(owners({ openChat: { ...closedChat, waiting: true } })).toEqual([{ moduleId: 'projects', kind: 'request' }])
    expect(owners({ openChat: { ...closedChat, failed: true } })).toEqual([{ moduleId: 'projects', kind: 'failure' }])
    const failure = reportNotice({ moduleId: 'board', message: 'x', bubble: 'sticky', failed: true })
    expect(owners({ report: failure })).toEqual([{ moduleId: 'board', kind: 'failure' }])
  })

  it('tells an ignored "sticky" again once it was solved and came back', () => {
    const report = { moduleId: 'tasks', message: 'x', state: 'alert', bubble: 'sticky', actions: [{ label: 'Ver atrasadas' }] }
    const ignored = ignoreNotices({}, [reportNotice(report)])
    expect(syncReport(ignored, report, true)).toBe(ignored)
    expect(syncReport(ignored, { moduleId: 'tasks', message: 'ok', state: 'idle', actions: [] }, true)).toEqual({})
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

describe('cards with questions', () => {
  const item = (id, lastQuestionId) => ({
    id: `card:${id}`, type: 'request', product: 'board', name: `Card ${id}`, projectName: 'site', target: `/board?card=${id}`, lastQuestionId,
  })
  const cardsOf = (ignoredId, ...items) => cardNoticesOf(items, ignoredId)

  it('are no chat notices', () => {
    expect(noticesOf([item(1, 4)], null)).toEqual([])
  })

  it('say how many cards wait, not how many questions', () => {
    expect(cardsText(1)).toBe('Tem um card que precisa da sua atenção.')
    expect(cardsText(3)).toBe('Tem 3 cards precisando da sua atenção.')
  })

  it('make one bubble, which counts the ignored cards too and leads to the card only when it is one', () => {
    const one = cardsBubble(cardsOf(0, item(1, 4)), { ignoredId: 0, closedId: 0 })
    expect(one).toMatchObject({ key: 'cards', target: '/board?card=1', text: cardsText(1) })
    const two = cardsBubble(cardsOf(4, item(1, 4), item(2, 9)), { ignoredId: 4, closedId: 0 })
    expect(two.text).toBe(cardsText(2))
    expect(two.target).toBeUndefined()
  })

  it('come back only for a question newer than the ignored or closed one', () => {
    const cards = cardsOf(9, item(1, 4), item(2, 9))
    expect(cardsBubble(cards, { ignoredId: 9, closedId: 0 })).toBeNull()
    expect(cardsBubble(cards, { ignoredId: 0, closedId: 9 })).toBeNull()
    expect(cardsBubble(cardsOf(9, item(1, 10)), { ignoredId: 9, closedId: 0 })).not.toBeNull()
    expect(cardsBubble([], { ignoredId: 0, closedId: 0 })).toBeNull()
  })

  it('do not let the conversation say that nobody waits', () => {
    const sources = { chats: 'ready', cards: 'ready' }
    expect(talkLines({ requests: 0, others: 0, cards: 2, sources }).intro).toBeNull()
    expect(talkLines({ requests: 1, others: 0, cards: 2, sources }).intro).toBe('Um chat está esperando você. Quer ir até lá?')
    expect(talkLines({ requests: 0, others: 0, cards: 2, sources: { cards: 'failed' } }).warning).not.toBeNull()
  })
})
