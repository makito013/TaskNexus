// Workspaces.css (levels 1 and 2 header of Projetos) stays on the V3 tokens, under the STRICT rules of the
// third track's own stylesheets (colour, radius, shadow, space, V2 variables, undefined tokens).
//
// Note: importing scanStyle from workspaceStyles.test.js registers that file's own describe blocks again
// inside this test file. The duplication is harmless (it only costs a little time); the scanner is not
// extracted to a helper on purpose, so that file stays untouched.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scanStyle } from '../../workspaceStyles.test.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SHEET = path.join(HERE, 'Workspaces.css')

describe('Workspaces.css', () => {
  it('exists (positive control)', () => {
    expect(existsSync(SHEET)).toBe(true)
    expect(readFileSync(SHEET, 'utf8')).toContain('.v3-ws-card')
  })

  it('uses only V3 tokens, with the strict rules', () => {
    expect(scanStyle(readFileSync(SHEET, 'utf8'), { strict: true })).toEqual([])
  })

  it('goes red for a literal that the strict rules refuse (control)', () => {
    expect(scanStyle('.v3-ws-card { padding: 14px; }', { strict: true })).not.toEqual([])
  })

  it('gives the attention cell of the Lista its own full row on the phone (the badge cannot overlap)', () => {
    const css = readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const start = css.indexOf('@media (max-width: 767px)')
    expect(start).toBeGreaterThan(-1)
    const phoneBlock = css.slice(start)
    const rule = phoneBlock.match(/([^{}]*\.v3-ws-row__attention[^{}]*)\{([^}]*)\}/)
    expect(rule).not.toBeNull()
    expect(rule[2]).toMatch(/grid-column:\s*1\s*\/\s*-1/)
    expect(rule[2]).toMatch(/min-width:\s*0/)
    // and the rule is not declared before the media query (it would also hit the desktop columns)
    expect(css.slice(0, start)).not.toMatch(/\.v3-ws-row__attention\s*[,{]/)
  })

  it('goes red when the attention rule is missing from the phone block (control)', () => {
    const css = '@media (max-width: 767px) { .v3-ws-row__name { grid-column: 1 / -1; } }'
    expect(css.match(/([^{}]*\.v3-ws-row__attention[^{}]*)\{([^}]*)\}/)).toBeNull()
  })

  it('declares no property that creates a containing block (position: fixed invariant)', () => {
    const css = readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/(?:^|[;{\s])(?:transform|filter|backdrop-filter|will-change|contain|perspective)\s*:/m)
  })
})
