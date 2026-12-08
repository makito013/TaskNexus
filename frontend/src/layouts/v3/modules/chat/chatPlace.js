import { PROJECTS_HOME_PATH, routeForPath, workspacePath } from '../../modules.js'
import { resolveKey } from '../projects/registryIndex.js'

// Where "back" leads from a chat, and the middle item of its path ("Workspaces / <workspace> / <chat>").
// Pure: no React, no I/O.
//
//   ChatPlace = {
//     status:    'loading' | 'ready' | 'failed'   (copied from the registry read)
//     workspace: { key, name } | null             (only a registered owner of the project, once the registry is ready)
//     path:      the workspace screen, or the "Todos" scope of Projetos when the project is not known
//     pendingName (only while loading): the likely name of the workspace, the first segment of the project reference,
//                or null; the path reserves the room of that text so the title does not move when the real name arrives
//   }
//
// The workspace is the owner of the chat's project in the registry, whatever way the user came in (the URL of
// a chat carries no workspace). The fallback is always the "Todos" scope of Projetos, never a URL that does not exist:
// "unassigned" projects, unknown and minted-but-missing keys, a registry still loading or failed, and a key
// that the route table would refuse all go there.
const FALLBACK = (status) => ({ status, workspace: null, path: PROJECTS_HOME_PATH })

const WORKSPACE_KINDS = ['project', 'workspace', 'unregistered']

// The key must survive the trip through the route table: a workspace key with a separator or a control
// character is no route (routeForPath answers null), so linking to it would redirect to another module.
function survivesRoute(workspaceKey) {
  const route = routeForPath(workspacePath(workspaceKey))
  return route?.view === 'workspace' && route.workspaceKey === workspaceKey
}

// The registry names a workspace after the first segment of its projects' references ("Pessoal/tn-sandbox" is in
// "Pessoal"). It is only a guess for the room of a placeholder: when it is wrong the title moves once, as before.
function likelyWorkspaceName(projectRef) {
  if (typeof projectRef !== 'string') return null
  return projectRef.split('/')[0] || null
}

export function resolveChatPlace(projectRef, registry) {
  const status = registry?.status ?? 'loading'
  if (status === 'loading') return { ...FALLBACK(status), pendingName: likelyWorkspaceName(projectRef) }
  if (status !== 'ready') return FALLBACK(status)
  if (!registry.index) return FALLBACK('failed')
  if (typeof projectRef !== 'string' || projectRef === '') return FALLBACK('ready')

  const resolved = resolveKey(projectRef, registry.index)
  const owner = WORKSPACE_KINDS.includes(resolved.kind) ? resolved.workspace : null
  if (!owner || !survivesRoute(owner.key)) return FALLBACK('ready')
  return {
    status: 'ready',
    workspace: { key: owner.key, name: owner.name },
    path: workspacePath(owner.key),
  }
}
