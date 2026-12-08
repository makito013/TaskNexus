// The Projeto chosen on each screen, remembered on this device. This is the ONLY file of the scope selector
// that touches web storage (readOnlyGuard / chatWriteGuard list it by name).
//   value: '' = every project, '__none' = outside any, a project key = that one
// A module memory backs the storage up: when writing fails, the choice still survives a remount.
import { useCallback, useState } from 'react'
import { isSafeWorkspaceKey } from '../../modules.js'

const PREFIX = 'tasknexus.v3.projectScope.'
// Closed list: a typo must not silently mint a new key.
const OWNER = /^(?:projects|artifacts|board\.[A-Za-z0-9_-]+)$/

const memory = new Map()
// Owners whose last write did not reach the storage: the memory is the truth for them.
const unsaved = new Set()

export const boardScopeOwner = (boardId) => `board.${boardId}`

function keyOf(owner) {
  if (!OWNER.test(owner)) throw new Error(`Unknown project scope owner: ${owner}`)
  return PREFIX + owner
}

// '' is checked first: it is a valid scope but not a valid project key.
const isScope = (value) => value === '' || (typeof value === 'string' && isSafeWorkspaceKey(value))

// The remembered scope, or null when nothing usable was ever chosen. Never throws on a storage failure.
export function readProjectScope(owner) {
  const key = keyOf(owner)
  const remembered = memory.get(owner) ?? null
  if (unsaved.has(owner)) return remembered
  try {
    const stored = window.localStorage.getItem(key)
    return isScope(stored) ? stored : null
  } catch {
    return remembered
  }
}

export function writeProjectScope(owner, value) {
  const key = keyOf(owner)
  if (!isScope(value)) return
  memory.set(owner, value)
  try {
    window.localStorage.setItem(key, value)
    unsaved.delete(owner)
  } catch {
    unsaved.add(owner)
  }
}

export function useStoredProjectScope(owner) {
  const [state, setState] = useState(() => ({ owner, value: readProjectScope(owner) }))
  const value = state.owner === owner ? state.value : readProjectScope(owner)
  const setStored = useCallback(
    (next) => {
      writeProjectScope(owner, next)
      setState({ owner, value: next })
    },
    [owner],
  )
  return [value, setStored]
}

export function resetProjectScopeMemoryForTests() {
  memory.clear()
  unsaved.clear()
}
