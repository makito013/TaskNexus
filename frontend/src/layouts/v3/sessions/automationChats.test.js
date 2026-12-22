import { describe, expect, it } from 'vitest'
import { automationChatKeys, isAutomationActivityRow, isAutomationChat, withHiddenChats, withoutKeys } from './automationChats.js'

describe('isAutomationChat', () => {
  it('knows a chat by its run, even after it came back from the terminal', () => {
    expect(isAutomationChat({ origin: 'imported_from_pty', automation_run_id: 'run-1' })).toBe(true)
  })

  it('knows a chat by its origin when it has no run', () => {
    expect(isAutomationChat({ origin: 'automation' })).toBe(true)
  })

  it('takes a manual chat (and nothing) as manual', () => {
    expect(isAutomationChat({ origin: 'new', automation_run_id: null })).toBe(false)
    expect(isAutomationChat(undefined)).toBe(false)
  })
})

describe('automationChatKeys', () => {
  it('joins the automation chats of the list with the hidden ones', () => {
    const chats = [{ session_key: 'a', origin: 'automation' }, { session_key: 'm', origin: 'new' }]
    expect([...automationChatKeys(chats, [{ session_key: 'h' }])].sort()).toEqual(['a', 'h'])
  })

  it('is empty with nothing to read', () => {
    expect(automationChatKeys(undefined, undefined).size).toBe(0)
  })
})

describe('withoutKeys', () => {
  const rows = [{ key: 'a' }, { key: 'b' }]

  it('drops the given keys', () => {
    expect(withoutKeys(rows, new Set(['a']))).toEqual([{ key: 'b' }])
  })

  it('keeps the one it is told to keep', () => {
    expect(withoutKeys(rows, new Set(['a', 'b']), { keep: 'a' })).toEqual([{ key: 'a' }])
  })

  it('returns the same array when nothing leaves', () => {
    expect(withoutKeys(rows, new Set(['z']))).toBe(rows)
  })

  it('reads the key the way it is told to', () => {
    const chats = [{ session_key: 'a' }]
    expect(withoutKeys(chats, new Set(['a']), { keyOf: (chat) => chat.session_key })).toEqual([])
  })
})

describe('isAutomationActivityRow', () => {
  const keys = new Set(['k'])

  it('matches by origin and by run', () => {
    expect(isAutomationActivityRow({ id: 'x', origin: 'automation' }, keys)).toBe(true)
    expect(isAutomationActivityRow({ id: 'x', origin: 'manual', refs: { run_id: 'run-1' } }, keys)).toBe(true)
  })

  it('matches a chat row and a terminal process by their session key', () => {
    expect(isAutomationActivityRow({ id: 'x', origin: 'manual', refs: { chat_session_key: 'k' } }, keys)).toBe(true)
    expect(isAutomationActivityRow({ id: 'x', origin: 'manual', refs: { pty_session_key: 'k' } }, keys)).toBe(true)
    expect(isAutomationActivityRow({ id: 'k', origin: 'manual' }, keys)).toBe(true)
  })

  it('leaves a manual row', () => {
    expect(isAutomationActivityRow({ id: 'x', origin: 'manual', refs: { chat_session_key: 'm' } }, keys)).toBe(false)
  })
})

describe('withHiddenChats', () => {
  const entry = (session_key, created_at) => ({ session_key, created_at })
  const keys = (list) => list.map((chat) => chat.session_key)

  it('puts each hidden chat back in its creation position', () => {
    const merged = withHiddenChats([entry('a', 1), entry('c', 3)], [entry('d', 4), entry('b', 2)])
    expect(keys(merged)).toEqual(['a', 'b', 'c', 'd'])
  })

  it('keeps the visible entry when a chat is in both answers', () => {
    const visible = [entry('a', 1)]
    expect(withHiddenChats(visible, [entry('a', 1)])).toBe(visible)
  })

  it('returns the same array when there is nothing to add', () => {
    const visible = [entry('a', 1)]
    expect(withHiddenChats(visible, [])).toBe(visible)
  })
})
