// View model of level 1 of Projetos ("Workspaces"): one summary per workspace, derived from the SAME
// session rows the workspace screen lists (agentBoard.listSessions + filterSessions), so the badge and
// the counts of a workspace can never disagree with what is inside it. Pure: no React, no clock, no I/O.
import { UNASSIGNED_PATH, workspacePath } from '../../modules.js'
import { filterSessions } from './agentBoard.js'
import { NO_WORKSPACE_VALUE } from './registryIndex.js'

// Dot colour of the workspaces the DS already names; any other gets the faint ink.
export const CLIENT_DOT = {
  podesubir: '--v3-client-podesubir',
  RD_Station: '--v3-client-rd',
  Pessoal: '--v3-client-pessoal',
  recycle: '--v3-client-recycle',
}

const FAINT_DOT = '--v3-ink-faint'
const MAX_TAGS = 4
export const UNASSIGNED_NAME = 'Sem workspace'

// Latest `updated_at` (epoch seconds) among the rows that have one. Terminal (PTY) sessions carry no time
// at all, so they never count; null when no row has one.
function latestActivity(rows, updatedAtByKey) {
  let latest = null
  for (const row of rows) {
    const value = updatedAtByKey[row.key]
    if (typeof value === 'number' && Number.isFinite(value) && (latest === null || value > latest)) latest = value
  }
  return latest
}

function countRows(rows, updatedAtByKey) {
  return {
    chatCount: rows.length,
    runningCount: rows.filter((row) => row.state === 'running').length,
    waitingCount: rows.filter((row) => row.state === 'needs_you').length,
    lastActivity: latestActivity(rows, updatedAtByKey),
  }
}

/**
 * @typedef {{
 *  key: string, path: string, name: string, dot: string, archived: boolean,
 *  projectCount: number, chatCount: number, runningCount: number, waitingCount: number,
 *  projectTags: string[], lastActivity: number | null, unassigned: boolean,
 * }} WorkspaceSummary
 */

// board:  buildAgentBoard result (its `groups` order is "who waits first, then by name")
// rows:   listSessions result (PTY + chat rows)
// updatedAtByKey: session_key -> updated_at, only chats have one
// -> { items: WorkspaceSummary[], totals: { workspaces, chats, waiting } }
export function buildWorkspaceSummaries({
  board,
  rows,
  updatedAtByKey = {},
  showArchived = false,
  hasUnassigned = false,
}) {
  const items = []
  for (const group of board.groups) {
    const { workspace } = group
    const scoped = filterSessions(rows, { workspaceKey: workspace.key, showArchived })
    // An archived workspace stays hidden unless asked for, EXCEPT while someone waits in it (never hide a wait).
    if (workspace.archived && !showArchived && !scoped.some((row) => row.state === 'needs_you')) continue
    const projects = workspace.projects.filter((project) => showArchived || !project.archived)
    const names = projects.map((project) => project.name)
    const projectTags = names.slice(0, MAX_TAGS)
    if (names.length > MAX_TAGS) projectTags.push(`+${names.length - MAX_TAGS}`)
    items.push({
      key: workspace.key,
      path: workspacePath(workspace.key),
      name: workspace.name,
      dot: CLIENT_DOT[workspace.key] || FAINT_DOT,
      archived: workspace.archived,
      projectCount: projects.length,
      ...countRows(scoped, updatedAtByKey),
      projectTags,
      unassigned: false,
    })
  }
  if (hasUnassigned) {
    const scoped = filterSessions(rows, { workspaceKey: NO_WORKSPACE_VALUE, showArchived })
    items.push({
      key: NO_WORKSPACE_VALUE,
      path: UNASSIGNED_PATH,
      name: UNASSIGNED_NAME,
      dot: FAINT_DOT,
      archived: false,
      projectCount: 0,
      ...countRows(scoped, updatedAtByKey),
      projectTags: [],
      unassigned: true,
    })
  }
  return {
    items,
    totals: {
      workspaces: items.length,
      chats: items.reduce((sum, item) => sum + item.chatCount, 0),
      waiting: items.reduce((sum, item) => sum + item.waitingCount, 0),
    },
  }
}
