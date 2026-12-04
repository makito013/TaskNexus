import { useCallback, useEffect, useRef, useState } from 'react'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'

// Opens "Novo chat" from level 2 of Projetos and decides what happens when it answers. It owns no write: the
// dialog (modules/chat/NewChatDialog.jsx) is the only writer; this hook only keeps the token of each opening,
// the same rule as ChatScreen. A creation that answers after "Cancelar" still registers the chat and refreshes
// the lists, but does not navigate and does not touch the dialog that may be open by then. Unmounting the
// screen (another workspace, level 1, another module) counts as cancelled too.
// -> { open: { token, initialProjectRef, initialWorkspaceKey, trigger } | null,
//      openDialog(initialProjectRef, trigger, initialWorkspaceKey?), close, onCreated(key, token) }
export function useNewChatLauncher() {
  const { registerCreated, refresh, openChat } = useProjectsSessions()
  const [open, setOpen] = useState(null)
  const seqRef = useRef(0)
  const activeRef = useRef(null)

  // unmounting cancels the opening in flight (the token is only set in openDialog, after mount: StrictMode-safe)
  useEffect(() => () => { activeRef.current = null }, [])

  // initialWorkspaceKey is only for the screens where the workspace is chosen in the dialog ("Todos os chats").
  const openDialog = useCallback((initialProjectRef, trigger, initialWorkspaceKey = null) => {
    seqRef.current += 1
    activeRef.current = seqRef.current
    setOpen({
      token: seqRef.current,
      initialProjectRef: initialProjectRef ?? null,
      initialWorkspaceKey: initialWorkspaceKey ?? null,
      trigger: trigger ?? null,
    })
  }, [])

  const close = useCallback(() => {
    activeRef.current = null
    setOpen(null)
  }, [])

  const onCreated = useCallback((key, token) => {
    const cancelled = activeRef.current !== token
    registerCreated(key)
    if (cancelled) {
      refresh()
      return
    }
    activeRef.current = null
    setOpen(null)
    openChat(key)
  }, [registerCreated, refresh, openChat])

  return { open, openDialog, close, onCreated }
}
