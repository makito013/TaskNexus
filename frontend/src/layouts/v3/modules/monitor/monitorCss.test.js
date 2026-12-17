// The terminal panels of the grid fit xterm to their box (fit()): a box that animates its size or its padding makes
// fit() measure a box in motion and the terminal reflows wrong. So the stylesheets around a terminal panel transition
// colours only (`transition: all` and any size / spacing property are refused), and never animate.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const STYLESHEETS = ['./Monitor.css', '../chat/terminal/TerminalView.css']
const SIZE_PROPERTY = /^(?:all|width|height|min-width|max-width|min-height|max-height|inline-size|block-size|padding[\w-]*|margin[\w-]*|inset|top|left|right|bottom|flex[\w-]*|grid[\w-]*|gap|font-size|line-height)$/

const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

// -> the problems of one stylesheet.
export function scanPanelCss(css) {
  const problems = []
  const code = stripComments(css)
  for (const match of code.matchAll(/(?:^|[;{\s])transition(?:-property)?\s*:\s*([^;}]+)/g)) {
    for (const part of match[1].split(',')) {
      const property = part.trim().split(/\s+/)[0]
      if (property === 'none') continue
      if (SIZE_PROPERTY.test(property) || /^var\(/.test(property)) problems.push(`transitions ${property}`)
    }
  }
  if (/(?:^|[;{\s])animation(?:-name)?\s*:/.test(code)) problems.push('animates')
  return problems
}

describe('the stylesheets around a terminal panel never move its box', () => {
  it.each(STYLESHEETS)('%s transitions colours only', (relativePath) => {
    let css
    try {
      css = readFileSync(path.join(HERE, relativePath), 'utf8')
    } catch {
      return // the terminal view may keep no stylesheet of its own
    }
    expect(scanPanelCss(css)).toEqual([])
  })

  it.each([
    ['a width', '.a { transition: width 200ms; }'],
    ['all', '.a { transition: all 200ms; }'],
    ['a padding in a list', '.a { transition: color 1s, padding-left 1s; }'],
    ['a transition-property', '.a { transition-property: height; }'],
    ['an animation', '.a { animation: grow 1s; }'],
  ])('goes red for %s', (_label, css) => {
    expect(scanPanelCss(css)).not.toEqual([])
  })

  it('lets colours through and ignores comments', () => {
    expect(scanPanelCss('/* transition: width */ .a { transition: background-color 1s, border-color 1s; } .b { transition: none; }')).toEqual([])
  })
})

describe('the monitor stylesheet', () => {
  it('makes the hidden attribute real for the queue and the grid, whose classes declare a display', () => {
    const css = stripComments(readFileSync(path.join(HERE, './Monitor.css'), 'utf8'))
    expect(css).toMatch(/\.v3-mon \[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/)
  })
})
