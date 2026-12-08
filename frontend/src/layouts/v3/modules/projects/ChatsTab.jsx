import { useMemo } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import ChatFilterBar from './ChatFilterBar.jsx'
import ChatRowItem from './ChatRowItem.jsx'
import { PlusButton, PlusIcon } from './NewChatPlus.jsx'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'
import { applyChatFilters, buildWorkspaceChats } from './workspaceChats.js'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
const NO_FILTERS = { q: '', state: 'all', live: 'all' }

// The Chats tab of level 2: every session of the workspace (Claude chats and terminal agents) grouped by
// project. A row is a real link to the conversation (or the terminal view): a plain click opens it in the
// app, a modified click is left to the browser. `rows` are the session rows already filtered by the toolbar;
// `showIdle` is off while a filter hides chats (the projects it hides would look like projects without one).
// `newChat` is only given inside one project that is not archived, and holds what starts a chat:
// { onNewChat(projectRef | null, trigger) | undefined, onAddProject(trigger) | undefined, onShowAll() | undefined }.
// Without it the tab
// only reads and offers no button. `onNewChat` is undefined when the workspace has no project to start one in.
// `filters` ({ q, state, live }) and `onFiltersChange(patch)` give the tab its own search and chips (state is
// the screen's, kept per workspace in the view context); without `onFiltersChange` there is no bar.
export default function ChatsTab({
  rows,
  registry,
  workspaceKey,
  updatedAtByKey,
  showArchived,
  showIdle = true,
  newChat = null,
  filters = NO_FILTERS,
  onFiltersChange = null,
}) {
  const { openChat } = useProjectsSessions()
  const { shown, counts } = useMemo(() => applyChatFilters(rows, workspaceKey, filters), [rows, workspaceKey, filters])
  const { groups, idleProjects, total } = useMemo(
    () => buildWorkspaceChats({ rows: shown, registry, workspaceKey, updatedAtByKey, showArchived }),
    [shown, registry, workspaceKey, updatedAtByKey, showArchived],
  )
  const onNewChat = newChat?.onNewChat
  const filtering = filters.q.trim() !== '' || filters.state !== 'all' || filters.live !== 'all'
  const filteredOut = filtering && rows.length > 0 && total === 0

  return (
    <div className="v3-ws-chats">
      {onFiltersChange && (rows.length > 0 || filtering) && (
        <ChatFilterBar
          text={filters.q}
          onTextChange={(q) => onFiltersChange({ q })}
          state={filters.state}
          onStateChange={(state) => onFiltersChange({ state })}
          live={filters.live}
          onLiveChange={(live) => onFiltersChange({ live })}
          counts={counts}
        />
      )}
      {total === 0 && !filteredOut && <ChatsEmpty workspaceKey={workspaceKey} newChat={newChat} />}
      {filteredOut && <FiltersEmpty onClear={() => onFiltersChange(NO_FILTERS)} />}
      {groups.map((group) => {
        const headingId = `ws-chats-${group.id}`
        return (
          <section key={group.id} className="v3-ws-chatgroup" aria-labelledby={headingId}>
            <div className="v3-ws-chatgroup__head">
              <h2 id={headingId} className="v3-ws-chatgroup__title v3-type-body">{group.title}</h2>
              <div className="v3-ws-chatgroup__side">
                <span className="v3-ws-chatgroup__count v3-type-mono-sm">{plural(group.rows.length, 'chat', 'chats')}</span>
                {onNewChat && group.kind === 'project' && !group.project.archived && (
                  <PlusButton name={group.project.name} onClick={(event) => onNewChat(group.project.key, event.currentTarget)} />
                )}
              </div>
            </div>
            <ul className="v3-ws-chatlist">
              {group.rows.map((row) => <ChatRowItem key={row.key} row={row} openChat={openChat} />)}
            </ul>
          </section>
        )
      })}
      {showIdle && !filtering && idleProjects.length > 0 && (
        <p className="v3-ws-idle v3-type-body-sm">
          <b>Pastas sem chat:</b>{' '}
          {onNewChat ? idleProjects.map((project) => (
            project.archived
              ? <span key={project.key} className="v3-ws-idle__item">{project.name} (arquivada)</span>
              : (
                <Button
                  key={project.key}
                  size="sm"
                  className="v3-ws-idle__item"
                  aria-label={`Novo chat em ${project.name}`}
                  onClick={(event) => onNewChat(project.key, event.currentTarget)}
                >
                  <PlusIcon />
                  {project.name}
                </Button>
              )
          )) : idleProjects.map((project) => project.name).join(', ')}
        </p>
      )}
    </div>
  )
}

function FiltersEmpty({ onClear }) {
  return (
    <div className="v3-state-box">
      <h2 className="v3-type-title-md v3-state-box__title">Nenhum chat neste filtro</h2>
      <p className="v3-type-body v3-state-box__text">Tente outra busca ou limpe os filtros.</p>
      <Button variant="secondary" onClick={onClear}>Limpar filtros</Button>
    </div>
  )
}

function ChatsEmpty({ workspaceKey, newChat }) {
  let title = 'Nenhuma sessão ainda.'
  let text = null
  if (workspaceKey === NO_WORKSPACE_VALUE) {
    title = 'Nenhuma sessão fora dos projetos.'
  } else if (workspaceKey !== '') {
    title = 'Este projeto ainda não tem chats'
    text = newChat && !newChat.onNewChat
      ? 'Adicione uma pasta para começar ou veja os chats de todos os projetos.'
      : 'Comece um chat nele ou veja os chats de todos os projetos.'
  }
  return (
    <div className="v3-state-box">
      <h2 className="v3-type-title-md v3-state-box__title">{title}</h2>
      {text && <p className="v3-type-body v3-state-box__text">{text}</p>}
      {newChat?.onNewChat && (
        <Button variant="primary" onClick={(event) => newChat.onNewChat(null, event.currentTarget)}>Novo chat</Button>
      )}
      {newChat && !newChat.onNewChat && newChat.onAddProject && (
        <Button variant="primary" onClick={(event) => newChat.onAddProject(event.currentTarget)}>Adicionar pasta</Button>
      )}
      {newChat?.onShowAll && <Button variant="secondary" onClick={newChat.onShowAll}>Ver todos</Button>}
    </div>
  )
}
