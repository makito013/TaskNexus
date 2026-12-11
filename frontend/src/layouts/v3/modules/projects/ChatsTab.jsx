import { useMemo } from 'react'
import Button from '../../components/Button/Button.jsx'
import { useProjectsSessions } from '../../sessions/useProjectsSessions.js'
import ChatFilterBar from './ChatFilterBar.jsx'
import ChatFolderAccordion from './ChatFolderAccordion.jsx'
import ChatRowItem from './ChatRowItem.jsx'
import { buildChatDirectory, folderSections } from './chatDirectory.js'
import { PlusIcon } from './NewChatPlus.jsx'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'
import { idleProjectsOf } from './workspaceChats.js'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`
const NO_FILTERS = { q: '', state: 'all', recent: 'all', folder: '' }
const NO_IDS = new Set()

// The Chats list of Projetos: every session of the scope (Claude chats and terminal agents) as folders with their chats
// inside (ChatFolderAccordion), for "Todos" (`workspaceKey` ''), one project or "Sem projeto". A row is a real link to the
// conversation (or the terminal view): a plain click opens it in the app, a modified click is left to the browser.
// `rows` are the session rows already filtered by the screen ("Só quem espera você", "Mostrar arquivados");
// `showIdle` is off while a filter hides chats (the folders it hides would look like folders without one).
// `filters` ({ q, state, recent, folder }) and `onFiltersChange(patch)` give the list its own search and chips; they live in
// the view context, per scope. `folder` is the id of the one folder shown, already checked by the screen. Without
// `onFiltersChange` there is no bar.
// `collapsed` / `onCollapsedChange(next)`: the folded folders, in the view context under columnKeyForScope(workspaceKey).
// `announce(text)`: the screen's role="status" region.
// `onNewChatInFolder(projectRef, trigger)`: the "+" of a registered, active folder of an active project.
// `newChat` is only given inside one project that is not archived, and holds what an empty project offers:
// { onNewChat(projectRef | null, trigger) | undefined, onAddProject(trigger) | undefined, onShowAll() | undefined }.
// `onNewChat` is undefined when the project has no folder to start one in.
// `onEndChat(row)`: each line gets a "⋯" menu with "Encerrar" (the screen confirms and ends).
// `onClearFolder({ title, projectLabel, keys })`: each folder header gets a "⋯" with "Limpar conversas"; `keys` are every
// chat of that folder in `allRows` (the scope with "Mostrar arquivados" only: no search, chip, recency or "Só quem espera
// você"), so what a filter hides is cleared too. The screen confirms and ends them.
export default function ChatsTab({
  rows,
  registry,
  workspaceKey,
  updatedAtByKey,
  createdAtByKey,
  showArchived,
  showIdle = true,
  newChat = null,
  onNewChatInFolder = null,
  filters = NO_FILTERS,
  onFiltersChange = null,
  collapsed,
  onCollapsedChange,
  announce = null,
  onEndChat = null,
  onClearFolder = null,
  allRows = null,
}) {
  const { openChat, chats } = useProjectsSessions()
  // The chats an automation opened (phase F): their line carries the "Automação" badge.
  const automationKeys = useMemo(
    () => new Set((Array.isArray(chats) ? chats : []).filter((chat) => chat?.origin === 'automation').map((chat) => chat.session_key)),
    [chats],
  )
  const directory = useMemo(
    () => buildChatDirectory({
      rows, updatedAtByKey, createdAtByKey, query: filters.q, state: filters.state, recent: filters.recent, now: Date.now() / 1000, folder: filters.folder,
    }),
    [rows, updatedAtByKey, createdAtByKey, filters],
  )
  // Every chat of each folder, whatever the filters show ("Limpar conversas" clears what they hide too).
  const keysByFolder = useMemo(() => {
    if (!onClearFolder) return null
    const all = buildChatDirectory({ rows: allRows ?? rows, updatedAtByKey, createdAtByKey })
    return new Map(folderSections(all, { withProjectLabel: false }).map((section) => [section.id, section.rows.map((row) => row.key)]))
  }, [onClearFolder, allRows, rows, updatedAtByKey, createdAtByKey])
  const sections = useMemo(
    () => folderSections(directory, { withProjectLabel: workspaceKey === '' }).map((section) => {
      const keys = keysByFolder?.get(section.id) ?? []
      return {
        ...section,
        newChat: onNewChatInFolder && section.kind === 'project' && !section.project.archived && !section.workspaceArchived
          ? { name: section.title, onClick: (event) => onNewChatInFolder(section.project.key, event.currentTarget) }
          : null,
        onClearChats: onClearFolder && keys.length > 0
          ? () => onClearFolder({ title: section.title, projectLabel: section.projectLabel ?? null, keys })
          : null,
      }
    }),
    [directory, workspaceKey, onNewChatInFolder, onClearFolder, keysByFolder],
  )
  const idleProjects = useMemo(
    () => idleProjectsOf({ registry, workspaceKey, groups: sections, showArchived }),
    [registry, workspaceKey, sections, showArchived],
  )
  const onNewChat = newChat?.onNewChat
  const searching = filters.q.trim() !== ''
  const filtering = searching || filters.state !== 'all' || filters.recent !== 'all' || filters.folder !== ''
  const total = directory.total
  const filteredOut = filtering && rows.length > 0 && total === 0
  // A search opens every folder it found something in (the fold is not written: it is back when the search is cleared).
  const forcedOpen = useMemo(() => (searching ? new Set(sections.map((section) => section.id)) : NO_IDS), [searching, sections])
  const summary = `${plural(sections.length, 'pasta', 'pastas')}, ${plural(total, 'chat', 'chats')}`

  return (
    <div className="v3-ws-chats">
      {onFiltersChange && (rows.length > 0 || filtering) && (
        <ChatFilterBar
          text={filters.q}
          onTextChange={(q) => onFiltersChange({ q })}
          state={filters.state}
          onStateChange={(state) => onFiltersChange({ state })}
          recent={filters.recent}
          onRecentChange={(recent) => onFiltersChange({ recent })}
          counts={directory.counts}
        />
      )}
      {total === 0 && !filteredOut && <ChatsEmpty workspaceKey={workspaceKey} newChat={newChat} />}
      {filteredOut && <FiltersEmpty onClear={() => onFiltersChange(NO_FILTERS)} />}
      {sections.length > 0 && (
        <ChatFolderAccordion
          sections={sections}
          collapsed={collapsed}
          onCollapsedChange={onCollapsedChange}
          renderRow={(row) => <ChatRowItem key={row.key} row={row} openChat={openChat} onEnd={onEndChat} automation={automationKeys.has(row.key)} />}
          forcedOpen={forcedOpen}
          foldable={sections.length > 1}
          toggleAll
          searching={searching}
          summary={summary}
          announce={announce}
          idPrefix="chats"
        />
      )}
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
