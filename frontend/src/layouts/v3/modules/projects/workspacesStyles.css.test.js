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

  it('gives a chat row its colour (a link never falls back to the browser blue) and a 2-line fold on the phone', () => {
    const css = readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const phoneStart = css.indexOf('@media (max-width: 767px)')
    const desktop = css.slice(0, phoneStart)
    const phone = css.slice(phoneStart)
    expect(desktop).toMatch(/\.v3-ws-chat\s*\{[^}]*color:\s*var\(--v3-ink\)/)
    expect(desktop).toMatch(/\.v3-ws-chat:hover\s+\.v3-ws-chat__title b\s*\{[^}]*underline/)
    expect(phone).toMatch(/\.v3-ws-chat\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto/)
    expect(phone).toMatch(/\.v3-ws-chat\s*\{[^}]*min-height:\s*var\(--v3-control\)/)
  })

  it('goes red when the chat row has no colour (control)', () => {
    expect('.v3-ws-chat { display: grid; }').not.toMatch(/\.v3-ws-chat\s*\{[^}]*color:\s*var\(--v3-ink\)/)
  })

  it('puts the chat title on its own full-width line on the phone, so a long state chip cannot squeeze it', () => {
    const css = readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
    const desktop = css.slice(0, css.indexOf('@media (max-width: 767px)'))
    expect(phone).toMatch(/\.v3-ws-chat__title\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(phone).toMatch(/\.v3-ws-chat__title\s*\{[^}]*min-width:\s*0/)
    expect(phone).toMatch(/\.v3-ws-chat__state\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(phone).toMatch(/\.v3-ws-chat__state\s*>\s*\*\s*\{[^}]*white-space:\s*normal/)
    // the state never goes back to a shared column next to the title
    expect(phone).not.toMatch(/\.v3-ws-chat__state\s*\{[^}]*grid-column:\s*2/)
    // none of it leaks to tablet and desktop
    expect(desktop).not.toMatch(/\.v3-ws-chat__title\s*\{[^}]*grid-column/)
    expect(desktop).not.toMatch(/\.v3-ws-chat__state/)
  })

  it('goes red for the first-round fold, where the state shared the title line (control)', () => {
    const old = '@media (max-width: 767px) { .v3-ws-chat__state { grid-column: 2; grid-row: 1; } }'
    expect(old).not.toMatch(/\.v3-ws-chat__title\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(old).toMatch(/\.v3-ws-chat__state\s*\{[^}]*grid-column:\s*2/)
  })

  it('lets the tab strip scroll inside itself on the phone, only there, with tabs that do not shrink', () => {
    const css = readFileSync(path.join(HERE, 'ProjectsScreen.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const start = css.indexOf('@media (max-width: 767px)')
    expect(start).toBeGreaterThan(-1)
    const block = css.slice(start)
    expect(block).toMatch(/\.v3-projects-tabs\s*\{[^}]*max-width:\s*100%/)
    expect(block).toMatch(/\.v3-projects-tabs\s*\{[^}]*min-width:\s*0/)
    expect(block).toMatch(/\.v3-projects-tabs\s*\{[^}]*overflow-x:\s*auto/)
    expect(block).toMatch(/\.v3-projects-tab\s*\{[^}]*flex:\s*none/)
    const outside = css.slice(0, start)
    expect(outside).not.toMatch(/\.v3-projects-tabs\s*\{[^}]*overflow/)
    // the filter select (min-width 220px) must be allowed to shrink on a 320px phone
    // and that override comes after the base 220px rule, or the base wins
    const baseAt = css.indexOf('.v3-projects__select {')
    const overrideAt = css.indexOf('.v3-projects__select {', baseAt + 1)
    expect(overrideAt).toBeGreaterThan(baseAt)
    expect(css.slice(css.lastIndexOf('@media', overrideAt), overrideAt)).toContain('max-width: 767px')
    expect(css.slice(overrideAt, css.indexOf('}', overrideAt))).toMatch(/min-width:\s*0/)
  })

  it('lets the "esperando" block shrink and wrap its text on the phone only, so it cannot widen the main column', () => {
    const css = readFileSync(path.join(HERE, 'ProjectsScreen.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const baseAt = css.indexOf('.v3-waiting__who {')
    expect(baseAt).toBeGreaterThan(-1)
    // the 200px minimum stays on the base rule (tablet and desktop unchanged)
    expect(css.slice(baseAt, css.indexOf('}', baseAt))).toMatch(/min-width:\s*200px/)
    const phoneAt = css.indexOf('@media (max-width: 767px)', baseAt)
    expect(phoneAt).toBeGreaterThan(baseAt)
    const phone = css.slice(phoneAt, css.indexOf('.v3-bucket', phoneAt))
    expect(phone).toMatch(/\.v3-waiting__who\s*\{[^}]*min-width:\s*0/)
    expect(phone).toMatch(/\.v3-waiting__who\s*\{[^}]*flex:\s*1\s+1\s+100%/)
    expect(phone).toMatch(/\.v3-waiting__who\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(phone).toMatch(/\.v3-waiting__item\s*\{[^}]*min-width:\s*0/)
    // the agent cards' 290px column minimum stays on the base rule and gives way to one fluid column on the phone
    expect(css.slice(0, phoneAt)).toMatch(/\.v3-projects__cards\s*\{[^}]*minmax\(290px,\s*1fr\)/)
    expect(phone).toMatch(/\.v3-projects__cards\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    // no fixed-size or clipping property sneaks in (text must not be cut without an indication)
    expect(phone).not.toMatch(/overflow\s*:\s*hidden/)
  })

  it('goes red when the phone block leaves the 200px minimum on the text block (control)', () => {
    expect('@media (max-width: 767px) { .v3-waiting__who { overflow-wrap: anywhere; } }')
      .not.toMatch(/\.v3-waiting__who\s*\{[^}]*min-width:\s*0/)
  })

  it('declares no property that creates a containing block (position: fixed invariant)', () => {
    const css = readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/(?:^|[;{\s])(?:transform|filter|backdrop-filter|will-change|contain|perspective)\s*:/m)
  })
})
