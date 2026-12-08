// Workspaces.css (the scope header and the chat lists of Projetos) stays on the V3 tokens, under the STRICT rules of the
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
    expect(readFileSync(SHEET, 'utf8')).toContain('.v3-ws-chat')
  })

  it('uses only V3 tokens, with the strict rules', () => {
    expect(scanStyle(readFileSync(SHEET, 'utf8'), { strict: true })).toEqual([])
  })

  it('goes red for a literal that the strict rules refuse (control)', () => {
    expect(scanStyle('.v3-ws-chat { padding: 14px; }', { strict: true })).not.toEqual([])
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

  it('keeps the folder accordion on the V3 tokens, with the strict rules, and without anything that moves it', () => {
    const sheet = path.join(HERE, 'ChatFolderAccordion.css')
    expect(existsSync(sheet)).toBe(true)
    const source = readFileSync(sheet, 'utf8')
    expect(source).toContain('.v3-folders__folder')
    expect(scanStyle(source, { strict: true })).toEqual([])
    expect(source.replace(/\/\*[\s\S]*?\*\//g, '')).not.toMatch(/position:\s*fixed|transform:|transition:|animation:/)
  })

  it('positions each folder so its read-aloud-only text cannot stretch the document past the viewport', () => {
    const source = readFileSync(path.join(HERE, 'ChatFolderAccordion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const folder = source.match(/\.v3-folders__folder\s*\{([^}]*)\}/)
    expect(folder).not.toBeNull()
    expect(folder[1]).toMatch(/position:\s*relative/)
    expect(source).toMatch(/\.v3-folders__sr\s*\{[^}]*position:\s*absolute/)
  })

  it('clips nothing in a folder or its list, so the "⋯" menu of a chat opens over what is below it', () => {
    const source = readFileSync(path.join(HERE, 'ChatFolderAccordion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const selector of ['folders', 'folders__folder', 'folders__list']) {
      const rule = source.match(new RegExp(`\\.v3-${selector}\\s*\\{([^}]*)\\}`))
      expect(rule, selector).not.toBeNull()
      expect(rule[1], selector).not.toMatch(/overflow/)
    }
  })

  it('goes red for the folder that hid its overflow (control)', () => {
    const old = '.v3-folders__folder { position: relative; overflow: hidden; }'
    expect(old.match(/\.v3-folders__folder\s*\{([^}]*)\}/)[1]).toMatch(/overflow/)
  })

  it('lists the chats of a folder flush and without lines: no inner guide, no separators, no indent', () => {
    const source = readFileSync(path.join(HERE, 'ChatFolderAccordion.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const list = source.match(/\.v3-folders__list\s*\{([^}]*)\}/)
    expect(list).not.toBeNull()
    expect(list[1]).not.toMatch(/border/)
    expect(list[1]).toMatch(/margin:\s*0\s*;/)
    expect(source).not.toMatch(/\.v3-folders__list\s*>\s*li\s*\+\s*li/)
  })

  it('goes red for the boxed list with a guide line and separators (control)', () => {
    const old = '.v3-folders__list { margin: 0 0 0 var(--v3-space-5); border-left: 1px solid var(--v3-line); } .v3-folders__list > li + li { border-top: 1px solid var(--v3-line); }'
    const list = old.match(/\.v3-folders__list\s*\{([^}]*)\}/)
    expect(list[1]).toMatch(/border/)
    expect(old).toMatch(/\.v3-folders__list\s*>\s*li\s*\+\s*li/)
  })

  it('goes red when the chat row has no colour (control)', () => {
    expect('.v3-ws-chat { display: grid; }').not.toMatch(/\.v3-ws-chat\s*\{[^}]*color:\s*var\(--v3-ink\)/)
  })

  it('puts the chat title, then "agent · state", then the time each on a full-width line on the phone, so a long state chip cannot squeeze the title', () => {
    const css = readFileSync(SHEET, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const phone = css.slice(css.indexOf('@media (max-width: 767px)'))
    const desktop = css.slice(0, css.indexOf('@media (max-width: 767px)'))
    expect(phone).toMatch(/\.v3-ws-chat__title\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(phone).toMatch(/\.v3-ws-chat__title\s*\{[^}]*min-width:\s*0/)
    expect(phone).toMatch(/\.v3-ws-chat__meta\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(phone).toMatch(/\.v3-ws-chat__when\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(phone).toMatch(/\.v3-ws-chat__state\s*>\s*\*\s*\{[^}]*white-space:\s*normal/)
    // on tablet and desktop the time sits at the right of the title, and none of the phone rules leaks there
    expect(desktop).toMatch(/\.v3-ws-chat__when\s*\{[^}]*grid-column:\s*2/)
    expect(desktop).not.toMatch(/\.v3-ws-chat__title\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(desktop).not.toMatch(/\.v3-ws-chat__meta\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(desktop).not.toMatch(/\.v3-ws-chat__state/)
  })

  it('goes red for a fold where the time shares the title line on the phone (control)', () => {
    const old = '@media (max-width: 767px) { .v3-ws-chat__when { grid-column: 2; grid-row: 1; } }'
    expect(old).not.toMatch(/\.v3-ws-chat__when\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/)
    expect(old).toMatch(/\.v3-ws-chat__when\s*\{[^}]*grid-column:\s*2/)
  })

  it('lets the filter select shrink on the phone, only there', () => {
    const css = readFileSync(path.join(HERE, 'ProjectsScreen.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(css).not.toMatch(/\.v3-projects-tabs?/)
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
