import { describe, it, expect } from 'vitest'
import {
  ALL_CHATS_PATH,
  allChatsPath,
  buildChatDirectorySearch,
  parseChatDirectoryQuery,
} from './chatDirectoryQuery.js'

const DEFAULTS = { q: '', state: 'all', live: 'all' }

describe('parseChatDirectoryQuery', () => {
  it('reads q, state and live', () => {
    expect(parseChatDirectoryQuery('?state=needs_you&q=pix&live=saved')).toEqual({ q: 'pix', state: 'needs_you', live: 'saved' })
  })

  it('returns the defaults for an empty or missing search', () => {
    expect(parseChatDirectoryQuery('')).toEqual(DEFAULTS)
    expect(parseChatDirectoryQuery(undefined)).toEqual(DEFAULTS)
    expect(parseChatDirectoryQuery(null)).toEqual(DEFAULTS)
  })

  it('ignores an unknown state or live value', () => {
    expect(parseChatDirectoryQuery('?state=bogus&live=nope')).toEqual(DEFAULTS)
    expect(parseChatDirectoryQuery('?state=free')).toEqual(DEFAULTS)
  })

  it('treats the explicit "all" as the default', () => {
    expect(parseChatDirectoryQuery('?state=all&live=all')).toEqual(DEFAULTS)
  })

  it('trims q and decodes spaces, quotes and percent signs', () => {
    expect(parseChatDirectoryQuery('?q=%20%20pix%20pago%20%20')).toEqual({ ...DEFAULTS, q: 'pix pago' })
    expect(parseChatDirectoryQuery('?q=%22a%22%20100%25')).toEqual({ ...DEFAULTS, q: '"a" 100%' })
  })

  it('caps q at 120 characters', () => {
    expect(parseChatDirectoryQuery(`?q=${'a'.repeat(300)}`).q).toHaveLength(120)
  })
})

describe('buildChatDirectorySearch', () => {
  it('omits the defaults', () => {
    expect(buildChatDirectorySearch(DEFAULTS)).toBe('')
    expect(buildChatDirectorySearch({})).toBe('')
  })

  it('writes the keys in the stable order q, state, live', () => {
    expect(buildChatDirectorySearch({ live: 'active', state: 'running', q: 'pix' })).toBe('?q=pix&state=running&live=active')
  })

  it('encodes the text of q', () => {
    expect(buildChatDirectorySearch({ q: 'a b&c' })).toBe('?q=a+b%26c')
  })

  it('drops invalid values instead of writing them', () => {
    expect(buildChatDirectorySearch({ state: 'bogus', live: 'nope' })).toBe('')
  })

  it('round-trips with parseChatDirectoryQuery', () => {
    const filters = { q: 'ação 100%', state: 'stopped', live: 'saved' }
    expect(parseChatDirectoryQuery(buildChatDirectorySearch(filters))).toEqual(filters)
  })
})

describe('allChatsPath', () => {
  it('is the bare path without filters', () => {
    expect(ALL_CHATS_PATH).toBe('/projects/chats')
    expect(allChatsPath()).toBe('/projects/chats')
    expect(allChatsPath(DEFAULTS)).toBe('/projects/chats')
  })

  it('appends the search of the filters', () => {
    expect(allChatsPath({ state: 'needs_you' })).toBe('/projects/chats?state=needs_you')
  })
})
