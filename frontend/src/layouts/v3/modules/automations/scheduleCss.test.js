// The time-trigger styles (phase 3) in Automations.css and Monitor.css, checked as text: a real 360 px / dark-theme measure
// needs the build in a browser (see the report), this keeps the rules that make the two themes and a phone work.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const read = (relative) => readFileSync(path.join(HERE, relative), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const AUTOMATIONS = read('./Automations.css')
const MONITOR = read('../monitor/Monitor.css')
const TOKENS = read('../../theme/tokens.css')

const block = (css, from, to) => {
  const start = css.search(from)
  return start === -1 ? '' : css.slice(start, to ? css.indexOf(to, start) : undefined)
}
// The rules of the phase 3 classes only.
const PHASE_3_PREFIXES = /\.(?:v3-auto-(?:schedule|tz|tzbanner|preview|skew|runlist-skeleton)|v3-mon-schedule)/
function phase3Rules(css) {
  return [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((match) => PHASE_3_PREFIXES.test(match[1])).map((match) => ({ selector: match[1].trim(), body: match[2] }))
}
const RULES = [...phase3Rules(AUTOMATIONS), ...phase3Rules(MONITOR)]

describe('the phase 3 styles', () => {
  it('finds the rules (the prefixes still match the classes the components use)', () => {
    expect(RULES.length).toBeGreaterThan(20)
    for (const name of ['v3-auto-schedule', 'v3-auto-tz', 'v3-auto-preview', 'v3-mon-schedules', 'v3-mon-schedule__chip--warn']) {
      expect(RULES.some((rule) => rule.selector.includes(name)), name).toBe(true)
    }
  })

  it('paints only with tokens, so both themes follow (no hex, rgb or hsl literal)', () => {
    const literal = RULES.filter((rule) => /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(rule.body)).map((rule) => rule.selector)
    expect(literal).toEqual([])
  })

  it('uses only tokens that exist in the light AND in the dark theme (or are shared by both)', () => {
    const light = block(TOKENS, /:root\[data-layout="v3"\]\[data-theme="light"\]/, ':root[data-layout="v3"][data-theme="dark"]')
    const dark = block(TOKENS, /:root\[data-layout="v3"\]\[data-theme="dark"\]/)
    const shared = block(TOKENS, /:root\[data-layout="v3"\] \{/, ':root[data-layout="v3"][data-theme="light"]')
    const used = new Set(RULES.flatMap((rule) => [...rule.body.matchAll(/var\((--v3-[a-z0-9-]+)/g)].map((match) => match[1])))
    expect(used.size).toBeGreaterThan(5)
    const missing = [...used].filter((token) => !(shared.includes(`${token}:`) || (light.includes(`${token}:`) && dark.includes(`${token}:`))))
    expect(missing).toEqual([])
  })

  it('never takes the box out of the flow: no position fixed (the v2 invariant) and no animation or transition of size', () => {
    expect(RULES.filter((rule) => /position\s*:\s*fixed/.test(rule.body)).map((rule) => rule.selector)).toEqual([])
    expect(RULES.filter((rule) => /\banimation|\btransition\b/.test(rule.body)).map((rule) => rule.selector)).toEqual([])
  })

  it('lets every text container shrink and break inside a 360 px column', () => {
    // A selector can have an older rule too (the preview of the phase 2): one of its rules must carry the declaration.
    const some = (selector, pattern) => RULES.filter((rule) => rule.selector === selector).some((rule) => pattern.test(rule.body))
    for (const selector of ['.v3-auto-schedule', '.v3-auto-tz', '.v3-auto-tzbanner', '.v3-auto-preview', '.v3-mon-schedule', '.v3-mon-schedules__body']) {
      expect(some(selector, /min-width\s*:\s*0/), selector).toBe(true)
    }
    for (const selector of ['.v3-auto-tz', '.v3-auto-tzbanner', '.v3-auto-preview', '.v3-mon-schedule']) {
      expect(some(selector, /overflow-wrap\s*:\s*anywhere/), selector).toBe(true)
    }
  })

  it('keeps the touch targets at 44 px: the weekday buttons and the block summary', () => {
    expect(RULES.find((item) => item.selector === '.v3-auto-schedule__day').body).toMatch(/min-height\s*:\s*44px/)
    expect(RULES.find((item) => item.selector === '.v3-mon-schedules > summary').body).toMatch(/min-height\s*:\s*44px/)
  })

  // Measured in the browser at the integration (E0): at 360 px the editor column beside the rail is ~210 px, so seven
  // fixed 44 px columns (and a 300 px card floor) scrolled the editor sideways.
  it('lets the weekday buttons wrap instead of forcing seven 44 px columns in a phone column', () => {
    const grid = RULES.find((item) => item.selector === '.v3-auto-schedule__daygrid').body
    expect(grid).toMatch(/repeat\(auto-fill,\s*minmax\(44px,\s*1fr\)\)/)
  })

  it('never lets an editor card be wider than its column (the 300 px floor gives way)', () => {
    const cards = [...AUTOMATIONS.matchAll(/\.v3-auto-cards\s*\{([^}]*)\}/g)].map((match) => match[1]).join('')
    expect(cards).toMatch(/minmax\(min\(300px,\s*100%\),\s*1fr\)/)
  })

  it('does not hide the keyboard focus ring of the summary and the buttons it styles', () => {
    expect(RULES.filter((rule) => /outline\s*:\s*(none|0)/.test(rule.body)).map((rule) => rule.selector)).toEqual([])
  })
})
