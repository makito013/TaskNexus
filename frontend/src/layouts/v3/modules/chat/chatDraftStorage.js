// The unsent texts of the chats across ONE reload of the page, the one of a language change: written right before it, read
// and deleted by the next boot. The rest of the time the drafts live only in the memory of useChatSession.
// Per tab (sessionStorage), and listed by name in chatWriteGuard.
const KEY = 'tasknexus.v3.chatDrafts'

let restored = []

const isDraft = (entry) => Array.isArray(entry) && entry.length === 2 && entry.every((part) => typeof part === 'string')

// drafts: Map session key -> text. False when there was something to keep and the browser refused.
export function saveChatDrafts(drafts) {
  // What an earlier attempt left is older than what the person sees.
  discardChatDrafts()
  if (drafts.size === 0) return true
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify([...drafts]))
    return true
  } catch {
    return false
  }
}

// The reload did not happen: left there, the texts would come back old on a later one.
export function discardChatDrafts() {
  try {
    window.sessionStorage.removeItem(KEY)
  } catch {
    // Storage blocked: nothing was ever written.
  }
}

// Called once, by the boot, before the first render: StrictMode runs an initializer twice, and the second read would find
// nothing.
export function loadChatDraftsOnBoot() {
  try {
    restored = JSON.parse(window.sessionStorage.getItem(KEY) ?? '[]').filter(isDraft)
  } catch {
    // Storage blocked, or a value that is not ours: the chats open with no draft, as in any other reload.
    restored = []
  }
  discardChatDrafts()
}

// A new Map session key -> text.
export const restoredChatDrafts = () => new Map(restored)
