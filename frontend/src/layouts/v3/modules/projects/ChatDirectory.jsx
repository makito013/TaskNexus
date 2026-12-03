import Button from '../../components/Button/Button.jsx'
import ChatRowItem from './ChatRowItem.jsx'

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`

// The wide list of the "Todos os chats" screen: workspace > project group > chat rows. It is CONTROLLED: the
// directory (chatDirectory.js) and the set of collapsed group ids come from the screen, so a poll tick that
// rebuilds the directory never resets a collapse (the ids are stable: workspace key, group id, session key).
// `openChat(key)` is the shared chat opener; `onClearFilters` is only used by the "no result" state.
export default function ChatDirectory({ directory, collapsed, onToggleCollapsed, openChat, onClearFilters }) {
  if (directory.total === 0) {
    return directory.overall === 0
      ? (
        <div className="v3-state-box">
          <h2 className="v3-type-title-md v3-state-box__title">Nenhum chat ainda</h2>
          <p className="v3-type-body v3-state-box__text">Quando houver conversas com os agentes, elas aparecem aqui.</p>
        </div>
      )
      : (
        <div className="v3-state-box">
          <h2 className="v3-type-title-md v3-state-box__title">Nenhum resultado para os filtros</h2>
          <p className="v3-type-body v3-state-box__text">Nenhum chat bate com a busca e os filtros escolhidos.</p>
          <Button variant="secondary" onClick={onClearFilters}>Limpar filtros</Button>
        </div>
      )
  }

  return (
    <div className="v3-allchats__list">
      {directory.workspaces.map((workspace) => {
        const headingId = `allchats-ws-${workspace.key}`
        return (
          <section key={workspace.key} className="v3-allchats__workspace" aria-labelledby={headingId}>
            <div className="v3-allchats__workspace-head">
              <h2 id={headingId} className="v3-allchats__workspace-title v3-type-title-sm">
                {workspace.dot && (
                  <span className="v3-workspace__dot" style={{ backgroundColor: `var(${workspace.dot})` }} aria-hidden="true" />
                )}
                {workspace.name}
              </h2>
              <span className="v3-allchats__workspace-meta v3-type-mono-sm">
                {plural(workspace.total, 'chat', 'chats')}
                {workspace.waitingCount > 0 && <> · <span>{workspace.waitingCount} esperando você</span></>}
              </span>
            </div>
            {workspace.groups.map((group) => {
              const isCollapsed = collapsed.has(group.id)
              return (
                <section key={group.id} className="v3-ws-chatgroup" aria-labelledby={`allchats-group-${group.id}`}>
                  <div className="v3-ws-chatgroup__head">
                    <h3 id={`allchats-group-${group.id}`} className="v3-ws-chatgroup__title v3-type-body">
                      <button
                        type="button"
                        className="v3-allchats__toggle"
                        aria-expanded={!isCollapsed}
                        onClick={() => onToggleCollapsed(group.id)}
                      >
                        <span className="v3-allchats__caret" aria-hidden="true">{isCollapsed ? '▸' : '▾'}</span>
                        {group.title}
                      </button>
                    </h3>
                    <span className="v3-ws-chatgroup__count v3-type-mono-sm">{plural(group.rows.length, 'chat', 'chats')}</span>
                  </div>
                  {!isCollapsed && (
                    <ul className="v3-ws-chatlist">
                      {group.rows.map((row) => <ChatRowItem key={row.key} row={row} openChat={openChat} />)}
                    </ul>
                  )}
                </section>
              )
            })}
          </section>
        )
      })}
    </div>
  )
}
