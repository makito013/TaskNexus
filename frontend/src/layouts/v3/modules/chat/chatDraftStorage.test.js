import { afterEach, describe, expect, it, vi } from 'vitest'
import { discardChatDrafts, loadChatDraftsOnBoot, restoredChatDrafts, saveChatDrafts } from './chatDraftStorage.js'

const KEY = 'tasknexus.v3.chatDrafts'
const stored = () => window.sessionStorage.getItem(KEY)
const DRAFTS = new Map([['site::claude::a', 'linha 1\nlinha 2 "é"'], ['site::claude::b', '{{x}}']])

afterEach(() => {
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  loadChatDraftsOnBoot()
})

describe('chatDraftStorage', () => {
  it('brings every draft back on the next boot, and only on that one', () => {
    expect(saveChatDrafts(DRAFTS)).toBe(true)
    loadChatDraftsOnBoot()
    expect(stored()).toBeNull()
    expect([...restoredChatDrafts()]).toEqual([...DRAFTS])
    // An initializer runs twice under StrictMode, and each one gets its own Map.
    expect(restoredChatDrafts()).not.toBe(restoredChatDrafts())
    loadChatDraftsOnBoot()
    expect(restoredChatDrafts().size).toBe(0)
  })

  it('writes nothing without a draft, and takes away an older copy', () => {
    saveChatDrafts(DRAFTS)
    expect(saveChatDrafts(new Map())).toBe(true)
    expect(stored()).toBeNull()
  })

  it('forgets what was kept for a reload that did not happen', () => {
    saveChatDrafts(DRAFTS)
    discardChatDrafts()
    loadChatDraftsOnBoot()
    expect(restoredChatDrafts().size).toBe(0)
  })

  it('says when the browser refused, which only matters with something to keep', () => {
    saveChatDrafts(DRAFTS)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    expect(saveChatDrafts(new Map())).toBe(true)
    expect(saveChatDrafts(DRAFTS)).toBe(false)
    expect(stored()).toBeNull()
  })

  it.each(['{', '{}', 'null', '[1, ["a"], ["a", 2], ["ok", "texto"]]'])('survives a value that is not ours: %s', (value) => {
    window.sessionStorage.setItem(KEY, value)
    loadChatDraftsOnBoot()
    expect([...restoredChatDrafts()]).toEqual(value.includes('ok') ? [['ok', 'texto']] : [])
    expect(stored()).toBeNull()
  })
})
