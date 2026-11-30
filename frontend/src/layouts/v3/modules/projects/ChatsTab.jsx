import { useMemo } from 'react'
import Chip from '../../components/Chip/Chip.jsx'
import { chatPath } from '../../sessions/ProjectsSessionsProvider.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import { relativeTime } from '../chat/chatLabels.js'
import { StateChip, agentInitials } from './AgentCard.jsx'
import { internalLinkHandler } from './internalLink.js'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'
import { buildWorkspaceChats } from './workspaceChats.js'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

// The Chats tab of level 2: every session of the workspace (Claude chats and terminal agents) grouped by
// project. A row is a real link to the conversation (or the terminal view): a plain click opens it in the
// app, a modified click is left to the browser. `rows` are the session rows already filtered by the toolbar;
// `showIdle` is off while a filter hides chats (the projects it hides would look like projects without one).
export default function ChatsTab({ rows, registry, workspaceKey, updatedAtByKey, showArchived, showIdle = true }) {
  const { openChat } = useProjectsSessions()
  const { groups, idleProjects, total } = useMemo(
    () => buildWorkspaceChats({ rows, registry, workspaceKey, updatedAtByKey, showArchived }),
    [rows, registry, workspaceKey, updatedAtByKey, showArchived],
  )
  const workspaceName = registry.workspaceByKey.get(workspaceKey)?.name ?? workspaceKey

  return (
    <div className="v3-ws-chats">
      {total === 0 && <ChatsEmpty workspaceKey={workspaceKey} workspaceName={workspaceName} />}
      {groups.map((group) => {
        const headingId = `ws-chats-${group.id}`
        return (
          <section key={group.id} className="v3-ws-chatgroup" aria-labelledby={headingId}>
            <div className="v3-ws-chatgroup__head">
              <h2 id={headingId} className="v3-ws-chatgroup__title v3-type-body">{group.title}</h2>
              <span className="v3-ws-chatgroup__count v3-type-mono-sm">{plural(group.rows.length, 'chat', 'chats')}</span>
            </div>
            <ul className="v3-ws-chatlist">
              {group.rows.map((row) => <ChatRowItem key={row.key} row={row} openChat={openChat} />)}
            </ul>
          </section>
        )
      })}
      {showIdle && idleProjects.length > 0 && (
        <p className="v3-ws-idle v3-type-body-sm">
          <b>Projetos sem chat:</b> {idleProjects.map((project) => project.name).join(', ')}
        </p>
      )}
    </div>
  )
}

function ChatsEmpty({ workspaceKey, workspaceName }) {
  let title = 'Nenhuma sessão ainda.'
  let text = null
  if (workspaceKey === NO_WORKSPACE_VALUE) {
    title = 'Nenhuma sessão fora dos workspaces.'
  } else if (workspaceKey !== '') {
    title = `Nenhum chat em ${workspaceName} ainda`
    text = 'Escolha um projeto e um agente para começar.'
  }
  return (
    <div className="v3-state-box">
      <h2 className="v3-type-title-md v3-state-box__title">{title}</h2>
      {text && <p className="v3-type-body v3-state-box__text">{text}</p>}
    </div>
  )
}

function ChatRowItem({ row, openChat }) {
  const when = relativeTime(row.updatedAt)
  return (
    <li>
      <a href={chatPath(row.key)} className="v3-ws-chat" onClick={internalLinkHandler(openChat, row.key)}>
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
