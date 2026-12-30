import { useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import NoticesButton from '../../components/NoticesButton/NoticesButton.jsx'
import { agentInitials } from '../projects/AgentCard.jsx'
import ViewerButton from '../viewer/ViewerButton.jsx'
import ActionMenu from './ActionMenu.jsx'
import { modeLabel } from './chatLabels.js'
import RenameField from './RenameField.jsx'
import StopButton from './StopButton.jsx'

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

// The arrow of tablet and desktop: an icon only (the destination is in the accessible name and the tooltip), 44px.
// Shared by the header and the exit bar. The phone has the "Chats" BackButton instead, never both.
export function ExitArrow({ label, onExit }) {
  const text = `Voltar para ${label}`
  return (
    <button type="button" className="v3-chat-back-arrow" aria-label={text} title={text} onClick={onExit}>
      <BackIcon />
    </button>
  )
}

// What the "Chats" button of the panel beside the chat says about itself, for the header and the exit bar alike.
//   chatsPanel  { mode: 'inline' | 'drawer', expanded, controls, onToggle }
//   inline  the panel is a column of the grid and the button shows / hides it: aria-expanded always, aria-controls (the
//           id of the list) only while it is shown, because the list is not in the page otherwise (C40)
//   drawer  the button opens the side drawer (a dialog)
export function chatsPanelAttributes({ mode, expanded, controls, onToggle }) {
  if (mode === 'drawer') return { 'aria-haspopup': 'dialog', onClick: onToggle }
  return { 'aria-expanded': expanded, 'aria-controls': controls || undefined, onClick: onToggle }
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
//   queueCount     messages waiting behind the running turn: "Interromper" says how many it discards
//   terminal       the header of a terminal view (codex, agy, the plain terminal, a claude conversation that was
//                  sent to the terminal): no mode chip, no rename or connectors, no state chip
//   onOpenTerminal when given (a chat of a Claude agent): the "Abrir no terminal" button and its menu item
//   onOpenChat     when given (a Claude conversation that lives in the terminal): the "Abrir no chat" menu item
//   sessionKey     when given, the "Visualizador" button of the file viewer (it renders nothing without the viewer shell)
//   chatsPanel     { mode, expanded, controls, onToggle } of the "Chats" button, absent on a phone (the list is the
//                  other view there). 'inline': the panel is a column of the grid and the button shows / hides it
//                  (aria-expanded, aria-controls); 'drawer' (a tablet, or the list folded away beside the open
//                  viewer): the button opens the side drawer. Both are a list icon with the word beside it; the
//                  stylesheet keeps only the icon in the compact header, and the accessible name stays "Chats"
//   modeControl    the <PermissionModeControl/> node, built by the screen. It lives in the zone of controls and takes
//                  the place of the plain mode chip; without it (the terminal view, a screen that does not own the
//                  mode) the chip stays
//   subagents      the <SubagentsButton/> node (only while a sub-agent runs), after the mode in the zone
//                  of controls
//   onOpenSubagents  when given, the "Subagentes" menu item (always there in the chat: the only way to the empty strip)
//   onBack         phone only (the screen passes it below 768): "Chats", back to the list of chats, 44px tall,
//                  arrow plus visible text. The stylesheet keeps only the agent and the state chips on a phone
//                  and shrinks "Interromper" to its icon below 1280 (the button keeps its aria-label either way).
//   showNotices    phone only, while the conversation is the view on screen: "Avisos" (the module rail, which has it
//                  everywhere else, is not there)
//   exit           { label, onExit } tablet and desktop (the screen leaves it out on a phone): the "‹" arrow before the
//                  path, back to the screen the chat was entered from ("Voltar para <label>")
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
  queueCount = 0,
  disabled = false,
  renameError = false,
  renameBusy = false,
  onRename,
  onEnd,
  onInterrupt,
  onOpenModel,
  onOpenConnectors,
  onBack,
  exit = null,
  terminal = false,
  onOpenTerminal,
  onOpenChat,
  sessionKey = null,
  chatsPanel = null,
  modeControl = null,
  subagents = null,
  onOpenSubagents,
  showNotices = false,
}) {
  const [renaming, setRenaming] = useState(false)
  // The screen offers the switch (`onOpenModel`) even before a model is known: the chat then runs the agent's default.
  const modelLabel = model || (onOpenModel ? 'Padrão do agente' : null)

  const engineItems = [
    ...(onOpenTerminal ? [{ id: 'open-terminal', label: 'Abrir no terminal', onSelect: onOpenTerminal }] : []),
    ...(onOpenChat ? [{ id: 'open-chat', label: 'Abrir no chat', onSelect: onOpenChat }] : []),
  ]
  const items = [
    ...(terminal ? [] : [{ id: 'rename', label: 'Renomear chat', onSelect: () => setRenaming(true) }]),
    ...engineItems,
    // The model chip hides in the compact header, below 1280 and beside the docked viewer: the menu keeps the function.
    ...(onOpenModel ? [{ id: 'model', label: 'Trocar modelo…', onSelect: () => !disabled && onOpenModel() }] : []),
    ...(onOpenConnectors ? [{ id: 'connectors', label: 'Conectores do agente…', onSelect: onOpenConnectors }] : []),
    ...(onOpenSubagents && !terminal ? [{ id: 'subagents', label: 'Subagentes', onSelect: onOpenSubagents }] : []),
    { id: 'end', label: 'Encerrar chat', tone: 'danger', separatorBefore: true, onSelect: onEnd },
  ]

  return (
    <header className="v3-chat-header">
      <div className="v3-chat-header__top">
        {onBack ? <BackButton onBack={onBack} /> : null}
        {exit ? <ExitArrow label={exit.label} onExit={exit.onExit} /> : null}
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
            <StopButton size="sm" interrupting={interrupting} queueCount={queueCount} showKey onInterrupt={onInterrupt} />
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
          {chatsPanel ? (
            <Button size="sm" className="v3-chat-conversations-button" aria-label="Chats" title="Chats" {...chatsPanelAttributes(chatsPanel)}>
              <ConversationsIcon />
              <span className="v3-chat-conversations-button__label">Chats</span>
            </Button>
          ) : null}
          {sessionKey ? <ViewerButton sessionKey={sessionKey} /> : null}
          {showNotices ? <NoticesButton /> : null}
          <ActionMenu label="Mais ações do chat" items={items} heading={{ label: 'Chat', text: title }} />
        </div>
      </div>
      <div className="v3-chat-header__meta v3-chat-header__chips">
        <Chip className="v3-chat-chip-agent" title={`Agente: ${agentName}`}>
          <span className="v3-chat-avatar v3-chat-avatar--mini" aria-hidden="true">{agentInitials(agentName)}</span>
          <span className="v3-chat-chip-agent__name">{agentName}</span>
        </Chip>
        {projectName ? <Chip className="v3-chat-chip-secondary v3-chat-chip-project">{projectName}</Chip> : null}
        {modelLabel ? (
          onOpenModel ? (
            <button
              type="button"
              className="v3-chat-model-chip v3-chat-chip-secondary v3-chat-chip-model"
              aria-label={`Modelo atual: ${modelLabel}. Trocar modelo`}
              title={modelLabel}
              aria-disabled={disabled ? 'true' : undefined}
              onClick={() => !disabled && onOpenModel()}
            >
              {modelLabel}
            </button>
          ) : (
            <Chip className="v3-chat-chip-secondary v3-chat-chip-model">{modelLabel}</Chip>
          )
        ) : null}
        {terminal || modeControl ? null : <Chip className="v3-chat-chip-secondary">{modeLabel(mode)}</Chip>}
        <div className="v3-chat-header__controls">{terminal ? null : modeControl}{terminal ? null : subagents}</div>
        {stateInfo ? <Chip tone="state" accent={stateInfo.accent} className={`v3-chat-chip-state ${stateInfo.className}`.trim()}>{stateInfo.label}</Chip> : null}
      </div>
    </header>
  )
}
