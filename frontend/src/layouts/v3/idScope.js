import { createContext, useCallback, useContext } from 'react'

// Several copies of the same part may sit on one page (two grids of the monitor with the same chat). Each copy lives in an
// id scope: every id, id reference and radio group name below it gets the scope as a suffix, so the copies never share
// one. The default scope is '' (one copy on the page): the ids are then the plain ones.
const IdScopeContext = createContext('')

export const IdScopeProvider = IdScopeContext.Provider

// A value (useId has ":") as a piece of an id that a CSS selector also takes.
export const idToken = (value) => String(value).replace(/[^A-Za-z0-9_-]/g, '_')

export const scopedId = (scope, id) => (scope ? `${id}--${scope}` : id)

// -> the scope this part is in; '' when it is the only copy.
export function useIdScope() {
  return useContext(IdScopeContext)
}

// -> (id) => the id inside the current scope.
export function useScopedId() {
  const scope = useIdScope()
  return useCallback((id) => scopedId(scope, id), [scope])
}
