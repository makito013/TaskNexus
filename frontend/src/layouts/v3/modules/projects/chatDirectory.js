// View model of the "Todos os chats" screen: every session row of every workspace, grouped workspace >
// project, with the search / state / live filters applied. "Chat" is any session (a Claude chat or a terminal
// agent), as in the Chats tab of a workspace. Pure: no React, no clock, no I/O.
import { CLIENT_DOT, UNASSIGNED_NAME } from './workspaceSummaries.js'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'
import { compareByActivity, compareChatRows, groupOfRow, toChatRow } from './workspaceChats.js'

const FAINT_DOT = '--v3-ink-faint'

// Case- and accent-insensitive text ("acao" finds "Ação").
const COMBINING_MARKS = new RegExp('[\\u0300-\\u036f]', 'g')
const fold = (text) => String(text ?? '').normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase()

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

// "Sem projeto" goes after the project groups; the others follow the activity order.
const compareGroups = (a, b) => (a.kind === 'root') - (b.kind === 'root') || compareByActivity(a, b)

// rows: listSessions output already passed through filterSessions({ showArchived }) (archived ones stay hidden
//   unless they need you, as in the workspace screen).
// updatedAtByKey: session_key -> epoch seconds (only chats carry one).
// query / state / live: the filters of chatDirectoryQuery ('all' = no filter).
// -> {
//   workspaces: [{ key, name, dot, archived, outside, groups: ChatGroup[], waitingCount, total }],
//   total: rows shown, overall / overallWaiting: rows (and those that need you) before any filter,
//   counts: { all, needs_you, running, stopped }  // over the search and live filters, NOT the state filter,
//                                                  // so the chip being pressed does not zero the others
// }
export function buildChatDirectory({ rows, updatedAtByKey = {}, query = '', state = 'all', live = 'all' }) {
  const needle = fold(query.trim())
  const placed = []
  for (const row of rows) {
    if (live === 'active' && !row.live) continue
    if (live === 'saved' && row.live) continue
    const workspace = workspaceOfRow(row)
    const group = groupOfRow(row, workspace.outside ? NO_WORKSPACE_VALUE : workspace.key)
    if (needle) {
      const haystack = fold(`${row.label} ${row.agentName} ${group.title} ${workspace.name}`)
      if (!haystack.includes(needle)) continue
    }
    placed.push({ row, workspace, group })
  }

  const counts = {
    all: placed.length,
    needs_you: countState(placed, 'needs_you'),
    running: countState(placed, 'running'),
    stopped: countState(placed, 'stopped'),
  }

  const workspacesByKey = new Map()
  for (const entry of placed) {
    if (state !== 'all' && entry.row.state !== state) continue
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
    target.rows.push(toChatRow(entry.row, updatedAtByKey))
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
  // compareByActivity breaks ties on `title`; a workspace carries its name there.
  workspaces.sort((a, b) => a.outside - b.outside
    || compareByActivity({ rows: a.rows, title: a.name }, { rows: b.rows, title: b.name }))

  return {
    workspaces: workspaces.map(({ rows: ignored, ...workspace }) => workspace),
    total: workspaces.reduce((sum, workspace) => sum + workspace.total, 0),
    overall: rows.length,
    overallWaiting: rows.filter((row) => row.state === 'needs_you').length,
    counts,
  }
}
