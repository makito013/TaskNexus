import { withHiddenChats, withoutKeys } from '../../sessions/automationChats.js'
import { buildProjectsLive } from '../../sessions/ProjectsSessionsProvider.jsx'
import { filterSessions, listSessions } from '../projects/agentBoard.js'
import { buildChatDirectory } from '../projects/chatDirectory.js'

// The model of the chats panel of the open chat. Pure: no React, no I/O.
//
// It does NOT own any filter or grouping rule: the rows come from the same `listSessions` the Projetos screen reads,
// and the search / state / recency filters, the grouping (folder inside project, "Sem projeto" last) and the order
// are those of `buildChatDirectory`. This file only picks the scope, then hands each group back with the RAW chats of the
// API (`GET /api/chat/sessions`), which is what `ChatList` draws.
//
// scope: where the list comes from (see chatColumnScope)
//   { kind: 'all' } | { kind: 'workspace', workspaceKey } | { kind: 'project', projectRef }
// -> { groups: [{ id, title, kind, project, waitingCount, chats }], counts, total, overall, others }
//   project: the registry project of a folder group (null for "Sem pasta" and the like)
//   projectLabel: with the 'all' scope, the project the folder belongs to (two folders may share a name); else null
//   waitingCount: the chats of the group that need you (state of the directory, before the open chat's live override)
//   total: the chats shown; overall: the chats of the scope before search / state / recency
//   hiddenKeys (card 413: automation chats) are left out, except the open chat; `extraChat` is the open chat when the
//   list of the API no longer has it (a hidden one).
//   others: the chats shown besides the open one. The open chat is listed whatever the filters say (and so is its
//   group, expanded); `counts` do not include it unless it passes the search and recency filters.

const inScope = (scope) => (row) => {
  if (scope.kind === 'all') return true
  if (scope.kind === 'workspace') return row.scope === scope.workspaceKey
  return row.projectKey === scope.projectRef
}

const updatedAtOf = (chats) => Object.fromEntries(chats.map((chat) => [chat.session_key, chat.updated_at]))
const createdAtOf = (chats) => Object.fromEntries(chats.map((chat) => [chat.session_key, chat.created_at]))

const NO_KEYS = new Set()
const chatKey = (chat) => chat.session_key

export function withExtraChat(chats, extraChat) {
  if (!extraChat || chats.some((chat) => chat.session_key === extraChat.session_key)) return chats
  return [...chats, extraChat]
}

export function groupChatsByProject({
  chats, liveByKey, registryIndex, agents, scope, filters, showArchived, activeKey = null, hiddenKeys = NO_KEYS,
  extraChat = null, hiddenChats = [],
}) {
  // The hidden chats (and the open one among them) keep their creation position, so the numbering does not move.
  const known = withHiddenChats(chats, withExtraChat(hiddenChats, extraChat))
  const { active, persisted } = buildProjectsLive(known, liveByKey)
  const hidden = new Set([...hiddenKeys, ...hiddenChats.map(chatKey)])
  hidden.delete(activeKey)
  const scoped = listSessions({ registry: registryIndex, agents, active, persisted, hiddenKeys: hidden })
    .filter(inScope(scope))
  // The open chat stays listed even when its project is archived, or when a filter excludes it (`pinnedKey` below):
  // the list must always show where you are.
  const rows = filterSessions(scoped, { showArchived })
  const open = activeKey && !rows.some((row) => row.key === activeKey) ? scoped.find((row) => row.key === activeKey) : null
  const directory = buildChatDirectory({
    rows: open ? [...rows, open] : rows,
    updatedAtByKey: updatedAtOf(known),
    createdAtByKey: createdAtOf(known),
    query: filters.q,
    state: filters.state,
    recent: filters.recent ?? 'all',
    now: filters.now ?? Date.now() / 1000,
    pinnedKey: activeKey,
  })

  const byKey = new Map(known.map((chat) => [chat.session_key, chat]))
  const groups = directory.workspaces.flatMap((workspace) => workspace.groups.map((group) => ({
    id: group.id,
    title: group.title,
    kind: group.kind,
    project: group.project ?? null,
    projectLabel: scope.kind === 'all' && !workspace.outside ? workspace.name : null,
    waitingCount: group.rows.filter((row) => row.state === 'needs_you').length,
    chats: group.rows.map((row) => byKey.get(row.key)).filter(Boolean),
  })))
  const others = groups.reduce((sum, group) => sum + group.chats.filter((entry) => entry.session_key !== activeKey).length, 0)
  return { groups, counts: directory.counts, total: directory.total, overall: directory.overall, others }
}

// The registry has not answered (or failed): rows cannot be placed, so the column is the chats of the open
// chat's project in ONE group. Its id is the project reference, the id the registry gives the same group later, so
// the group does not move nor lose its fold when the other ones arrive.
export function singleProjectColumn({
  chats, projectRef, projectName, hiddenKeys = NO_KEYS, activeKey = null, extraChat = null,
}) {
  const own = withoutKeys(
    withExtraChat(chats, extraChat).filter((chat) => chat.project_ref === projectRef),
    hiddenKeys,
    { keep: activeKey, keyOf: chatKey },
  )
  return {
    groups: [{ id: projectRef, title: projectName, kind: 'project', project: null, waitingCount: 0, chats: own }],
    counts: null,
    total: own.length,
    overall: own.length,
  }
}

// Where the list comes from: always the project of the open chat, whichever screen it was opened from.
// `place` is resolveChatPlace's answer for the open chat.
//   workspace known                 -> the chats of the workspace (the open chat is always in its list)
//   no workspace known              -> only the chats of the same project (a chat with no project lists "Sem projeto")
//   registry loading or failed      -> only the project of the chat
export function chatColumnScope({ place, projectRef }) {
  const onlyProject = { kind: 'project', projectRef }
  if (place.status !== 'ready') return onlyProject
  return place.workspace ? { kind: 'workspace', workspaceKey: place.workspace.key } : onlyProject
}
