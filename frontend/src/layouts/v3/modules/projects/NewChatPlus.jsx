import Button from '../../components/Button/Button.jsx'

export function PlusIcon() {
  return (
    <svg className="v3-ws-plus__icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path d="M8 3v10M3 8h10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

// The "+" of a project group: a square target, named for the project it starts a chat in. Shared by the Chats
// tab of a workspace and the "Todos os chats" list.
export function PlusButton({ name, onClick }) {
  return (
    <Button size="sm" variant="text" className="v3-ws-plus" aria-label={`Novo chat em ${name}`} onClick={onClick}>
      <PlusIcon />
    </Button>
  )
}
