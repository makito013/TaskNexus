import ChatDrawer from '../chat/ChatDrawer.jsx'

// The list of chats, for when the open viewer folded the list away from the grid. It is the same side sheet the
// tablet uses (ChatDrawer), so there is one drawer, not two. The list is passed in as children and mounted ONLY
// while the drawer is open (one list in the DOM at a time).
export default function ConversationsDialog({ open, onClose, returnFocusTo = null, children }) {
  return (
    <ChatDrawer open={open} onClose={onClose} returnFocusTo={returnFocusTo}>
      {children}
    </ChatDrawer>
  )
}
