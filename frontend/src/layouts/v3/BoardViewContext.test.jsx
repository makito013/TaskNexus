import { describe, it, expect, afterEach } from 'vitest'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { BoardViewProvider, useBoardView } from './BoardViewContext.jsx'

afterEach(cleanup)

let seen = {}
function Probe({ boardId, name }) {
  seen[name] = useBoardView(boardId)
  return null
}

describe('BoardViewContext', () => {
  it('starts empty and works without a provider', () => {
    const { result } = renderHook(() => useBoardView('default'))
    expect(result.current).toMatchObject({
      projectRefinement: { workspaceKey: '', projectKey: '' }, showArchived: false, unassignedKnown: null,
    })
    act(() => result.current.setShowArchived(true))
    expect(result.current.showArchived).toBe(true)
  })

  it('keeps the state of a board across a remount, apart from other boards', () => {
    seen = {}
    const tree = (mounted) => (
      <BoardViewProvider>
        {mounted && <Probe boardId="default" name="first" />}
        <Probe boardId="other" name="other" />
      </BoardViewProvider>
    )
    const { rerender } = render(tree(true))
    act(() => {
      seen.first.setProjectRefinement({ workspaceKey: 'Pessoal', projectKey: 'Pessoal/tn' })
      seen.first.setUnassignedKnown(true)
    })
    rerender(tree(false))
    seen.first = null
    rerender(tree(true))
    expect(seen.first).toMatchObject({
      projectRefinement: { workspaceKey: 'Pessoal', projectKey: 'Pessoal/tn' }, unassignedKnown: true,
    })
    expect(seen.other.unassignedKnown).toBeNull()
  })

  it('hands out stable setters', () => {
    const { result, rerender } = renderHook(() => useBoardView('default'))
    const before = result.current.setUnassignedKnown
    rerender()
    expect(result.current.setUnassignedKnown).toBe(before)
  })
})
