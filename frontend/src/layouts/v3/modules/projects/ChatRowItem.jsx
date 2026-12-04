import Chip from '../../components/Chip/Chip.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { relativeTime } from '../chat/chatLabels.js'
import { StateChip, agentInitials } from './AgentCard.jsx'
import { internalLinkHandler } from './internalLink.js'

// One line of a chat list: a real link to the conversation (or the terminal view). A plain click opens it in
// the app through `openChat`; a modified click is left to the browser. Shared by the workspace's Chats tab and
// the "Todos os chats" screen. `row` is a ChatRow of workspaceChats.js. `compact` is the narrow variant of the
// chats column; `active` marks the open chat (aria-current).
export default function ChatRowItem({ row, openChat, compact = false, active = false }) {
  const when = relativeTime(row.updatedAt)
  const rowClass = `v3-ws-chat${compact ? ' v3-ws-chat--compact' : ''}`
  return (
    <li>
      <a
        href={chatPath(row.key)}
        className={rowClass}
        aria-current={active ? 'true' : undefined}
        onClick={internalLinkHandler(openChat, row.key)}
      >
        <span className="v3-ws-chat__title v3-type-body-sm">
          <b>{row.title}</b>
          {row.item.archived && <> <Chip>arquivado</Chip></>}
        </span>
        <span className="v3-ws-chat__agent v3-type-body-sm">
          <span className="v3-agent-card__avatar v3-agent-card__avatar--small" aria-hidden="true">
            {agentInitials(row.agentName)}
          </span>
          {row.agentName}
        </span>
        <span className="v3-ws-chat__state"><StateChip item={row.item} /></span>
        <span className="v3-ws-chat__when v3-type-mono-sm">
          {when || (
            <>
              <span aria-hidden="true">—</span>
              <span className="v3-ws-sr">sem horário</span>
            </>
          )}
        </span>
      </a>
    </li>
  )
}
