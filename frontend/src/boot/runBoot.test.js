import { describe, it, expect, vi } from 'vitest'
import { runBoot } from './runBoot.js'

function setup({ v3 = 'v3', v2 = 'v2' } = {}) {
  const bootV3 = vi.fn().mockResolvedValue(v3)
  const bootV2 = vi.fn().mockResolvedValue(v2)
  return {
    bootV3,
    bootV2,
    loadV3: vi.fn().mockResolvedValue({ bootV3 }),
    loadV2: vi.fn().mockResolvedValue({ bootV2 }),
    switchLayout: vi.fn(),
  }
}

describe('runBoot', () => {
  it('boots v3 by default and never loads the v2 chunk', async () => {
    const s = setup()
    const result = await runBoot({ layout: 'v3', ...s })
    expect(result).toBe('v3')
    expect(s.bootV3).toHaveBeenCalledTimes(1)
    expect(s.loadV2).not.toHaveBeenCalled()
  })

  it('boots v2 when the tab chose it and never loads the v3 chunk', async () => {
    const s = setup()
    const result = await runBoot({ layout: 'v2', ...s })
    expect(result).toBe('v2')
    expect(s.bootV2).toHaveBeenCalledTimes(1)
    expect(s.loadV3).not.toHaveBeenCalled()
  })

  it('hands v3 a switch to v2 and v2 a switch to v3', async () => {
    const s = setup()
    await runBoot({ layout: 'v3', ...s })
    s.bootV3.mock.calls[0][0].onSwitchToV2()
    expect(s.switchLayout).toHaveBeenLastCalledWith('v2')

    await runBoot({ layout: 'v2', ...s })
    s.bootV2.mock.calls[0][0].onSwitchToV3()
    expect(s.switchLayout).toHaveBeenLastCalledWith('v3')
  })

  it('falls back to v2 when the v3 chunk fails to load', async () => {
    const s = setup()
    s.loadV3.mockRejectedValue(new Error('chunk failed'))
    const result = await runBoot({ layout: 'v3', ...s, onV3Error: () => {} })
    expect(result).toBe('v2')
    expect(s.bootV2).toHaveBeenCalledTimes(1)
  })

  it('falls back to v2 when bootV3 rejects', async () => {
    const s = setup()
    s.bootV3.mockRejectedValue(new Error('boom'))
    const result = await runBoot({ layout: 'v3', ...s, onV3Error: () => {} })
    expect(result).toBe('v2')
    expect(s.bootV2).toHaveBeenCalledTimes(1)
  })

  it('reports the v3 error through onV3Error', async () => {
    const error = new Error('boom')
    const onV3Error = vi.fn()
    const s = setup()
    s.loadV3.mockRejectedValue(error)
    await runBoot({ layout: 'v3', ...s, onV3Error })
    expect(onV3Error).toHaveBeenCalledWith(error)
  })
})
