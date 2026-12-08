import { useLayoutEffect, useRef } from 'react'
import Button from '../../components/Button/Button.jsx'
import { PROJECTS_HOME_PATH } from '../../modules.js'
import ChatRowItem from './ChatRowItem.jsx'
import { toggleCollapsed } from './columnState.js'
import { internalLinkHandler } from './internalLink.js'
import { PlusButton, PlusIcon } from './NewChatPlus.jsx'

const STATE_CHIPS = [
  { value: 'all', label: 'Todos' },
  { value: 'needs_you', label: 'Esperando você' },
  { value: 'running', label: 'Rodando' },
  { value: 'stopped', label: 'Parados' },
]

// The persistent chats column of a workspace (desktop, 1280 px and up): the chats of ONE workspace grouped by
// project, one click from any of them. It is a landmark of its own, outside the tab panel (it is not content of the
// tab). It is CONTROLLED and holds no data of its own, so it never polls: the screen owns the one overview hook
// and passes what it read.
// directory: buildChatDirectory output over the rows of this workspace (the column picks its entry by key).
// state / onStateChange(patch): { query, state, collapsed, scrollTop } kept per workspace in the view context.
// activeKey: the open chat (null on the workspace screen); its row is marked and its group stays open.
// openChat(key), onBackToAll(), onNewChat(projectRef | null, trigger) (undefined: the workspace cannot start one).
// loadError / onRetry: the screen's read of the chats failed (shown only while there is nothing to list; the
// chats already read stay on screen) and its refetch.
// The scroll position is read from a ref and written once, when the column unmounts: no state per pixel.
export default function WorkspaceChatColumn({
  workspaceKey,
  workspaceName,
  directory,
  activeKey = null,
  openChat,
  onBackToAll,
  onNewChat,
  state,
  onStateChange,
  loadError = false,
  onRetry,
}) {
  const workspace = directory.workspaces.find((entry) => entry.key === workspaceKey) ?? null
  const groups = workspace ? workspace.groups : []
  const filtering = state.query.trim() !== '' || state.state !== 'all'
  const scrollerRef = useRef(null)
  const scrollTopRef = useRef(state.scrollTop)
  const latest = useRef({ onStateChange })
  latest.current = { onStateChange }

  // Restored before the first paint, so the list never shows a frame at the top. The unmount hands the last
  // position back to the view context.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (scroller) scroller.scrollTop = scrollTopRef.current
    return () => latest.current.onStateChange({ scrollTop: scrollTopRef.current })
  }, [])

  return (
    <nav className="v3-wscol" aria-label={`Chats de ${workspaceName}`}>
      <a href={PROJECTS_HOME_PATH} className="v3-wscol__back v3-type-body-sm" onClick={internalLinkHandler(onBackToAll, PROJECTS_HOME_PATH)}>
        ← Todos
      </a>
      <div className="v3-wscol__head">
        <p className="v3-wscol__name v3-type-title-sm">{workspaceName}</p>
        {onNewChat && (
          <Button size="sm" variant="primary" onClick={(event) => onNewChat(null, event.currentTarget)}>
            <PlusIcon />
            Novo chat
          </Button>
        )}
      </div>
      <div className="v3-wscol__tools" role="search">
        <input
          type="search"
          className="v3-input v3-wscol__search"
          placeholder="Buscar chat"
          aria-label="Buscar chat"
          autoComplete="off"
          value={state.query}
          onChange={(event) => onStateChange({ query: event.target.value })}
        />
        <div className="v3-allchats__chips" role="group" aria-label="Estado">
          {STATE_CHIPS.map((chip) => (
            <button
              key={chip.value}
              type="button"
              className="v3-allchats__chip v3-type-body-sm"
              aria-pressed={state.state === chip.value}
              onClick={() => onStateChange({ state: chip.value })}
            >
              {chip.label}{' '}
              <span className="v3-allchats__chip-count v3-type-mono-sm">{directory.counts[chip.value]}</span>
            </button>
          ))}
        </div>
      </div>
      <div
        ref={scrollerRef}
        className="v3-wscol__scroll"
        onScroll={(event) => { scrollTopRef.current = event.currentTarget.scrollTop }}
      >
        {directory.total === 0 && (
          directory.overall === 0
            ? loadError
              ? (
                <div className="v3-wscol__empty" role="alert">
                  <p className="v3-type-body-sm">Não consegui ler os chats agora.</p>
                  {onRetry && <Button size="sm" variant="secondary" onClick={onRetry}>Tentar de novo</Button>}
                </div>
              )
              : <p className="v3-wscol__empty v3-type-body-sm">Nenhum chat ainda</p>
            : (
              <div className="v3-wscol__empty">
                <p className="v3-type-body-sm">Nenhum chat para esses filtros</p>
                {filtering && (
                  <Button size="sm" variant="secondary" onClick={() => onStateChange({ query: '', state: 'all' })}>
                    Limpar filtros
                  </Button>
                )}
              </div>
            )
        )}
        {groups.map((group) => {
          const hasActive = group.rows.some((row) => row.key === activeKey)
          const isCollapsed = state.collapsed.includes(group.id) && !hasActive
          return (
            <div key={group.id} className="v3-wscol__group">
              <div className="v3-wscol__group-head">
                <button
                  type="button"
                  className="v3-allchats__toggle v3-wscol__toggle v3-type-body-sm"
                  aria-expanded={!isCollapsed}
                  onClick={() => onStateChange({ collapsed: toggleCollapsed(state.collapsed, group.id) })}
                >
                  <span className="v3-allchats__caret" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
                  {group.title}
                </button>
                <span className="v3-ws-chatgroup__side">
                  <span className="v3-ws-chatgroup__count v3-type-mono-sm">{group.rows.length}</span>
                  {onNewChat && group.kind === 'project' && !group.project.archived && (
                    <PlusButton name={group.project.name} onClick={(event) => onNewChat(group.project.key, event.currentTarget)} />
                  )}
                </span>
              </div>
              {!isCollapsed && (
                <ul className="v3-ws-chatlist">
                  {group.rows.map((row) => (
                    <ChatRowItem key={row.key} row={row} openChat={openChat} compact active={row.key === activeKey} />
                  ))}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </nav>
  )
}
