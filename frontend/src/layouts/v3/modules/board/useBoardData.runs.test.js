import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { api } from '../../../../services/api.js'
import { buildScope } from './boardScope.js'
import { card, COLUMNS, registry } from './boardFixtures.js'
import { useBoardData } from './useBoardData.js'

async function setup() {
  vi.spyOn(api, 'fetchBoardColumns').mockResolvedValue(COLUMNS)
  vi.spyOn(api, 'fetchCards').mockResolvedValue([card(1, 'Pessoal/tn-sandbox')])
  const scope = buildScope({ registry: registry(), workspaceKey: '', projectKey: '' })
  const view = renderHook(() => useBoardData({ scope }))
  await waitFor(() => expect(view.result.current.cardsLoaded).toBe(true))
  return view
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('useBoardData: the runs of a card (card 415)', () => {
  it('reads them through the client', async () => {
    const { result } = await setup()
    const answer = { runs: [{ id: 'r1' }], total: 1 }
    vi.spyOn(api, 'fetchCardRuns').mockResolvedValue(answer)
    let returned
    await act(async () => { returned = await result.current.loadCardRuns(1) })
    expect(api.fetchCardRuns).toHaveBeenCalledWith(1)
    expect(returned).toBe(answer)
  })

  it('rethrows a failure and leaves no generic notice (the section tells it)', async () => {
    const { result } = await setup()
    vi.spyOn(api, 'fetchCardRuns').mockRejectedValue(new Error('offline'))
    let caught = null
    await act(async () => {
      try {
        await result.current.loadCardRuns(1)
      } catch (error) {
        caught = error
      }
    })
    expect(caught?.message).toBe('offline')
    expect(result.current.mutationError).toBeNull()
  })
})
