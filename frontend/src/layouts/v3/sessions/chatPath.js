// The address of a conversation. Alone in its file so pure code can use it without the sessions provider.
export function chatPath(sessionKey) {
  return `/projects/chat/${encodeURIComponent(sessionKey)}`
}
