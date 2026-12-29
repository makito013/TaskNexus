import { useLayoutEffect, useRef, useState } from 'react'
import Button from '../../components/Button/Button.jsx'
import Chip from '../../components/Chip/Chip.jsx'
import NoticesButton from '../../components/NoticesButton/NoticesButton.jsx'
import Panel from '../../components/Panel/Panel.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import ChatFolderAccordion from '../projects/ChatFolderAccordion.jsx'
import ActionMenu from './ActionMenu.jsx'
import { chatTitle, orderChats } from './chatLabels.js'
import RenameField from './RenameField.jsx'

const SKELETON_ROWS = 3
// The id of the <nav>: the "Chats" button of the header points at it (aria-controls).
export const CHAT_LIST_ID = 'v3-chat-panel-list'
const NO_IDS = new Set()
// What scrolls the list: the list itself beside the chat, the body of the sheet in the drawer.
export const listScroller = (list) => list?.closest('.v3-chat-drawer__body') ?? list

// The one engine switch a row can offer: a conversation in the terminal goes to the chat, any other to the terminal.
function engineItems(session, { onOpenTerminal, onOpenChat }) {
  if (session.engine === 'pty') {
    return onOpenChat ? [{ id: 'open-chat', label: 'Abrir no chat', onSelect: () => onOpenChat(session) }] : []
  }
  return onOpenTerminal ? [{ id: 'open-terminal', label: 'Abrir no terminal', onSelect: () => onOpenTerminal(session) }] : []
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false">
      <path d="M10 4.5v11M4.5 10h11" />
    </svg>
  )
}

