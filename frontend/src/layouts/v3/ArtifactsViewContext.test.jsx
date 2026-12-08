import { describe, it, expect, afterEach } from 'vitest'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { ArtifactsViewProvider, useArtifactsView } from './ArtifactsViewContext.jsx'

afterEach(cleanup)

let seen = {}
function Probe({ stateKey, name }) {
  seen[name] = useArtifactsView(stateKey)
  return null
}

describe('ArtifactsViewContext', () => {
  it('starts with the defaults of the screen and works without a provider', () => {
    const { result } = renderHook(() => useArtifactsView('Pessoal'))
    expect(result.current).toMatchObject({
      refinement: { workspaceKey: '', projectKey: '' },
      tipo: 'todos',
      query: '',
      order: 'recentes',
      showArchived: false,
      unassignedKnown: null,
    })
    act(() => result.current.setQuery('Q3'))
    expect(result.current.query).toBe('Q3')
  })

  it('keeps the filters of a key across a remount, apart from the other keys', () => {
    seen = {}
    const tree = (mounted) => (
      <ArtifactsViewProvider>
        {mounted && <Probe stateKey="Pessoal" name="first" />}
        <Probe stateKey="module" name="other" />
      </ArtifactsViewProvider>
    )
    const { rerender } = render(tree(true))
    act(() => {
      seen.first.setRefinement({ workspaceKey: 'Pessoal', projectKey: 'Pessoal/tn' })
      seen.first.setTipo('markdown')
      seen.first.setQuery('Q3')
      seen.first.setOrder('antigos')
      seen.first.setShowArchived(true)
      seen.first.setUnassignedKnown(true)
    })
    rerender(tree(false))
    seen.first = null
    rerender(tree(true))
    expect(seen.first).toMatchObject({
      refinement: { workspaceKey: 'Pessoal', projectKey: 'Pessoal/tn' },
      tipo: 'markdown',
      query: 'Q3',
      order: 'antigos',
      showArchived: true,
      unassignedKnown: true,
    })
    expect(seen.other).toMatchObject({ tipo: 'todos', query: '', unassignedKnown: null })
  })

  it('hands out stable setters', () => {
    const { result, rerender } = renderHook(() => useArtifactsView('Pessoal'))
    const before = result.current.setQuery
    rerender()
    expect(result.current.setQuery).toBe(before)
  })

  it('does not re-render for a value that did not change', () => {
    let renders = 0
    function Counter() {
      renders += 1
      useArtifactsView('Pessoal')
      return null
    }
    let probe
    function Setter() {
      probe = useArtifactsView('Pessoal')
      return null
    }
    render(
      <ArtifactsViewProvider>
        <Counter />
        <Setter />
      </ArtifactsViewProvider>,
    )
    act(() => probe.setQuery('x'))
    const after = renders
    act(() => probe.setQuery('x'))
    expect(renders).toBe(after)
  })
})
