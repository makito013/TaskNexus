import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REASON_CODES_WITH_TEXT, denialsOf, reasonFor, reasonText } from './runReasons.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ERRORS_PY = path.resolve(HERE, '../../../../../../backend/app/automation/errors.py')

function backendReasonCodes() {
  const source = readFileSync(ERRORS_PY, 'utf8')
  const block = /REASON_CODES\s*=\s*\(([\s\S]*?)\)/.exec(source)
  return [...block[1].matchAll(/"([a-z_]+)"/g)].map((match) => match[1])
}

describe('runReasons', () => {
  it('has a text for every reason code the backend can answer', () => {
    const codes = backendReasonCodes()
    expect(codes.length).toBeGreaterThan(20)
    expect(codes.filter((code) => !REASON_CODES_WITH_TEXT.includes(code))).toEqual([])
  })

  it('answers the unknown text for a code it does not know', () => {
    const reason = reasonFor({ failure_kind: 'brand_new_code' })
    expect(reason.text).toMatch(/motivo que não consegui identificar/)
    expect(reasonText('brand_new_code')).toBe(reason.text)
  })

  it('returns null for a run with no failure kind', () => {
    expect(reasonFor({ status: 'succeeded' })).toBeNull()
  })

  it('shows the time the limit resets for a rate limit', () => {
    const reason = reasonFor({ failure_kind: 'rate_limited' }, { attempt: { resets_at: 1700000000 } })
    expect(reason.text).toMatch(/Volta a funcionar às \d{2}:\d{2}/)
  })

  it('lists a denied tool once and cuts a shell command short', () => {
    const run = {
      attempts: [{ permission_denials: ['Bash', 'Bash'] }],
      warnings: [{ code: 'tools_denied', tools: ['Write'] }],
    }
    expect(denialsOf(run).map((item) => item.tool)).toEqual(['Bash', 'Write'])
    const [long] = denialsOf({ attempts: [{ permission_denials: [{ tool_name: 'Bash', target: 'x'.repeat(200) }] }] })
    expect(long.target.length).toBeLessThanOrEqual(40)
  })
})