// List of the chats of a project (R-LISTA): five states in a fixed order, the most recent first
// inside each state, the "importado do terminal" seal, a "⋯" menu per row, inline rename and a
// callback to end a chat (the screen owns the confirmation dialog).
//   chats           rows of GET /api/chat/sessions
//   activeKey       the open chat (aria-current)
//   overrides       { [key]: { pendingCount, running, tool, attentionSeen } } of the open chat
//   fallbackTitles  { [key]: first message } for chats with no name
//   loaded / available   provider flags (loading skeleton, partial and total failure)
//   actions         useChatListActions()
//   onOpenTerminal(chat) / onOpenChat(chat)   when given, a row's menu offers the engine switch that fits its
//                   engine: "Abrir no terminal" for a chat, "Abrir no chat" for a conversation that lives in the
//                   terminal (the screen owns the confirmation dialogs)
//   onLeave         phone only: "Voltar para <projeto>", or "Voltar para Projetos" when the project is not
//                   known (the shell rail is hidden there, so the list view is the way out of the chat route)
//   showNotices     phone only, while the list is the view on screen: "Avisos" (see ChatHeader)
//   leaveLabel      the text of that button (default "Voltar para Projetos")
//   groups          optional: [{ id, title, waitingCount, chats }]. Without it the list is flat, as it always was.
//                   With it each folder of the project is a ChatFolderAccordion section over its rows (`chats` then only
//                   decides the loading / failure states). `collapsed` is the ids folded and `onCollapsedChange(next)`
//                   gives the new list: the state belongs to the screen. The folder of the open chat never folds (its
//                   header does nothing and no fold is written), and neither does any folder while `searching`.
//   toolbar         a node under the head (the search and chips of the screen)
//   searching       the search text is not empty: every folder stays open and "Esconder todos" waits
//   filtering       a filter is on: an empty list says "no chat for these filters" with `onClearFilters`
//   othersEmpty     with a filter on, the only chat left is the open one (it is listed whatever the filters say):
//                   a line under it says "no other chat for these filters", with the same way out
//   listLabel / emptyText   the landmark name and the empty sentence (they name the scope: the project, or its folder)
//   restoreScrollTop   where the list was before the chat was switched; applied once, as soon as the list can scroll
export default function ChatList({
  chats,
  activeKey = null,
  overrides = {},
  fallbackTitles = {},
  loaded = true,
  available = true,
  actions,
  onOpen,
  onNewChat,
  onEnd,
  onRetry,
  onLeave,
  leaveLabel = 'Voltar para Projetos',
  showNotices = false,
  onOpenTerminal,
  onOpenChat,
  groups,
  collapsed = [],
  onCollapsedChange,
  toolbar = null,
  searching = false,
  filtering = false,
  othersEmpty = false,
  onClearFilters,
  listLabel = 'Chats da pasta',
  emptyText = 'Nenhum chat nesta pasta ainda.',
  restoreScrollTop = null,
}) {
  const [renamingKey, setRenamingKey] = useState(null)
  // What the persistent role="status" region says (the "Esconder todos" button speaks through it).
  const [announcement, setAnnouncement] = useState('')
  const grouped = Array.isArray(groups)
  const ordered = orderChats(chats, overrides)
  // A filter that empties the list is not a failure: the filter message (with its way out) says it.
  const failedTotal = loaded && !available && chats.length === 0 && !filtering
  const partial = loaded && !available && chats.length > 0

  // The list remounts per chat. A hidden list (phone, a drawer not open yet) does not take a scroll: it is tried again
  // on the next render and frame until it does.
  const navRef = useRef(null)
  const restoredRef = useRef(false)
  useLayoutEffect(() => {
    if (restoredRef.current || !restoreScrollTop || !loaded) return undefined
    const apply = () => {
      const scroller = listScroller(navRef.current)
      if (restoredRef.current || !scroller) return
      scroller.scrollTop = restoreScrollTop
      restoredRef.current = scroller.scrollTop > 0
    }
    apply()
    const frame = requestAnimationFrame(apply)
    return () => cancelAnimationFrame(frame)
  })

  const open = (event, key) => {
    event.preventDefault()
    onOpen(key)
  }

  // One row, flat or inside a group: the same link, rename field and "⋯" menu.
  const renderRow = ({ session, info }) => {
    const key = session.session_key
    const title = chatTitle(session, fallbackTitles[key])
    const active = key === activeKey
    return (
      <li key={key} className={`v3-chat-row${active ? ' v3-chat-row--active' : ''}`}>
        {renamingKey === key ? (
          <RenameField
            initial={session.display_name || ''}
            label={`Novo nome do chat ${title}`}
            error={actions.renameError === key}
            busy={actions.busyKey === key}
            onSave={(name) => actions.renameChat(key, name)}
            onCancel={() => {
              actions.clearRenameError()
              setRenamingKey(null)
            }}
          />
        ) : (
          <a
            className="v3-chat-row__link"
            href={chatPath(key)}
            aria-current={active ? 'true' : undefined}
            onClick={(event) => open(event, key)}
          >
            <span className="v3-chat-row__title">{title}</span>
            <span className="v3-chat-row__meta">
              <Chip tone="state" accent={info.accent} className={info.className}>{info.label}</Chip>
              <span className="v3-chat-row__detail v3-type-caption">{info.detail}</span>
            </span>
            {session.origin === 'imported_from_pty' ? (
              <span className="v3-chat-row__seal"><Chip>importado do terminal</Chip></span>
            ) : null}
          </a>
        )}
        <ActionMenu
          label={`Ações do chat ${title}`}
          items={[
            { id: 'open', label: 'Abrir', onSelect: () => onOpen(key) },
            { id: 'rename', label: 'Renomear', onSelect: () => setRenamingKey(key) },
            ...engineItems(session, { onOpenTerminal, onOpenChat }),
            { id: 'end', label: 'Encerrar', tone: 'danger', separatorBefore: true, onSelect: () => onEnd(session) },
          ]}
        />
      </li>
    )
  }

  let body
  if (!loaded) {
    body = (
      <div aria-busy="true">
        <span className="v3-chat-sr-only" role="status">Carregando chats…</span>
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <div key={index} className="v3-chat-list__skeleton" aria-hidden="true" />
        ))}
      </div>
    )
  } else if (failedTotal) {
    body = (
      <div className="v3-chat-state v3-chat-state--error">
        <p className="v3-chat-state__title">Não foi possível carregar os chats.</p>
        <Button size="sm" onClick={onRetry}>Tentar de novo</Button>
      </div>
    )
  } else if (grouped ? groups.every((group) => group.chats.length === 0) : ordered.length === 0) {
    body = filtering ? (
      <div className="v3-chat-state">
        <p className="v3-chat-state__title">Nenhum chat para esses filtros.</p>
        <Button size="sm" onClick={onClearFilters}>Limpar filtros</Button>
      </div>
    ) : (
      <div className="v3-chat-state">
        <p className="v3-chat-state__title">{emptyText}</p>
        <Button variant="primary" onClick={onNewChat}>Novo chat</Button>
      </div>
    )
  } else if (grouped) {
    // The open chat's folder never folds under it (a stored fold would have no effect now and would surprise the user
    // later, when another chat is opened); a search opens them all, and the fold comes back when it is cleared.
    const sections = groups.map((group) => ({
      id: group.id,
      title: group.title,
      projectLabel: group.projectLabel ?? null,
      rows: orderChats(group.chats, overrides),
      waitingCount: group.waitingCount ?? 0,
      newChat: null,
    }))
    const holdsOpenChat = (section) => section.rows.some(({ session }) => session.session_key === activeKey)
    const forcedOpen = new Set(sections.filter((section) => searching || holdsOpenChat(section)).map((section) => section.id))
    body = (
      <>
      <ChatFolderAccordion
        sections={sections}
        collapsed={collapsed}
        onCollapsedChange={onCollapsedChange}
        renderRow={renderRow}
        forcedOpen={forcedOpen}
        foldable={sections.length > 1}
        toggleAll
        searching={searching}
        announce={setAnnouncement}
        idPrefix="chat-panel"
      />
      <p role="status" className="v3-chat-sr-only">{announcement}</p>
      {filtering && othersEmpty ? (
        <div className="v3-chat-state">
          <p className="v3-chat-state__title">Nenhum outro chat para esses filtros.</p>
          <Button size="sm" onClick={onClearFilters}>Limpar filtros</Button>
        </div>
      ) : null}
      </>
    )
  } else {
    body = <ul className="v3-chat-list__rows" role="list">{ordered.map(renderRow)}</ul>
  }

  return (
    <nav ref={navRef} id={CHAT_LIST_ID} className="v3-chat-list" aria-label={listLabel}>
      {onLeave ? (
        <Button variant="text" className="v3-chat-list__leave" onClick={onLeave}>{leaveLabel}</Button>
      ) : null}
      <div className="v3-chat-list__head">
        <h2 className="v3-chat-list__title" tabIndex={-1}>Chats</h2>
        <Button variant="primary" onClick={onNewChat}>
          <PlusIcon />
          Novo chat
        </Button>
        {showNotices ? <NoticesButton /> : null}
      </div>
      {toolbar}
      {partial ? <Panel notice="fin">Estado ao vivo indisponível.</Panel> : null}
      {actions.endError ? <p className="v3-msg v3-msg--err" role="alert">Não foi possível encerrar. Tente de novo.</p> : null}
      {body}
    </nav>
  )
}
