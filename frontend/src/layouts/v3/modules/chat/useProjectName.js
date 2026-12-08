import { isSyntheticKey, resolveKey } from '../projects/registryIndex.js'
import { projectLabel } from './chatLabels.js'

// The readable name of the project a chat belongs to, from the index of the workspace registry that the chat
// screen reads once (modules/projects/useWorkspaceRegistry) (".w5/.p50" -> "orq"). While the registry loads, or if it failed
// (`index` is null), the label of the key stands in, except for a registry-minted key (".p50" says nothing to
// the user): then the name stays empty and the screen shows no project chip rather than a code.
export function resolveProjectName(projectRef, index) {
  if (index) {
    const resolved = resolveKey(projectRef, index)
    if (resolved.kind === 'project') return resolved.project.name
    if (resolved.kind === 'workspace') return resolved.workspace.name
  }
  return isSyntheticKey(projectRef) ? '' : projectLabel(projectRef)
}
