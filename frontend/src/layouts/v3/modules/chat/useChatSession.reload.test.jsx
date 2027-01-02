// The drafts across the reload of a language change: kept by prepareReload, back in the field after the next boot.
import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'
import { chatApi } from '../../../../services/chatApi.js'
import { loadChatDraftsOnBoot } from './chatDraftStorage.js'
import { FakeWebSocket, frames, lastSocket, resetSockets } from './chatTestKit.js'
import { useChatSession } from './useChatSession.js'

const KEY = 'site::claude::a'
const OTHER = 'site::claude::b'
const open = (key) => renderHook(({ sessionKey }) => useChatSession(sessionKey), { initialProps: { sessionKey: key }, wrapper: StrictMode })
const reloadPage = () => {
  cleanup()
  loadChatDraftsOnBoot()
}

beforeEach(() => {
  resetSockets()
  vi.stubGlobal('WebSocket', FakeWebSocket)
  vi.spyOn(chatApi, 'openSession').mockResolvedValue({ status: 'idle' })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  loadChatDraftsOnBoot()
})

describe('prepareReload', () => {
  it('keeps the draft of every conversation, even while a long one is still opening', () => {
    const before = open(KEY)
    act(() => lastSocket().open())
    act(() => lastSocket().receive(frames(KEY)('message.user', 1, { text: 'oi' })))
    act(() => before.result.current.setDraft('meu rascunho'))
    act(() => before.result.current.queueDraft(OTHER, '/a.md'))
    expect(before.result.current.prepareReload()).toEqual({ draftsSaved: true, unsent: false })
    reloadPage()

    const after = open(KEY)
    expect(after.result.current.draft).toBe('meu rascunho')
    after.rerender({ sessionKey: OTHER })
    expect(after.result.current.draft).toBe('/a.md ')
    // Sent or erased, it does not come back.
    act(() => after.result.current.setDraft(''))
    after.rerender({ sessionKey: KEY })
    after.rerender({ sessionKey: OTHER })
    expect(after.result.current.draft).toBe('')
  })

  it('works with no conversation open', () => {
    const before = open(null)
    act(() => before.result.current.queueDraft(OTHER, 'texto'))
    expect(before.result.current.prepareReload()).toEqual({ draftsSaved: true, unsent: false })
    reloadPage()
    expect(open(OTHER).result.current.draft).toBe('texto ')
  })

  it('says when a message has not left the browser', () => {
    const { result } = open(KEY)
    act(() => { result.current.send('sem conexão') })
    expect(result.current.prepareReload().unsent).toBe(true)
    act(() => lastSocket().open())
    expect(result.current.prepareReload().unsent).toBe(false)
  })

  it('says when the browser did not keep the drafts', () => {
    const { result } = open(KEY)
    act(() => result.current.setDraft('x'))
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied') })
    expect(result.current.prepareReload()).toEqual({ draftsSaved: false, unsent: false })
  })

  it('leaves nothing behind when the reload is given up', () => {
    const before = open(KEY)
    act(() => before.result.current.setDraft('antigo'))
    before.result.current.prepareReload()
    before.result.current.cancelReload()
    expect(before.result.current.draft).toBe('antigo')
    reloadPage()
    expect(open(KEY).result.current.draft).toBe('')
  })
})
