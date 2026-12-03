import { describe, it, expect } from 'vitest'
import { allChatsPath, buildChatDirectorySearch, parseChatDirectoryQuery } from './chatDirectoryQuery.js'

describe('chatDirectoryQuery edge cases (QA)', () => {
  it('uses the first value when a parameter is repeated', () => {
    expect(parseChatDirectoryQuery('?state=running&state=needs_you')).toMatchObject({ state: 'running' })
  })

  it('treats a differently cased state as invalid', () => {
    expect(parseChatDirectoryQuery('?state=NEEDS_YOU&live=Active')).toMatchObject({ state: 'all', live: 'all' })
  })

  it('turns a whitespace-only q into an empty string', () => {
    expect(parseChatDirectoryQuery('?q=%20%20%20').q).toBe('')
    expect(buildChatDirectorySearch({ q: '   ' })).toBe('')
  })

  it('does not leave a trailing space after the 120-char cap', () => {
    const q = `${'a'.repeat(119)} bbbb`
    expect(parseChatDirectoryQuery(`?q=${encodeURIComponent(q)}`).q).toBe('a'.repeat(119))
  })

  it('round-trips reserved characters, accents and percent signs in q', () => {
    const q = 'a&b=c%20 ação #1'
    const search = buildChatDirectorySearch({ q, state: 'running', live: 'saved' })
    expect(parseChatDirectoryQuery(search)).toEqual({ q, state: 'running', live: 'saved' })
  })

  it('drops an unknown state or live passed to the builder instead of writing it', () => {
    expect(buildChatDirectorySearch({ state: 'bogus', live: 'nope' })).toBe('')
    expect(allChatsPath({ state: 'bogus' })).toBe('/projects/chats')
  })

  it('tolerates a null, undefined or malformed search', () => {
    expect(parseChatDirectoryQuery(null)).toEqual({ q: '', state: 'all', live: 'all' })
    expect(parseChatDirectoryQuery('?%E0%A4%A')).toEqual({ q: '', state: 'all', live: 'all' })
  })
})
