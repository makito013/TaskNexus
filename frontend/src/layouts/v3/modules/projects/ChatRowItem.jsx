import Chip from '../../components/Chip/Chip.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import ActionMenu from '../chat/ActionMenu.jsx'
import { relativeTime } from '../chat/chatLabels.js'
import { StateChip, agentInitials } from './AgentCard.jsx'
import { cardStateLabel } from './agentBoard.js'
import { internalLinkHandler } from './internalLink.js'
import './Workspaces.css'

// One line of a list of chats: a real link to the conversation (or the terminal view). A plain click opens it in the
// app through `openChat`; a modified click is left to the browser. The folder and the project are NOT on the line
// (the folder is the header it sits under). `row` is a ChatRow of workspaceChats.js. `compact` is the narrow variant of
// the chats column; `active` marks the open chat (aria-current).
// `onEnd(row)`: when given, a "⋯" menu sits beside the link (never inside it) with "Abrir" and "Encerrar"; the screen
// owns the confirmation dialog and the request. Without it the line only reads.
// Shape: the title (it may break over two lines), "agent · state" and the time. The whole link is named
// "{title}, [arquivado,] [Automação,] {agent}, {state}, {time}" so the visible words are all in the name (WCAG 2.5.3).
// `automation`: the chat was opened by an automation (phase F) and carries the "Automação" badge.
export default function ChatRowItem({ row, openChat, compact = false, active = false, onEnd = null, automation = false }) {
  const when = relativeTime(row.updatedAt)
  const rowClass = `v3-ws-chat${compact ? ' v3-ws-chat--compact' : ''}`
  const name = [row.title, row.item.archived ? 'arquivado' : null, automation ? 'Automação' : null, row.agentName, cardStateLabel(row.item), when || 'sem horário']
    .filter(Boolean)
    .join(', ')
  const link = (
    <a
      href={chatPath(row.key)}
      className={rowClass}
      aria-label={name}
      aria-current={active ? 'true' : undefined}
      onClick={internalLinkHandler(openChat, row.key)}
    >
      <span className="v3-ws-chat__title v3-type-body-sm">
        <b>{row.title}</b>
        {row.item.archived && <> <Chip>arquivado</Chip></>}
        {automation && <> <Chip>Automação</Chip></>}
      </span>
      <span className="v3-ws-chat__meta v3-type-body-sm">
        <span className="v3-ws-chat__agent">
          <span className="v3-agent-card__avatar v3-agent-card__avatar--small" aria-hidden="true">
            {agentInitials(row.agentName)}
          </span>
          {row.agentName}
        </span>
        <span className="v3-ws-chat__dot" aria-hidden="true">·</span>
        <span className="v3-ws-chat__state"><StateChip item={row.item} /></span>
      </span>
      <span className="v3-ws-chat__when v3-type-mono-sm" aria-hidden="true">
        {when || '—'}
      </span>
    </a>
  )
  if (!onEnd) return <li>{link}</li>
  return (
    <li className="v3-ws-chat-row">
      {link}
      <ActionMenu
        className="v3-ws-chat-row__menu"
        label={`Ações do chat ${row.title}`}
        items={[
          { id: 'open', label: 'Abrir', onSelect: () => openChat(row.key) },
          { id: 'end', label: 'Encerrar', tone: 'danger', separatorBefore: true, onSelect: () => onEnd(row) },
        ]}
      />
    </li>
  )
}
