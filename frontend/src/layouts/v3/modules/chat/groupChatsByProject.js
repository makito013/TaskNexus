import { buildProjectsLive } from '../../sessions/ProjectsSessionsProvider.jsx'
import { filterSessions, listSessions } from '../projects/agentBoard.js'
import { buildChatDirectory } from '../projects/chatDirectory.js'

// The model of the chats column of the open chat. Pure: no React, no I/O.
//
// It does NOT own any filter or grouping rule: the rows come from the same `listSessions` the "Todos os chats"
// screen reads, and the search / state / Ativas-Salvas filters, the grouping (workspace > project, "Sem projeto"
// last) and the order are those of `buildChatDirectory`. This file only picks the scope, then hands each group
// back with the RAW chats of the API (`GET /api/chat/sessions`), which is what `ChatList` draws.
//
// scope: where the list comes from (see chatColumnScope)
//   { kind: 'workspace', workspaceKey } | { kind: 'all' } | { kind: 'project', projectRef }
// -> { groups: [{ id, title, kind, workspaceLabel, chats }], counts, total, overall, others }
//   workspaceLabel: the workspace name, only in the "all" scope (null elsewhere: the column already is one workspace)
//   total: the chats shown; overall: the chats of the scope before search / state / Ativas-Salvas
//   others: the chats shown besides the open one. The open chat is listed whatever the filters say (and so is its
//   group, expanded); `counts` do not include it unless it passes the search and Ativas-Salvas filters.

const inScope = (scope) => (row) => {
  if (scope.kind === 'workspace') return row.scope === scope.workspaceKey
  if (scope.kind === 'project') return row.projectKey === scope.projectRef
  return true
}

const updatedAtOf = (chats) => Object.fromEntries(chats.map((chat) => [chat.session_key, chat.updated_at]))

export function groupChatsByProject({
  chats, liveByKey, registryIndex, agents, scope, filters, showArchived, activeKey = null,
}) {
  const { active, persisted } = buildProjectsLive(chats, liveByKey)
  const scoped = listSessions({ registry: registryIndex, agents, active, persisted }).filter(inScope(scope))
  // The open chat stays listed even when its project is archived, or when a filter excludes it (`pinnedKey` below):
  // the list must always show where you are.
  const rows = filterSessions(scoped, { showArchived })
  const open = activeKey && !rows.some((row) => row.key === activeKey) ? scoped.find((row) => row.key === activeKey) : null
  const directory = buildChatDirectory({
    rows: open ? [...rows, open] : rows,
    updatedAtByKey: updatedAtOf(chats),
    query: filters.q,
    state: filters.state,
    live: filters.live,
    pinnedKey: activeKey,
  })

  const byKey = new Map(chats.map((chat) => [chat.session_key, chat]))
  const groups = directory.workspaces.flatMap((workspace) => workspace.groups.map((group) => ({
    id: group.id,
    title: group.title,
    kind: group.kind,
    workspaceLabel: scope.kind === 'all' ? workspace.name : null,
    chats: group.rows.map((row) => byKey.get(row.key)).filter(Boolean),
  })))
  const others = groups.reduce((sum, group) => sum + group.chats.filter((entry) => entry.session_key !== activeKey).length, 0)
  return { groups, counts: directory.counts, total: directory.total, overall: directory.overall, others }
}

// The registry has not answered (or failed): rows cannot be placed, so the column is the chats of the open
// chat's project in ONE group. Its id is the project reference, the id the registry gives the same group later, so
// the group does not move nor lose its fold when the other ones arrive.
export function singleProjectColumn({ chats, projectRef, projectName }) {
  const own = chats.filter((chat) => chat.project_ref === projectRef)
  return {
    groups: [{ id: projectRef, title: projectName, kind: 'project', workspaceLabel: null, chats: own }],
    counts: null,
    total: own.length,
    overall: own.length,
  }
}

// Where the list comes from. `fromAllChats` is true when the chat was opened from "Todos os chats" (the shell's
// chat origin), `place` is resolveChatPlace's answer for the open chat.
//   from "Todos os chats"         -> every chat
//   from a workspace, or no origin (direct link) -> the workspace of the chat. A chat opened from a workspace
//                                  belongs to it, so the two reads agree; and the open chat is always in its list
//   no workspace known            -> only the chats of the same project
//   registry loading or failed    -> only the project of the chat
export function chatColumnScope({ fromAllChats, place, projectRef }) {
  const onlyProject = { kind: 'project', projectRef }
  if (place.status !== 'ready') return onlyProject
  if (fromAllChats) return { kind: 'all' }
  return place.workspace ? { kind: 'workspace', workspaceKey: place.workspace.key } : onlyProject
}
