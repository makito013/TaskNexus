import { expect, it, vi } from 'vitest'
import { runBoot } from './runBoot.js'

function setup() {
  const calls = []
  const step = (name, value) => vi.fn(async () => { calls.push(name); return value })
  return {
    calls,
    deps: {
      initLanguage: step('initLanguage'),
      resetLanguage: step('resetLanguage'),
      loadV3: step('loadV3', { bootV3: step('bootV3') }),
      loadV2: step('loadV2', { bootV2: step('bootV2') }),
      switchLayout: vi.fn(),
      onV3Error: vi.fn(),
    },
  }
}

it('decides the language before the V3 loads', async () => {
  const { calls, deps } = setup()
  await runBoot({ layout: 'v3', ...deps })
  expect(calls).toEqual(['initLanguage', 'loadV3', 'bootV3'])
})

it('never asks for a language for the V2', async () => {
  const { calls, deps } = setup()
  await runBoot({ layout: 'v2', ...deps })
  expect(calls).toEqual(['loadV2', 'bootV2'])
})

it('goes back to pt-BR before loading the V2 when the V3 fails', async () => {
  const { calls, deps } = setup()
  deps.loadV3.mockRejectedValue(new Error('chunk'))
  await runBoot({ layout: 'v3', ...deps })
  expect(calls).toEqual(['initLanguage', 'resetLanguage', 'loadV2', 'bootV2'])
})
