import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import { agentInitials } from '../projects/AgentCard.jsx'
import ViewerButton from '../viewer/ViewerButton.jsx'
import ActionMenu from './ActionMenu.jsx'
import { modeLabel } from './chatLabels.js'
import RenameField from './RenameField.jsx'

function BackIcon() {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 4.5L6.5 10l5.5 5.5" />
    </svg>
  )
}

// The phone's way back to the list of chats: the arrow AND the word "Chats" (the accessible name keeps the
// longer sentence, which contains the visible text). Shared by the header and the exit bar.
export function BackButton({ onBack }) {
  return (
    <button type="button" className="v3-chat-back" aria-label="Voltar para a lista de chats" onClick={onBack}>
      <BackIcon />
      <span className="v3-chat-back__label">Chats</span>
    </button>
  )
}

function TerminalIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 5.5l4.5 4.5L4 14.5M10.5 14.5H16" />
    </svg>
  )
}

function ConversationsIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 5.5h12M4 10h12M4 14.5h8" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
      <rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor" />
    </svg>
  )
}

// Header of the open conversation (Designer 4.1): the title (the page's only h1), the chips that say
// where this chat stands and the actions. "Interromper" only exists while a turn runs.
// Two strips (three on a phone), which the stylesheet arranges per profile (regular, compact, phone):
//   .v3-chat-header__top   the path (`breadcrumb`), the title and the actions
//   .v3-chat-header__meta  the chips and, between the chips and the state, the empty zone of controls
//                          (.v3-chat-header__controls: the next features put their controls there)
// The path is a <nav> OUTSIDE the title: the h1 is the current item, so nothing is announced twice.
//   breadcrumb     the <ChatBreadcrumb/> node, built by the screen (the stylesheet hides it on a phone)
//   stateInfo      result of chatStateOf()
//   onOpenModel     when given, the model chip is a button (the screen opens the model card) and the menu
//                   has "Trocar modelo…" (the chip is hidden in the compact header);
//                   otherwise it is a plain chip
//   onOpenConnectors  when given, the menu offers "Conectores do agente…"
//   onRename(name) -> Promise<boolean>      onEnd()      onInterrupt()
//   terminal       the header of a terminal view (codex, agy, the plain terminal, a claude conversation that was
//                  sent to the terminal): no mode chip, no rename or connectors, no state chip
//   onOpenTerminal when given (a chat of a Claude agent): the "Abrir no terminal" button and its menu item
//   onOpenChat     when given (a Claude conversation that lives in the terminal): the "Abrir no chat" menu item
//   sessionKey     when given, the "Visualizador" button of the file viewer (it renders nothing without the viewer shell)
//   onOpenConversations  when given (the list of chats is folded away beside the open viewer): "Conversas" opens it
//                  (a list icon with the word beside it; the stylesheet keeps only the icon in the compact header)
//   modeControl    the <PermissionModeControl/> node, built by the screen. It lives in the zone of controls and takes
//                  the place of the plain mode chip; without it (the terminal view, a screen that does not own the
//                  mode) the chip stays
//   onBack         phone only (the screen passes it below 768): "Chats", back to the list of chats, 44px tall,
//                  arrow plus visible text. The stylesheet keeps only the agent and the state chips on a phone
//                  and shrinks "Interromper" to its icon below 1280 (the button keeps its aria-label either way).
export default function ChatHeader({
  breadcrumb = null,
  title,
  agentName,
  projectName,
  model,
  mode,
  stateInfo,
  running,
  interrupting,
  disabled = false,
  renameError = false,
  renameBusy = false,
  onRename,
  onEnd,
  onInterrupt,
  onOpenModel,
  onOpenConnectors,
  onBack,
  terminal = false,
  onOpenTerminal,
  onOpenChat,
  sessionKey = null,
  onOpenConversations,
  modeControl = null,
}) {
  const [renaming, setRenaming] = useState(false)

  const engineItems = [
    ...(onOpenTerminal ? [{ id: 'open-terminal', label: 'Abrir no terminal', onSelect: onOpenTerminal }] : []),
    ...(onOpenChat ? [{ id: 'open-chat', label: 'Abrir no chat', onSelect: onOpenChat }] : []),
  ]
  const items = [
    ...(terminal ? [] : [{ id: 'rename', label: 'Renomear chat', onSelect: () => setRenaming(true) }]),
    ...engineItems,
    // The model chip hides in the compact header, below 1280 and beside the docked viewer: the menu keeps the function.
    ...(model && onOpenModel ? [{ id: 'model', label: 'Trocar modelo…', onSelect: () => !disabled && onOpenModel() }] : []),
    ...(onOpenConnectors ? [{ id: 'connectors', label: 'Conectores do agente…', onSelect: onOpenConnectors }] : []),
    { id: 'end', label: 'Encerrar chat', tone: 'danger', separatorBefore: true, onSelect: onEnd },
  ]

  return (
    <header className="v3-chat-header">
      <div className="v3-chat-header__top">
        {onBack ? <BackButton onBack={onBack} /> : null}
        {breadcrumb}
        {breadcrumb ? <span className="v3-chat-header__trail-sep" aria-hidden="true">/</span> : null}
        {renaming ? (
          <RenameField
            initial={title}
            label="Novo nome do chat"
            error={renameError}
            busy={renameBusy}
            onSave={onRename}
            onCancel={() => setRenaming(false)}
          />
        ) : (
          <h1 className="v3-chat-header__title" tabIndex={-1} title={title}>{title}</h1>
        )}
        <div className="v3-chat-header__actions">
          {running ? (
            <Button
              size="sm"
              className="v3-chat-stop"
              aria-label={interrupting ? 'Interrompendo turno' : 'Interromper turno'}
              aria-busy={interrupting ? 'true' : undefined}
              aria-disabled={interrupting ? 'true' : undefined}
              onClick={() => !interrupting && onInterrupt()}
            >
              <StopIcon />
              <span className="v3-chat-stop__label">{interrupting ? 'Interrompendo…' : 'Interromper'}</span>
              {interrupting ? null : <kbd className="v3-chat-kbd">Esc</kbd>}
            </Button>
          ) : null}
          {onOpenTerminal ? (
            <Button
              size="sm"
              className="v3-chat-terminal-button"
              aria-label="Abrir no terminal"
              onClick={onOpenTerminal}
            >
              <TerminalIcon />
              <span className="v3-chat-terminal-button__label">Abrir no terminal</span>
            </Button>
          ) : null}
          {onOpenConversations ? (
            <Button size="sm" className="v3-chat-conversations-button" aria-label="Conversas" title="Conversas" onClick={onOpenConversations}>
              <ConversationsIcon />
              <span className="v3-chat-conversations-button__label">Conversas</span>
            </Button>
          ) : null}
          {sessionKey ? <ViewerButton sessionKey={sessionKey} /> : null}
          <ActionMenu label="Mais ações do chat" items={items} heading={{ label: 'Chat', text: title }} />
        </div>
      </div>
      <div className="v3-chat-header__meta v3-chat-header__chips">
        <Chip className="v3-chat-chip-agent" title={`Agente: ${agentName}`}>
          <span className="v3-chat-avatar v3-chat-avatar--mini" aria-hidden="true">{agentInitials(agentName)}</span>
          <span className="v3-chat-chip-agent__name">{agentName}</span>
        </Chip>
        {projectName ? <Chip className="v3-chat-chip-secondary v3-chat-chip-project">{projectName}</Chip> : null}
        {model ? (
          onOpenModel ? (
            <button
              type="button"
              className="v3-chat-model-chip v3-chat-chip-secondary v3-chat-chip-model"
              aria-label={`Modelo atual: ${model}. Trocar modelo`}
              aria-disabled={disabled ? 'true' : undefined}
              onClick={() => !disabled && onOpenModel()}
            >
              {model}
            </button>
          ) : (
            <Chip className="v3-chat-chip-secondary v3-chat-chip-model">{model}</Chip>
          )
        ) : null}
        {terminal || modeControl ? null : <Chip className="v3-chat-chip-secondary">{modeLabel(mode)}</Chip>}
        <div className="v3-chat-header__controls">{terminal ? null : modeControl}</div>
        {stateInfo ? <Chip tone="state" accent={stateInfo.accent} className={`v3-chat-chip-state ${stateInfo.className}`.trim()}>{stateInfo.label}</Chip> : null}
      </div>
    </header>
  )
}
