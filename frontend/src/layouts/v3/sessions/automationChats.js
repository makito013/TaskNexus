// Card 413: the chats an automation opened stay out of the lists of the Projetos module. Pure, no React, no I/O.
// Sound, notification and the chat screen keep reading the raw chats: only what LISTS chats uses these.

// `automation_run_id` outlives the origin: a chat that went to the terminal and came back is `imported_from_pty`.
export function isAutomationChat(chat) {
  return Boolean(chat?.automation_run_id) || chat?.origin === 'automation'
}

// The keys to hide: the automation chats of the list plus the hidden ones (`GET /api/chat/hidden-sessions`), which
// may still show up as terminal sessions with no origin at all.
export function automationChatKeys(chats, hiddenChats) {
  const keys = new Set()
  for (const chat of chats ?? []) if (isAutomationChat(chat)) keys.add(chat.session_key)
  for (const chat of hiddenChats ?? []) keys.add(chat.session_key)
  return keys
}

// The order of `GET /api/chat/sessions`, which is what numbers the unnamed chats ("Claude 2").
const createdBefore = (a, b) => a.created_at < b.created_at
  || (a.created_at === b.created_at && a.session_key < b.session_key)

// `chats` with the hidden ones back in their place: they keep counting in the numbering after they leave the list.
// Whoever uses it still filters them out by `hiddenKeys`. The same array when there is nothing to add.
export function withHiddenChats(chats, hiddenChats) {
  const listed = new Set(chats.map((chat) => chat.session_key))
  const missing = (hiddenChats ?? []).filter((chat) => !listed.has(chat.session_key))
  if (missing.length === 0) return chats
  const merged = [...chats]
  for (const hidden of missing) {
    const at = merged.findIndex((chat) => createdBefore(hidden, chat))
    merged.splice(at === -1 ? merged.length : at, 0, hidden)
  }
  return merged
}

// `rows` without the given keys, except `keep`. The same array when nothing leaves (memoised consumers).
export function withoutKeys(rows, keys, { keep = null, keyOf = (row) => row.key } = {}) {
  const left = rows.filter((row) => keyOf(row) === keep || !keys.has(keyOf(row)))
  return left.length === rows.length ? rows : left
}

// A row of the activity of one project (`GET /api/monitor/activity?source=project`): a chat or a terminal process.
export function isAutomationActivityRow(row, keys) {
  return row.origin === 'automation'
    || Boolean(row.refs?.run_id)
    || keys.has(row.refs?.chat_session_key ?? row.refs?.pty_session_key ?? row.id)
}
