import { describe, it, expect } from 'vitest'
import { badgeText, newestArtifactAt, railStatusOf, unseenArtifacts, unseenErrors } from './railStatus.js'

const artifact = (extra = {}) => ({ artifact_id: 'a1', created_by: 'agent', created_at: 100, updated_at: 100, ...extra })

describe('unseenErrors', () => {
  const problems = [{ runId: 'r1', at: 50 }, { runId: 'r2', at: 0 }]

  it('counts every failure without a mark, even one with no instant', () => {
    expect(unseenErrors(problems, {})).toEqual(problems)
  })

  it('counts a marked run again only when it failed after the mark', () => {
    expect(unseenErrors(problems, { r1: 50, r2: 0 })).toEqual([])
    expect(unseenErrors([{ runId: 'r1', at: 51 }], { r1: 50 })).toHaveLength(1)
  })
})

describe('unseenArtifacts', () => {
  it('is empty without a baseline', () => {
    expect(unseenArtifacts([artifact()], null)).toEqual([])
  })

  it('counts what an agent created after the mark, on an empty baseline too', () => {
    expect(unseenArtifacts([artifact()], 0)).toHaveLength(1)
    expect(unseenArtifacts([artifact()], 100)).toEqual([])
  })

  it('ignores an imported artifact and one that was only published again', () => {
    expect(unseenArtifacts([artifact({ created_by: 'user', created_at: 200 })], 100)).toEqual([])
    expect(unseenArtifacts([artifact({ updated_at: 900 })], 100)).toEqual([])
  })

  it('takes the newest creation of the list, 0 when it is empty', () => {
    expect(newestArtifactAt([artifact(), artifact({ created_at: 300 }), artifact({ created_at: 200 })])).toBe(300)
    expect(newestArtifactAt([])).toBe(0)
  })
})

describe('railStatusOf', () => {
  it('is nothing without a state', () => {
    expect(railStatusOf({})).toEqual({ kind: null, count: 0, face: null, texts: [] })
  })

  it('shows the first state by precedence and speaks every one', () => {
    expect(railStatusOf({ errors: 1, requests: 2, news: 3 })).toEqual({
      kind: 'error', count: 1, face: 'error', texts: ['1 erro', '2 perguntas', '3 novidades'],
    })
    expect(railStatusOf({ requests: 1, news: 1 })).toEqual({
      kind: 'question', count: 1, face: 'doubt', texts: ['1 pergunta', '1 novidade'],
    })
    expect(railStatusOf({ news: 1 })).toMatchObject({ kind: 'news', face: 'happy' })
    expect(railStatusOf({ errors: 2 }).texts).toEqual(['2 erros'])
  })
})

describe('badgeText', () => {
  it.each([
    ['error', 1, '!'], ['question', 1, '?'], ['news', 1, '1'],
    ['error', 2, '!2'], ['question', 3, '?3'], ['news', 4, '4'],
    ['error', 99, '!99'], ['error', 100, '!99+'], ['question', 120, '?99+'], ['news', 100, '99+'],
  ])('%s with %i reads "%s"', (kind, count, text) => {
    expect(badgeText({ kind, count })).toBe(text)
  })
})
