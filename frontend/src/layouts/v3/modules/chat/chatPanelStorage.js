// Whether the chats panel beside the open chat is shown, remembered on this device. This is the ONLY file of the
// chat that touches web storage (chatWriteGuard lists it by name). Only a click on the "Chats" button writes it.
//   value: true = shown (the default, which keeps the screen as it was on wide windows), false = hidden
// A module memory backs the storage up: when writing fails, the choice still survives a remount.
import { useCallback, useState } from 'react'

const KEY = 'tasknexus.v3.chatPanel.open'
const DEFAULT_OPEN = true

let memory = null
// The last write did not reach the storage: the memory is the truth.
let unsaved = false

// Any value other than '1' or '0' is the default.
const parse = (stored) => (stored === '1' ? true : stored === '0' ? false : DEFAULT_OPEN)

// Never throws on a storage failure.
export function readChatPanelOpen() {
  if (unsaved) return memory ?? DEFAULT_OPEN
  try {
    return parse(window.localStorage.getItem(KEY))
  } catch {
    return memory ?? DEFAULT_OPEN
  }
}

export function writeChatPanelOpen(open) {
  memory = Boolean(open)
  try {
    window.localStorage.setItem(KEY, memory ? '1' : '0')
    unsaved = false
  } catch {
    unsaved = true
  }
}

export function useChatPanelOpen() {
  const [open, setOpen] = useState(readChatPanelOpen)
  const setStored = useCallback((next) => {
    writeChatPanelOpen(next)
    setOpen(Boolean(next))
  }, [])
  return [open, setStored]
}

export function resetChatPanelMemoryForTests() {
  memory = null
  unsaved = false
}
