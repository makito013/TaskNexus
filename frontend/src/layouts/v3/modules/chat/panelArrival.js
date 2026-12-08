// Whether the chat about to open was picked in the chats panel itself. The chat view remounts per chat (key), so the
// mark has to outlive it: the panel marks the key before navigating, and the new view consumes the mark once.
//   - picked in the panel   -> the folds stay as the user left them (the folder they opened stays open)
//   - any other way in      -> an arrival: every folder folds but the open chat's
// Memory only, one key at a time.
let pickedInPanel = null

export function markPickedInPanel(sessionKey) {
  pickedInPanel = sessionKey
}

// True once for the key that was marked; it clears the mark either way.
export function consumePickedInPanel(sessionKey) {
  const picked = pickedInPanel === sessionKey
  pickedInPanel = null
  return picked
}
