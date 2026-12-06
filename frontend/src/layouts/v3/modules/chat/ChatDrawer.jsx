import { useId } from 'react'
import Dialog from '../../components/Dialog/Dialog.jsx'
import './ChatDrawer.css'

// The list of chats as a side sheet, for when the grid has no room for it: the tablet (768-1279 px) and the viewer
// dock that folded the list away. It is a native <dialog> opened with showModal(), so it lives in the top layer: it
// overlays the conversation and never changes its width (the terminal is not refitted by opening or closing it).
// There is no animation at all, and nothing here uses a transform or position: fixed.
// open / onClose / returnFocusTo: as in Dialog (the caller closes it when a row was chosen).
// The children are mounted ONLY while it is open, so there is one list in the DOM at a time. It keeps no state: a
// drawer that was open reopens closed on the next chat because the screen is remounted per key.
// The focus lands on the body, not on a field: a search box would raise the soft keyboard of a tablet.
export default function ChatDrawer({ open, onClose, returnFocusTo = null, title = 'Chats', children }) {
  const titleId = useId()
  return (
    <Dialog open={open} title={title} titleId={titleId} size="drawer" onClose={onClose} returnFocusTo={returnFocusTo}>
      {open ? <div className="v3-chat-drawer__body" data-autofocus="" tabIndex={-1}>{children}</div> : null}
    </Dialog>
  )
}
