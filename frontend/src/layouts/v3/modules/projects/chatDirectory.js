// View model of the "Todos os chats" screen: every session row of every workspace, grouped workspace >
// project, with the search / state / recency filters applied. "Chat" is any session (a Claude chat or a terminal
// agent), as in the Chats tab of a workspace. Pure: no React, no clock, no I/O.
import { CLIENT_DOT, UNASSIGNED_NAME } from './workspaceSummaries.js'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'
import { compareByName, compareChatRows, compareGroups, fold, groupOfRow, toChatRow } from './workspaceChats.js'

const FAINT_DOT = '--v3-ink-faint'

// Where a row lives: its workspace, or the "Sem workspace" bucket for what no workspace owns.
function workspaceOfRow(row) {
  const { resolved } = row
  const owned = resolved.kind === 'project' || resolved.kind === 'workspace' || resolved.kind === 'unregistered'
  return owned && resolved.workspace
    ? {
      key: resolved.workspace.key,
      name: resolved.workspace.name,
      dot: CLIENT_DOT[resolved.workspace.key] || FAINT_DOT,
      archived: resolved.workspace.archived,
      outside: false,
    }
    : { key: NO_WORKSPACE_VALUE, name: UNASSIGNED_NAME, dot: null, archived: false, outside: true }
}

const countState = (placed, state) => placed.filter((entry) => entry.row.state === state).length

// The recency filter: how far back "recent" goes, in seconds.
export const RECENT_WINDOWS = Object.freeze({ '12h': 12 * 3600, '24h': 24 * 3600 })
const isRecent = (updatedAt, now, span) => typeof updatedAt === 'number' && now - updatedAt <= span

// rows: listSessions output already passed through filterSessions({ showArchived }) (archived ones stay hidden
//   unless they need you, as in the workspace screen).
// updatedAtByKey: session_key -> epoch seconds (only chats carry one).
// createdAtByKey: session_key -> creation time, epoch seconds (only chats carry one): the fixed order of the rows.
// query / state: the filters of chatDirectoryQuery ('all' = no filter).
// recent: 'all' | '12h' | '24h' (the "Recente" chip uses '24h') — only the chats with activity (`updatedAtByKey`) in the last 12 or 24 hours. A row with
//   no time (a terminal agent) is out under a recency filter. `now` (epoch seconds) is given by the caller: this stays pure.
// -> {
//   workspaces: [{ key, name, dot, archived, outside, groups: ChatGroup[], waitingCount, total }],
//   total: rows shown, overall / overallWaiting: rows (and those that need you) before any filter,
//   counts: { all, needs_you, running, stopped }  // over the search and recency filters, NOT the state filter,
//                                                  // so the chip being pressed does not zero the others
// }
// folder: the id of ONE folder group ('' = every folder). It narrows the rows before `counts`, so the chips count what the
//   chosen folder holds.
// pinnedKey: a row that is listed whatever the search / state / recency / folder filters say (the chat that is open: the
//   list always shows where you are). It is never counted by `counts` unless it passes the search and recency filters.
export function buildChatDirectory({
  rows, updatedAtByKey = {}, createdAtByKey = {}, query = '', state = 'all', recent = 'all', now = 0, folder = '', pinnedKey = null,
}) {
  const span = RECENT_WINDOWS[recent] ?? null
  const needle = fold(query.trim())
  const placed = []
  const pinned = []
  for (const row of rows) {
    const workspace = workspaceOfRow(row)
    const group = groupOfRow(row, workspace.outside ? NO_WORKSPACE_VALUE : workspace.key)
    const entry = { row, workspace, group }
    let matches = (span === null || isRecent(updatedAtByKey[row.key], now, span)) && (folder === '' || group.id === folder)
    if (matches && needle) {
      const haystack = fold(`${row.label} ${row.agentName} ${group.title} ${workspace.name}`)
      matches = haystack.includes(needle)
    }
    if (matches) placed.push(entry)
    else if (pinnedKey !== null && row.key === pinnedKey) pinned.push(entry)
  }

  const counts = {
    all: placed.length,
    needs_you: countState(placed, 'needs_you'),
    running: countState(placed, 'running'),
    stopped: countState(placed, 'stopped'),
  }

  const workspacesByKey = new Map()
  const shown = placed.filter((entry) => state === 'all' || entry.row.state === state || entry.row.key === pinnedKey)
  for (const entry of [...shown, ...pinned]) {
    const { workspace, group } = entry
    let bucket = workspacesByKey.get(workspace.key)
    if (!bucket) {
      bucket = { ...workspace, groups: new Map() }
      workspacesByKey.set(workspace.key, bucket)
    }
    let target = bucket.groups.get(group.id)
    if (!target) {
      target = { ...group, rows: [] }
      bucket.groups.set(group.id, target)
    }
    target.rows.push(toChatRow(entry.row, updatedAtByKey, createdAtByKey))
  }

  const workspaces = [...workspacesByKey.values()].map((bucket) => {
    const groups = [...bucket.groups.values()]
    for (const group of groups) group.rows.sort(compareChatRows)
    groups.sort(compareGroups)
    const all = groups.flatMap((group) => group.rows)
    return {
      key: bucket.key,
      name: bucket.name,
      dot: bucket.dot,
      archived: bucket.archived,
      outside: bucket.outside,
      groups,
      waitingCount: all.filter((row) => row.state === 'needs_you').length,
      total: all.length,
      rows: all,
    }
  })
  // A fixed order: by name ("Sem projeto", outside every workspace, last), then by key.
  workspaces.sort((a, b) => a.outside - b.outside
    || compareByName({ title: a.name }, { title: b.name }) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))

  return {
    workspaces: workspaces.map(({ rows: ignored, ...workspace }) => workspace),
    total: workspaces.reduce((sum, workspace) => sum + workspace.total, 0),
    overall: rows.length,
    overallWaiting: rows.filter((row) => row.state === 'needs_you').length,
    counts,
  }
}

// The folders of a directory as one flat list, for the accordion: workspace > folder becomes folder, in the order of the
// directory ("Sem pasta" and "não cadastrada" last of their project, "Sem projeto" last of all).
// withProjectLabel: put the name of the project on each one (the list of "Todos", where two projects may have a folder
//   of the same name); without it `projectLabel` is null. "Sem projeto" is not a project to name: its folders already carry
//   their location in the title.
// -> [{ id, title, projectLabel, rows, waitingCount, kind, project, workspaceKey, workspaceArchived }]
export function folderSections(directory, { withProjectLabel = false } = {}) {
  return directory.workspaces.flatMap((workspace) => workspace.groups.map((group) => ({
    id: group.id,
    title: group.title,
    projectLabel: withProjectLabel && !workspace.outside ? workspace.name : null,
    rows: group.rows,
    waitingCount: group.rows.filter((row) => row.state === 'needs_you').length,
    kind: group.kind,
    project: group.project,
    workspaceKey: workspace.key,
    workspaceArchived: workspace.archived,
  })))
}

// The options of the Pasta filter: one per folder that has a chat in `rows`, in list order, with how many.
// rows: session rows after "Mostrar arquivados" and "Só quem espera você" and BEFORE the search, the state chips and the
// folder itself, so the options do not move while the person types or picks one.
// -> [{ id, title, projectLabel, total }]
export function folderOptions(rows) {
  return folderSections(buildChatDirectory({ rows }), { withProjectLabel: true })
    .map((section) => ({ id: section.id, title: section.title, projectLabel: section.projectLabel, total: section.rows.length }))
}
