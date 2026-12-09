// View model of the Chats tab (level 2 of Projetos): the session rows of ONE workspace grouped by project.
// "Chat" here is any session (a Claude chat or a terminal agent), as in the approved prototype. Pure: no
// React, no clock, no I/O.
import { stateRank } from './agentBoard.js'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'

export const COLLATOR = new Intl.Collator('pt-BR')

const timeOf = (updatedAtByKey, key) => {
  const value = updatedAtByKey[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

// Newest first; a row without a time (terminal sessions carry none) goes after the ones that have one.
const byNewest = (a, b) => (b ?? -Infinity) - (a ?? -Infinity)
const byKey = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// A workspace's own folder is often registered as a project of the same key ("RD_Station" inside
// "RD_Station"). It is the root, not a project: it never gets a button or an option for a new chat, and its
// chats sit in "Sem projeto" (D-04).
export const isRootProject = (project) => project.key === project.workspaceKey

// Which group a row falls in, when the scope is one workspace (or "Sem workspace").
export function groupOfRow(row, workspaceKey) {
  const { resolved } = row
  if (workspaceKey === NO_WORKSPACE_VALUE) {
    return { id: row.projectKey, kind: 'outside', project: null, title: row.location }
  }
  if (resolved.kind === 'project' && !isRootProject(resolved.project)) {
    return { id: resolved.project.key, kind: 'project', project: resolved.project, title: resolved.project.name }
  }
  if (resolved.kind === 'workspace' || resolved.kind === 'project') {
    return { id: `root:${resolved.workspace.key}`, kind: 'root', project: null, title: 'Sem pasta' }
  }
  return {
    id: row.projectKey,
    kind: 'unregistered',
    project: null,
    title: `${row.placeName} (não cadastrada)`,
  }
}

// Every scope at once ('', only without a route): one group per project key, titled by its location.
function groupOfRowAnywhere(row) {
  const { resolved } = row
  let kind = 'outside'
  if (resolved.kind === 'project') kind = 'project'
  else if (resolved.kind === 'workspace') kind = 'root'
  else if (resolved.kind === 'unregistered') kind = 'unregistered'
  return {
    id: row.projectKey,
    kind,
    project: resolved.kind === 'project' ? resolved.project : null,
    title: row.location,
  }
}

/**
 * @typedef {{
 *  key: string, title: string, agentName: string, agentKind: string | null, state: string,
 *  item: object, updatedAt: number | null, createdAt: number | null,
 * }} ChatRow
 * @typedef {{
 *  id: string, kind: 'project' | 'root' | 'unregistered' | 'outside', project: object | null,
 *  title: string, rows: ChatRow[],
 * }} ChatGroup
 */

// The ChatRow of a session row (what a list line shows).
export function toChatRow(row, updatedAtByKey, createdAtByKey = {}) {
  return {
    key: row.key,
    title: row.label,
    agentName: row.agentName,
    agentKind: row.agentKind,
    state: row.state,
    item: row,
    updatedAt: timeOf(updatedAtByKey, row.key),
    createdAt: timeOf(createdAtByKey, row.key),
  }
}

// A FIXED order, so a list never reshuffles under the reader as chats run, wait or receive messages (the state and the
// activity change all the time; the creation time and the names do not).
// Rows of a group: the newest chat created first; terminal sessions (no creation time) after them by title.
export const compareChatRows = (a, b) => byNewest(a.createdAt, b.createdAt)
  || COLLATOR.compare(a.title, b.title) || byKey(a.key, b.key)

// Groups and workspaces: by name. Each side is { title: string }.
export const compareByName = (a, b) => COLLATOR.compare(a.title, b.title)

// The activity order, only where a DEFAULT is picked and nothing is listed under the reader (the "Novo chat" dialog
// opens on the most active project and folder): the best state of the rows first, then the most recent, then by title.
// Each side is { rows: ChatRow[], title: string }.
export function compareByActivity(a, b) {
  const bestRank = (side) => Math.min(...side.rows.map((row) => stateRank(row.state)))
  const newest = (side) => side.rows.reduce(
    (latest, row) => (row.updatedAt !== null && row.updatedAt > (latest ?? -Infinity) ? row.updatedAt : latest),
    null,
  )
  return bestRank(a) - bestRank(b) || byNewest(newest(a), newest(b)) || COLLATOR.compare(a.title, b.title)
}

// Case- and accent-insensitive text ("acao" finds "Ação").
const COMBINING_MARKS = new RegExp('[\\u0300-\\u036f]', 'g')
export const fold = (text) => String(text ?? '').normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase()

// Groups of a list: "Sem projeto" goes after the project groups; the others by name, then by id (two folders may share
// a name across projects in "Todos").
export const compareGroups = (a, b) => (a.kind === 'root') - (b.kind === 'root') || compareByName(a, b) || byKey(a.id, b.id)

// The search / state / Ativas-Salvas filters of the Chats tab, over session rows (the rows of ONE workspace, or of
// every scope when `workspaceKey` is '').
// filters: { q, state, live } as chatDirectoryQuery spells them ('' / 'all' = no filter)
// -> { shown: rows that pass every filter, counts: { all, needs_you, running, stopped } }
// The counts are taken over the search and live filters but NOT the state one, so the chip being pressed does not
// zero the others.
export function applyChatFilters(rows, workspaceKey, { q = '', state = 'all', live = 'all' } = {}) {
  const needle = fold(q.trim())
  const matching = rows.filter((row) => {
    if (live === 'active' && !row.live) return false
    if (live === 'saved' && row.live) return false
    if (!needle) return true
    const groupTitle = workspaceKey === '' ? row.location : groupOfRow(row, workspaceKey).title
    return fold(`${row.label} ${row.agentName} ${groupTitle}`).includes(needle)
  })
  const countOf = (value) => matching.filter((row) => row.state === value).length
  return {
    shown: state === 'all' ? matching : matching.filter((row) => row.state === state),
    counts: { all: matching.length, needs_you: countOf('needs_you'), running: countOf('running'), stopped: countOf('stopped') },
  }
}

// rows:     the session rows already filtered by filterSessions (so "Só quem espera você" and
//           "Mostrar arquivados" apply here as in the Sessões tab)
// registry: the registry index (only for the projects that have no chat yet)
// workspaceKey: '' (every scope), NO_WORKSPACE_VALUE or the key of a workspace
// updatedAtByKey / createdAtByKey: session_key -> updated_at / created_at (epoch seconds), only chats have them
// -> { groups: ChatGroup[], idleProjects: RegistryProject[], total: number }
export function buildWorkspaceChats({
  rows, registry, workspaceKey, updatedAtByKey = {}, createdAtByKey = {}, showArchived = false,
}) {
  const anywhere = workspaceKey === ''
  const byId = new Map()
  for (const row of rows) {
    const spec = anywhere ? groupOfRowAnywhere(row) : groupOfRow(row, workspaceKey)
    let group = byId.get(spec.id)
    if (!group) {
      group = { ...spec, rows: [] }
      byId.set(spec.id, group)
    }
    group.rows.push(toChatRow(row, updatedAtByKey, createdAtByKey))
  }

  const groups = [...byId.values()]
  for (const group of groups) group.rows.sort(compareChatRows)
  groups.sort(compareGroups)

  return { groups, idleProjects: idleProjectsOf({ registry, workspaceKey, groups, showArchived }), total: rows.length }
}

// The folders of a project with no chat at all (the Chats tab offers "Pastas sem chat" for them). None in "Todos" and in
// "Sem projeto", which have no single project to list them from.
// groups: any list of groups ({ id, kind }) of the chats on screen; a folder that has a `project` group is not idle.
export function idleProjectsOf({ registry, workspaceKey, groups, showArchived = false }) {
  if (workspaceKey === '' || workspaceKey === NO_WORKSPACE_VALUE || !registry) return []
  const withChats = new Set(groups.filter((group) => group.kind === 'project').map((group) => group.id))
  const workspace = registry.workspaceByKey.get(workspaceKey)
  return (workspace ? workspace.projects : [])
    .filter((project) => (showArchived || !project.archived) && !isRootProject(project) && !withChats.has(project.key))
}

// The projects a new chat can be started in, as the dialog's select wants them ([{ ref, name }]): the ones of
// the workspace that are not archived and not the root, the ones that already have a chat first (in the order
// of the Chats tab, so the default is the most active project) and the others by name.
// groups: the `groups` of buildWorkspaceChats over the rows of the whole workspace (no "only waiting" filter)
export function newChatProjects(workspace, groups) {
  if (!workspace || workspace.archived) return []
  const usable = (project) => !project.archived && !isRootProject(project)
  const withChats = groups.filter((group) => group.kind === 'project' && usable(group.project)).map((group) => group.project)
  const seen = new Set(withChats.map((project) => project.key))
  const others = workspace.projects
    .filter((project) => usable(project) && !seen.has(project.key))
    .sort((a, b) => COLLATOR.compare(a.name, b.name))
  return [...withChats, ...others].map((project) => ({ ref: project.key, name: project.name }))
}

// The workspaces a new chat can start in, for the dialog's two selects: [{ key, name, projects: [{ ref, name }] }].
// directory: buildChatDirectory over the rows of EVERY workspace with no state / live / query filter, so the order
// (the workspaces that have chats first, as the list shows them) does not move with the filters. The others
// follow by name. An archived workspace, "Sem workspace" and a workspace with no usable project are left out:
// nothing can start a chat there.
export function newChatWorkspaces(registry, directory) {
  if (!registry) return []
  // The lists keep a fixed order; the dialog puts the most active project and folder first, so its default is one.
  const byActivity = directory.workspaces
    .map((workspace) => ({
      ...workspace,
      groups: [...workspace.groups]
        .sort((a, b) => (a.kind === 'root') - (b.kind === 'root') || compareByActivity(a, b)),
    }))
    .sort((a, b) => a.outside - b.outside || compareByActivity(
      { rows: a.groups.flatMap((group) => group.rows), title: a.name },
      { rows: b.groups.flatMap((group) => group.rows), title: b.name },
    ))
  const groupsByWorkspace = new Map(byActivity.map((workspace) => [workspace.key, workspace.groups]))
  const known = registry.workspaces.filter((workspace) => !workspace.archived)
  const withChats = byActivity
    .map((entry) => known.find((workspace) => workspace.key === entry.key))
    .filter(Boolean)
  const seen = new Set(withChats.map((workspace) => workspace.key))
  const others = known.filter((workspace) => !seen.has(workspace.key)).sort((a, b) => COLLATOR.compare(a.name, b.name))
  return [...withChats, ...others]
    .map((workspace) => ({
      key: workspace.key,
      name: workspace.name,
      projects: newChatProjects(workspace, groupsByWorkspace.get(workspace.key) ?? []),
    }))
    .filter((workspace) => workspace.projects.length > 0)
}
